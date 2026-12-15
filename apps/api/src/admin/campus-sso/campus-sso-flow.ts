import { Injectable } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { newSsoSecret } from "./admin-sso.store";
import { SSO_FLOW_TTL_SECONDS, type CampusSsoPurpose } from "./campus-sso.contract";

/** The JWT `typ` of a flow token. A session token (`typ:"admin"`) can never be read as one. */
const FLOW_TYP = "admin_sso_flow";

const FlowClaimsSchema = z.object({
  typ: z.literal(FLOW_TYP),
  pur: z.enum(["sign_in", "link"]),
  st: z.string().min(43).max(128),
  cv: z.string().min(43).max(128),
  nn: z.string().min(43).max(128),
  rt: z.string().max(512),
  la: z.string().uuid().nullable(),
});

export interface CampusSsoFlow {
  purpose: CampusSsoPurpose;
  state: string;
  codeVerifier: string;
  nonce: string;
  returnTo: string;
  /** `link` only: the signed-in admin who started it. */
  linkAdminId: string | null;
}

export interface StartedFlow {
  flow: CampusSsoFlow;
  /** The signed token admin-web keeps in its `__Host-` cookie for the round trip. */
  token: string;
  codeChallenge: string;
}

/**
 * #3240 / ADR-0074 — the Campus sign-in round trip, carried in a SIGNED token instead of Redis
 * (security review S7): starting a sign-in writes nothing server-side, so an anonymous flood of
 * starts costs nothing and locks nobody out.
 *
 * The token holds the PKCE verifier, the nonce, the state, `return_to` and (for a link) the admin
 * id, signed HS256 with the admin JWT secret and pinned to `typ: admin_sso_flow`, 10 minutes. It
 * lives only in admin-web's httpOnly `__Host-` cookie, so the browser that started the sign-in is
 * the only one that can finish it (login CSRF: the callback's `state` must equal the cookie's).
 * Replay needs no server record: Campus's code is single use and the id_token's jti is too.
 */
@Injectable()
export class CampusSsoFlowTokens {
  constructor(private readonly jwt: JwtService) {}

  async start(
    purpose: CampusSsoPurpose,
    returnTo: string,
    linkAdminId: string | null,
  ): Promise<StartedFlow> {
    const flow: CampusSsoFlow = {
      purpose,
      state: newSsoSecret(),
      codeVerifier: newSsoSecret(),
      nonce: newSsoSecret(),
      returnTo,
      linkAdminId,
    };
    const token = await this.jwt.signAsync(
      {
        typ: FLOW_TYP,
        pur: flow.purpose,
        st: flow.state,
        cv: flow.codeVerifier,
        nn: flow.nonce,
        rt: flow.returnTo,
        la: flow.linkAdminId,
      },
      { expiresIn: SSO_FLOW_TTL_SECONDS },
    );
    const codeChallenge = createHash("sha256").update(flow.codeVerifier, "ascii").digest("base64url");
    return { flow, token, codeChallenge };
  }

  /**
   * The flow behind `token`, when it is genuine, unexpired, of `purpose`, and its state equals the
   * `state` Campus sent back (constant time). Undefined otherwise.
   */
  async read(
    token: string,
    state: string,
    purpose: CampusSsoPurpose,
  ): Promise<CampusSsoFlow | undefined> {
    let claims: z.infer<typeof FlowClaimsSchema>;
    try {
      const parsed = FlowClaimsSchema.safeParse(
        await this.jwt.verifyAsync(token, { algorithms: ["HS256"] }),
      );
      if (!parsed.success) return undefined;
      claims = parsed.data;
    } catch {
      return undefined;
    }
    if (claims.pur !== purpose || !sameSecret(claims.st, state)) return undefined;
    return {
      purpose: claims.pur,
      state: claims.st,
      codeVerifier: claims.cv,
      nonce: claims.nn,
      returnTo: claims.rt,
      linkAdminId: claims.la,
    };
  }
}

function sameSecret(a: string, b: string): boolean {
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y);
}
