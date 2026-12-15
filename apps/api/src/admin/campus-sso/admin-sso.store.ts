import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { PiiCryptoService } from "../../common/pii-crypto.service";
import { RESUME_RENDER_QUEUE } from "../../queue/queue.constants";
import { SSO_MFA_TICKET_TTL_SECONDS } from "./campus-sso.contract";

interface RedisSsoClient {
  set(key: string, value: string, ...args: (string | number)[]): Promise<unknown>;
  get(key: string): Promise<string | null>;
  getdel(key: string): Promise<string | null>;
}

const SECRET_BYTES = 32;

/** The two-step step after a Campus sign-in (ADR-0074 §5). */
const MfaTicketSchema = z
  .object({
    admin_id: z.string().uuid(),
    pwe: z.number().int().nonnegative(),
    cse: z.number().int().nonnegative(),
    sxp: z.number().int().positive(),
    csl: z.number().int().nonnegative(),
    return_to: z.string().max(512),
  })
  .strict();
export type SsoMfaTicketRecord = z.infer<typeof MfaTicketSchema>;

/** A fresh 256-bit base64url secret (state, verifier, nonce, ticket). */
export function newSsoSecret(): string {
  return randomBytes(SECRET_BYTES).toString("base64url");
}

/**
 * #3240 / ADR-0074 — the short-lived Redis state of Campus sign-in: used token ids (jti) and the
 * two-step tickets. Every key is a keyed HMAC of the raw value (a raw ticket never touches Redis).
 * The sign-in flow itself is NOT here: it rides in a signed cookie, so starting a sign-in writes
 * nothing and an anonymous flood of starts costs nothing (security review S7).
 *
 * FAIL CLOSED: a Redis error is a 503, never a pass. A missing or garbled record is "not found".
 */
@Injectable()
export class AdminSsoStore {
  constructor(
    private readonly pii: PiiCryptoService,
    @InjectQueue(RESUME_RENDER_QUEUE) private readonly queue: Queue,
  ) {}

  private async client(): Promise<RedisSsoClient> {
    return (await this.queue.client) as unknown as RedisSsoClient;
  }

  private key(kind: string, raw: string): string {
    return `admin_sso_${kind}:${this.pii.hmac(`admin_sso_${kind}:${raw}`)}`;
  }

  /**
   * Record a token id as used, until it can no longer verify anyway. False when it was already
   * used: a replayed id_token is refused.
   */
  async claimJti(jti: string, ttlSeconds: number): Promise<boolean> {
    const ok = await this.guard((redis) =>
      redis.set(this.key("jti", jti), "1", "EX", Math.max(1, ttlSeconds), "NX"),
    );
    return ok === "OK";
  }

  /** Issue a two-step ticket; returns the raw ticket (shown to admin-web once). */
  async issueMfaTicket(record: SsoMfaTicketRecord): Promise<string> {
    const ticket = newSsoSecret();
    await this.guard((redis) =>
      redis.set(
        this.key("mfa", ticket),
        JSON.stringify(record),
        "EX",
        SSO_MFA_TICKET_TTL_SECONDS,
      ),
    );
    return ticket;
  }

  /**
   * Read a ticket WITHOUT consuming it, so the per-admin lockout is checked before the ticket is
   * spent (security review S8). The caller must still `takeMfaTicket` before checking the code.
   */
  async peekMfaTicket(ticket: string): Promise<SsoMfaTicketRecord | undefined> {
    const raw = await this.guard((redis) => redis.get(this.key("mfa", ticket)));
    return parse(MfaTicketSchema, raw);
  }

  /** Consume a ticket (a wrong code burns it: one guess per Campus sign-in). */
  async takeMfaTicket(ticket: string): Promise<SsoMfaTicketRecord | undefined> {
    const raw = await this.guard((redis) => redis.getdel(this.key("mfa", ticket)));
    return parse(MfaTicketSchema, raw);
  }

  private async guard<T>(op: (redis: RedisSsoClient) => Promise<T>): Promise<T> {
    try {
      return await op(await this.client());
    } catch {
      throw new ServiceUnavailableException("Sign-in is temporarily unavailable");
    }
  }
}

function parse<T>(schema: z.ZodType<T>, raw: string | null): T | undefined {
  if (!raw) return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
