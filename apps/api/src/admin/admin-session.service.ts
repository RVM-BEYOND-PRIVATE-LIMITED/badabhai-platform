import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { JwtService } from "@nestjs/jwt";
import { Queue } from "bullmq";
import { randomUUID } from "node:crypto";
import type { ServerConfig } from "@badabhai/config";
import type { AdminRole } from "@badabhai/db";
import { SERVER_CONFIG } from "../config/config.module";
import { RESUME_RENDER_QUEUE } from "../queue/queue.constants";
import { AdminRepository } from "./admin.repository";
import { epochMatches, passwordEpochOf } from "./admin-credential-epoch";
import { AdminCampusLinkRepository } from "./campus-sso/admin-campus-link.repository";

/**
 * Admin sessions (ADR-0025 ADMIN-1, Decision 2.2) — the 4th principal's session layer,
 * mirroring {@link import("../payers/payer-session.service").PayerSessionService} EXACTLY:
 * a signed HS256 JWT (`sub` = admin id, `sid` = server-side session id, **`typ:"admin"`**
 * audience pin) + a revocable Redis record (**own namespace** `admin_session:<sid>`,
 * distinct from `payer_session:`/worker `session:`), rolling refresh past the half-life.
 *
 * ISOLATION (the central security property): the admin token is signed with the admin's
 * OWN secret (`ADMIN_JWT_SECRET`, distinct from the worker/payer `JWT_SECRET`) AND pinned
 * to `typ:"admin"` AND stored under a distinct Redis namespace. A worker/payer JWT can
 * therefore NEVER satisfy {@link import("./admin-auth.guard").AdminAuthGuard} (wrong
 * signature + wrong typ + wrong namespace), and an admin JWT can never satisfy the
 * worker/payer guards. The `role` claim carries the RBAC role so AdminRolesGuard gates
 * without a DB hit.
 *
 * FAIL SAFE: any verify/Redis error → null → the guard responds 401.
 */
interface RedisSessionClient {
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
  get(key: string): Promise<string | null>;
  del(...keys: string[]): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
}

/** JWT claims. `sub` = admin id, `sid` = server-side session id, `typ` pins the audience. */
interface AdminJwtClaims {
  sub: string;
  sid: string;
  typ: "admin";
  role: AdminRole;
  exp?: number;
  /**
   * The credential epoch the token was minted for (`password_set_at` ms, 0 = none) — see
   * `admin-credential-epoch.ts`. Absent on pre-0144 tokens, which then read as 0.
   */
  pwe?: number;
  /**
   * #3240 / ADR-0074 §5 — present ONLY on a session born from a Campus sign-in: `src` marks it,
   * `cse` is the link's session epoch at mint, `sxp` its absolute end (unix seconds). Additive.
   */
  src?: "campus";
  cse?: number;
  sxp?: number;
  /**
   * Which link the session was born under: the link's `linked_at` (ms). An unlink deletes the row
   * and a re-link starts a NEW row at epoch 0, so the epoch alone would revive an old session;
   * this does not (security re-review N-B1).
   */
  csl?: number;
}

/**
 * A session born from a Campus sign-in (ADR-0074 §5). It ends at `absoluteExpiresAtSeconds`
 * whatever the activity, and as soon as the link's epoch moves, the link goes, Campus says
 * deactivated, or CAMPUS_ADMIN_SSO_ENABLED is switched off.
 */
export interface CampusSessionOrigin {
  sessionEpoch: number;
  absoluteExpiresAtSeconds: number;
  /** The link's `linked_at` in ms: identifies THIS link, not just its epoch. */
  linkedAtMs: number;
}

export interface AdminSessionToken {
  token: string;
  expiresInSeconds: number;
}

export interface ValidatedAdminSession {
  adminId: string;
  sid: string;
  role: AdminRole;
  remainingSeconds: number;
  /**
   * The credential epoch of the row THIS validation read. A refresh must mint with exactly this
   * value — never re-read the row — or a refresh landing just after a reset would hand the old
   * session a token for the NEW epoch and let it survive the reset.
   */
  passwordEpoch: number;
  /** Set when the session was born from a Campus sign-in; a refresh must carry it unchanged. */
  campus?: CampusSessionOrigin;
}

@Injectable()
export class AdminSessionService {
  private readonly logger = new Logger(AdminSessionService.name);

  constructor(
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    private readonly jwt: JwtService,
    @InjectQueue(RESUME_RENDER_QUEUE) private readonly queue: Queue,
    private readonly admins: AdminRepository,
    private readonly campusLinks: AdminCampusLinkRepository,
  ) {}

  private ttlSeconds(): number {
    return this.config.SESSION_TTL_DAYS * 86400;
  }

  /** The TTL of THIS session: the rolling TTL, never past a Campus session's absolute end. */
  private ttlFor(campus: CampusSessionOrigin | undefined, nowSeconds: number): number {
    const rolling = this.ttlSeconds();
    if (!campus) return rolling;
    return Math.max(1, Math.min(rolling, campus.absoluteExpiresAtSeconds - nowSeconds));
  }

  private async client(): Promise<RedisSessionClient> {
    return (await this.queue.client) as unknown as RedisSessionClient;
  }

  /**
   * Own namespace — a payer/worker session key can never collide with an admin one.
   *
   * #3240 (security review B3): a Campus-born session lives under its OWN namespace. A build that
   * predates Campus sign-in looks only under `admin_session:`, finds nothing and answers 401, so
   * rolling the API back can never turn a capped Campus session into an uncapped one.
   */
  private static sessionKey(sid: string, campus = false): string {
    return campus ? `admin_sso_session:${sid}` : `admin_session:${sid}`;
  }

  /**
   * Create a new admin session: store the revocable record (admin id + role) and mint the
   * signed `typ:"admin"` JWT. The `role` travels in the Redis blob and the JWT claim for
   * observability/refresh continuity ONLY — it is NOT trusted for authz: `validateAndTouch`
   * re-reads the live `admin_users` row each request and uses the row's status + role (H1).
   *
   * `passwordEpoch` (B2) is the credential epoch of the row the caller just authenticated
   * against (`passwordEpochOf(row.passwordSetAt)`); the token is valid only while it still equals
   * the row's. Required, not defaulted: a forgotten epoch must be a compile error, not a 0.
   */
  async create(
    adminId: string,
    role: AdminRole,
    passwordEpoch: number,
    campus?: CampusSessionOrigin,
  ): Promise<AdminSessionToken> {
    const sid = randomUUID();
    const ttl = this.ttlFor(campus, Math.floor(Date.now() / 1000));
    const redis = await this.client();
    await redis.set(
      AdminSessionService.sessionKey(sid, campus !== undefined),
      JSON.stringify({
        admin_id: adminId,
        role,
        ...(campus
          ? {
              src: "campus",
              cse: campus.sessionEpoch,
              sxp: campus.absoluteExpiresAtSeconds,
              csl: campus.linkedAtMs,
            }
          : {}),
      }),
      "EX",
      ttl,
    );
    return {
      token: await this.sign(adminId, sid, role, passwordEpoch, campus, ttl),
      expiresInSeconds: ttl,
    };
  }

  /**
   * Verify the token + load its Redis session, slide the TTL, return claims (or null).
   *
   * STALE-PRIVILEGE DEFENSE (ADMIN-3a must-fix H1): the Redis blob + JWT `role` claim are
   * minted at login and NEVER trusted for the live status/role on a subsequent request — a
   * suspended or demoted admin would otherwise keep its old elevated access for the whole
   * rolling-refresh window. So EVERY request re-reads the `admin_users` row (admin traffic is
   * low-volume internal ops, so a per-request row read is the correct security posture) and:
   *   (a) rejects the session if `status !== 'active'` (suspended/pending → null → 401), and
   *   (b) returns the CURRENT `role` FROM THE ROW (so AdminRolesGuard sees a demotion live).
   * The JWT/Redis role is never used for authz once the row is loaded. A missing row (deleted
   * admin) → null → 401. And (c) (0144, security review B2) a token whose `pwe` credential epoch
   * no longer equals the row's → null → 401: a password set/change/reset kills every session.
   */
  async validateAndTouch(token: string): Promise<ValidatedAdminSession | null> {
    let claims: AdminJwtClaims;
    try {
      claims = await this.jwt.verifyAsync<AdminJwtClaims>(token, { algorithms: ["HS256"] });
    } catch {
      return null;
    }
    // Audience pin: a worker/payer JWT (no `typ:"admin"`) can never satisfy this guard.
    if (claims.typ !== "admin" || !claims.sub || !claims.sid) return null;

    try {
      const redis = await this.client();
      const key = AdminSessionService.sessionKey(claims.sid, claims.src === "campus");
      const raw = await redis.get(key);
      if (!raw) return null;
      // A Campus-born record must agree with its token (defence in depth on top of the signature).
      if (claims.src === "campus" && !AdminSessionService.recordMatchesCampusClaims(raw, claims)) {
        return null;
      }

      // Re-load the system-of-record row EACH request (H1) — the JWT/Redis snapshot is never
      // trusted for live status/role. A suspended/pending admin (or a deleted row) → null.
      const row = await this.admins.findById(claims.sub);
      if (!row || row.status !== "active") return null;
      if (!AdminSessionService.isAdminRole(row.role)) return null;
      // B2 — the credential epoch: a token minted for any other `password_set_at` is dead. This
      // is what makes a reset log out EVERY session without enumerating them (sessions are
      // Redis keys by sid, not indexed by admin). Equality, not a time comparison — see
      // `admin-credential-epoch.ts` for the same-second refresh it closes.
      if (!epochMatches(claims.pwe, row.passwordSetAt)) {
        // Delete the dead session's record too, so rolling the API back to a build without the
        // epoch check cannot revive it. Safe: a sid belongs to ONE epoch for life (`create`
        // always issues a fresh sid). Best-effort — the token is refused either way.
        await redis.del(key).catch(() => undefined);
        return null;
      }

      const nowSeconds = Math.floor(Date.now() / 1000);
      const campus = await this.campusOriginIfStillValid(claims, nowSeconds);
      // #3240 (security review B2): a Campus-OWNED admin holds Campus-born sessions only. Any other
      // session for it (from any present or future mint path) is refused here, in one place.
      if (campus === undefined && (await this.campusLinks.isCampusOwned(claims.sub))) {
        await redis.del(key).catch(() => undefined);
        return null;
      }
      if (campus === null) {
        await redis.del(key).catch(() => undefined);
        return null;
      }

      await redis.expire(key, this.ttlFor(campus, nowSeconds));
      const remainingSeconds = claims.exp ? Math.max(0, claims.exp - nowSeconds) : 0;
      // Authoritative role comes from the ROW (a demotion takes effect on the next request);
      // the JWT/Redis role claim is NOT trusted for authz.
      return {
        adminId: claims.sub,
        sid: claims.sid,
        role: row.role,
        remainingSeconds,
        passwordEpoch: passwordEpochOf(row.passwordSetAt),
        ...(campus ? { campus } : {}),
      };
    } catch (err) {
      this.logger.error(
        `Admin session check failed (Redis or the Campus link read); treating as unauthenticated (reason: ${
          err instanceof Error ? err.message : String(err)
        })`,
      );
      return null;
    }
  }

  /**
   * Mint a fresh JWT for an already-validated admin+session (rolling refresh). `passwordEpoch`
   * MUST be {@link ValidatedAdminSession.passwordEpoch} from the validation that admitted this
   * request — never a re-read row (see that field).
   */
  async mint(
    adminId: string,
    sid: string,
    role: AdminRole,
    passwordEpoch: number,
    campus?: CampusSessionOrigin,
  ): Promise<AdminSessionToken> {
    const ttl = this.ttlFor(campus, Math.floor(Date.now() / 1000));
    return {
      token: await this.sign(adminId, sid, role, passwordEpoch, campus, ttl),
      expiresInSeconds: ttl,
    };
  }

  /**
   * #3240 — for a Campus-born token: its origin when it is still good, `null` when it must die
   * (switch off, past its absolute end, link gone, epoch moved, Campus says deactivated). For any
   * other token: `undefined` (nothing to check).
   */
  private async campusOriginIfStillValid(
    claims: AdminJwtClaims,
    nowSeconds: number,
  ): Promise<CampusSessionOrigin | undefined | null> {
    if (claims.src === undefined) return undefined;
    if (
      claims.src !== "campus" ||
      claims.cse === undefined ||
      claims.sxp === undefined ||
      claims.csl === undefined
    ) {
      return null;
    }
    // The same "on" as the routes (switch AND client secret): removing either ends every session.
    if (!this.config.CAMPUS_ADMIN_SSO_ENABLED || !this.config.CAMPUS_SSO_CLIENT_SECRET) return null;
    if (nowSeconds >= claims.sxp) return null;
    const link = await this.campusLinks.findByAdminId(claims.sub);
    if (
      !link ||
      link.linkedAt.getTime() !== claims.csl ||
      link.sessionEpoch !== claims.cse ||
      link.campusDeactivated ||
      link.badabhaiSuspendedAt !== null
    ) {
      return null;
    }
    return {
      sessionEpoch: claims.cse,
      absoluteExpiresAtSeconds: claims.sxp,
      linkedAtMs: claims.csl,
    };
  }

  /** The ONE signer: every admin JWT carries the audience pin AND the credential epoch. */
  private sign(
    adminId: string,
    sid: string,
    role: AdminRole,
    passwordEpoch: number,
    campus: CampusSessionOrigin | undefined,
    ttlSeconds: number,
  ): Promise<string> {
    return this.jwt.signAsync(
      {
        sub: adminId,
        sid,
        typ: "admin",
        role,
        pwe: passwordEpoch,
        ...(campus
          ? {
              src: "campus",
              cse: campus.sessionEpoch,
              sxp: campus.absoluteExpiresAtSeconds,
              csl: campus.linkedAtMs,
            }
          : {}),
      },
      { expiresIn: campus ? ttlSeconds : `${this.config.SESSION_TTL_DAYS}d` },
    );
  }

  /** Revoke an admin session (logout): delete its Redis record, in either namespace. Best-effort. */
  async revoke(sid: string): Promise<void> {
    try {
      const redis = await this.client();
      await redis.del(AdminSessionService.sessionKey(sid), AdminSessionService.sessionKey(sid, true));
    } catch (err) {
      this.logger.error(
        `Admin session revoke Redis error (reason: ${
          err instanceof Error ? err.message : String(err)
        })`,
      );
    }
  }

  /** The Redis record of a Campus-born session carries the same epoch and absolute end as its JWT. */
  private static recordMatchesCampusClaims(raw: string, claims: AdminJwtClaims): boolean {
    try {
      const record = JSON.parse(raw) as { src?: unknown; cse?: unknown; sxp?: unknown; csl?: unknown };
      return (
        record.src === "campus" &&
        record.cse === claims.cse &&
        record.sxp === claims.sxp &&
        record.csl === claims.csl
      );
    } catch {
      return false;
    }
  }

  /** Type guard — only the four known roles are ever treated as a role. */
  private static isAdminRole(value: unknown): value is AdminRole {
    return (
      value === "super_admin" ||
      value === "ops_admin" ||
      value === "support" ||
      value === "analyst"
    );
  }
}
