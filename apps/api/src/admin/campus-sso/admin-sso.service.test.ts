import "reflect-metadata";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { JwtService } from "@nestjs/jwt";
import { NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import type { ServerConfig } from "@badabhai/config";
import type { AdminCampusLink, AdminUser } from "@badabhai/db";
import { AdminSsoService } from "./admin-sso.service";
import { CampusSsoFlowTokens } from "./campus-sso-flow";
import { CampusSsoUnavailable } from "./campus-sso.contract";

/**
 * #3240 / ADR-0074 — the Campus sign-in service, end to end over a REAL signed id_token (a key made
 * here), with the database, Campus and the two-step gate faked. What it pins:
 *   - off (switch or secret missing) is a 404 and advertises nothing;
 *   - the authorize URL carries S256 PKCE, state and nonce, and writes nothing server-side;
 *   - a first sign-in creates a PENDING admin with the mapped role (never super_admin) and refuses an
 *     email that already belongs to a BadaBhai admin (no email linking, C2);
 *   - a deactivated or BadaBhai-suspended link is refused before the gate (B4, B5);
 *   - an active admin reaches the gate with a 12-hour Campus origin; a role change bumps the epoch;
 *   - a replayed token and a state from another sign-in are refused, neutrally.
 */
const NOW = () => Math.floor(Date.now() / 1000);
const SUB = "3f0c1d6e-1b8a-4c3e-9a51-2f8d7c6b5a49";
const ADMIN_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const CTX = { correlationId: "c0a8f3a2-6a43-4c2f-8a7e-9b1d2e3f4a5b", requestId: "r" };
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
function idToken(nonce: string, over: Record<string, unknown> = {}): string {
  const h = b64({ alg: "ES256", kid: "k1" });
  const p = b64({
    iss: "https://jobs.rvmcad.org",
    aud: "badabhai-admin",
    sub: SUB,
    email: "staff@campus.example",
    email_verified: true,
    name: "Campus Staff",
    campus_role: "super_admin",
    nonce,
    iat: NOW() - 5,
    exp: NOW() + 295,
    jti: `jti-${Math.random().toString(36).slice(2)}`,
    ...over,
  });
  const s = sign("sha256", Buffer.from(`${h}.${p}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${h}.${p}.${s.toString("base64url")}`;
}

function setup(opts: {
  enabled?: boolean;
  secret?: string | undefined;
  link?: Partial<AdminCampusLink> | null;
  account?: Partial<AdminUser>;
  emailTaken?: boolean;
} = {}) {
  const config = {
    CAMPUS_ADMIN_SSO_ENABLED: opts.enabled ?? true,
    CAMPUS_SSO_CLIENT_SECRET: "secret" in opts ? opts.secret : "s".repeat(40),
    CAMPUS_SSO_ISSUER: "https://jobs.rvmcad.org",
    CAMPUS_SSO_CLIENT_ID: "badabhai-admin",
    CAMPUS_SSO_REDIRECT_URI: "https://admin.badabhai.ai/auth/campus/callback",
    ADMIN_SSO_SESSION_MAX_HOURS: 12,
  } as unknown as ServerConfig;

  const state = {
    link:
      opts.link === null || opts.link === undefined
        ? undefined
        : ({
            adminId: ADMIN_ID,
            campusAdminId: SUB,
            roleSource: "campus",
            campusRole: "super_admin",
            campusDeactivated: false,
            badabhaiSuspendedAt: null,
            sessionEpoch: 2,
            linkedAt: new Date(),
            ...opts.link,
          } as AdminCampusLink),
    account: {
      id: ADMIN_ID,
      role: "ops_admin",
      status: "active",
      mustChangePassword: false,
      mfaEnabled: true,
      mfaEnrolled: true,
      ...opts.account,
    } as AdminUser,
    nonce: "",
  };

  const admins = {
    emailHash: (e: string) => `h:${e}`,
    findByEmailHash: vi.fn(async () => (opts.emailTaken ? state.account : undefined)),
    findById: vi.fn(async () => state.account),
    withTransaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb({})),
    createPendingFromCampus: vi.fn(async () => ({ id: ADMIN_ID })),
    updateRole: vi.fn(async (_id: string, role: string) => {
      state.account = { ...state.account, role } as AdminUser;
      return state.account;
    }),
    transitionStatus: vi.fn(),
  };
  const links = {
    findByCampusAdminId: vi.fn(async () => state.link),
    findByAdminId: vi.fn(async () => state.link),
    listAwaitingApproval: vi.fn(async () => []),
    insert: vi.fn(async () => state.link),
    applyFact: vi.fn(async (_id: string, fact: { bumpSessionEpoch?: boolean; campusRole?: string }) => {
      if (!state.link) return undefined;
      state.link = {
        ...state.link,
        ...(fact.campusRole ? { campusRole: fact.campusRole } : {}),
        sessionEpoch: state.link.sessionEpoch + (fact.bumpSessionEpoch ? 1 : 0),
      } as AdminCampusLink;
      return state.link;
    }),
  };
  const usedJti = new Set<string>();
  const store = {
    claimJti: vi.fn(async (jti: string) => {
      if (usedJti.has(jti)) return false;
      usedJti.add(jti);
      return true;
    }),
  };
  let tokenOver: Record<string, unknown> = {};
  const client = {
    exchangeCode: vi.fn(async () => idToken(state.nonce, tokenOver)),
    keyFor: vi.fn(async (kid: string) => (kid === "k1" ? publicKey : undefined)),
  };
  const flows = new CampusSsoFlowTokens(new JwtService({ secret: "x".repeat(32) }));
  const auth = {
    gateMfaThenMaybeMint: vi.fn(async () => ({
      access_token: "t",
      token_type: "Bearer" as const,
      expires_in_seconds: 100,
      admin_id: ADMIN_ID,
      role: "ops_admin" as const,
    })),
  };
  const events = { emit: vi.fn(async () => undefined) };
  const svc = new AdminSsoService(
    config,
    admins as never,
    links as never,
    store as never,
    client as never,
    flows,
    auth as never,
    {} as never,
    {} as never,
    events as never,
  );

  /** Start a sign-in and capture its flow token, state and nonce the way Campus would see them. */
  async function begin(returnTo?: string) {
    const started = await svc.beginSignIn(returnTo);
    const url = new URL(started.authorize_url);
    state.nonce = url.searchParams.get("nonce")!;
    return { started, url, stateParam: url.searchParams.get("state")! };
  }
  async function signIn(over: Record<string, unknown> = {}, returnTo?: string) {
    tokenOver = over;
    const { started, stateParam } = await begin(returnTo);
    return svc.completeSignIn(
      { flow_token: started.flow_token, state: stateParam, code: "campus-code" },
      CTX as never,
    );
  }
  return { svc, state, admins, links, store, client, auth, events, begin, signIn, flows };
}

describe("AdminSsoService — switch and start", () => {
  it("the status names Campus's admin home and its logout, returning to our exact sign-in page", () => {
    expect(setup().svc.status()).toEqual({
      enabled: true,
      campus_admin_url: "https://jobs.rvmcad.org/admin/dashboard",
      campus_logout_url: "https://jobs.rvmcad.org/admin/logout?return_to=https%3A%2F%2Fadmin.badabhai.ai%2Flogin",
    });
  });

  it("off, or on without the client secret, is a 404 and the status says disabled", async () => {
    for (const s of [setup({ enabled: false }), setup({ secret: undefined })]) {
      expect(s.svc.status().enabled).toBe(false);
      await expect(s.svc.beginSignIn("/dashboard")).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        s.svc.completeSignIn({ flow_token: "x".repeat(30), state: "s".repeat(43), code: "c" }, CTX as never),
      ).rejects.toBeInstanceOf(NotFoundException);
    }
  });

  it("the authorize URL is Campus's, with client, exact redirect, state, S256 challenge and nonce", async () => {
    const { begin, flows } = setup();
    const { started, url, stateParam } = await begin("/companies");
    expect(`${url.origin}${url.pathname}`).toBe("https://jobs.rvmcad.org/admin/sso/badabhai");
    expect(url.searchParams.get("client_id")).toBe("badabhai-admin");
    expect(url.searchParams.get("redirect_uri")).toBe("https://admin.badabhai.ai/auth/campus/callback");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const flow = await flows.read(started.flow_token, stateParam, "sign_in");
    expect(flow?.returnTo).toBe("/companies");
    const challenge = createHash("sha256").update(flow!.codeVerifier).digest("base64url");
    expect(url.searchParams.get("code_challenge")).toBe(challenge);
    // The verifier never leaves in the URL.
    expect(started.authorize_url).not.toContain(flow!.codeVerifier);
  });
});

describe("AdminSsoService — completing a Campus sign-in", () => {
  it("a first sign-in creates a PENDING admin with the mapped role and answers awaiting_approval", async () => {
    const { signIn, admins, links, events, auth } = setup({ link: null });
    const out = await signIn({ campus_role: "admin" });
    expect(out).toEqual({ status: "awaiting_approval" });
    expect(admins.createPendingFromCampus).toHaveBeenCalledWith(
      { email: "staff@campus.example", name: "Campus Staff", role: "analyst" },
      expect.anything(),
    );
    expect(links.insert).toHaveBeenCalledWith(
      expect.objectContaining({ campusAdminId: SUB, roleSource: "campus", campusRole: "admin" }),
      expect.anything(),
    );
    const emitted = (events.emit.mock.calls as unknown as Array<[Record<string, any>]>)[0]![0];
    expect(emitted.actor).toEqual({ actor_type: "system", actor_id: null });
    expect(emitted.payload.action_code).toBe("admin_sso_created");
    expect(JSON.stringify(emitted)).not.toContain("campus.example");
    expect(auth.gateMfaThenMaybeMint).not.toHaveBeenCalled();
  });

  it("a Campus super_admin is created as ops_admin, never super_admin", async () => {
    const { signIn, admins } = setup({ link: null });
    await signIn({ campus_role: "super_admin" });
    expect(admins.createPendingFromCampus).toHaveBeenCalledWith(
      expect.objectContaining({ role: "ops_admin" }),
      expect.anything(),
    );
  });

  it("an email that already belongs to a BadaBhai admin is refused, not linked (C2)", async () => {
    const { signIn, admins, links } = setup({ link: null, emailTaken: true });
    expect(await signIn()).toEqual({ status: "refused" });
    expect(admins.createPendingFromCampus).not.toHaveBeenCalled();
    expect(links.insert).not.toHaveBeenCalled();
  });

  it("a pending Campus-created admin is told it is awaiting approval, with no session", async () => {
    const { signIn, auth } = setup({ link: {}, account: { status: "pending" } });
    expect(await signIn()).toEqual({ status: "awaiting_approval" });
    expect(auth.gateMfaThenMaybeMint).not.toHaveBeenCalled();
  });

  it.each([
    ["Campus deactivated it", { campusDeactivated: true }],
    ["BadaBhai suspended it", { badabhaiSuspendedAt: new Date() }],
  ])("refuses before the gate when %s (no reactivation by sign-in)", async (_w, link) => {
    const { signIn, auth } = setup({ link });
    expect(await signIn()).toEqual({ status: "refused" });
    expect(auth.gateMfaThenMaybeMint).not.toHaveBeenCalled();
  });

  it("an active admin reaches the unchanged gate with a 12-hour Campus origin and return_to", async () => {
    const { signIn, auth } = setup({ link: {} });
    const out = await signIn({}, "/candidates");
    expect(out).toMatchObject({ status: "signed_in", return_to: "/candidates", access_token: "t" });
    const [, , , campus] = auth.gateMfaThenMaybeMint.mock.calls[0] as unknown as [
      unknown,
      unknown,
      unknown,
      { origin: { sessionEpoch: number; absoluteExpiresAtSeconds: number }; returnTo: string },
    ];
    expect(campus.origin.sessionEpoch).toBe(2);
    expect(campus.origin.absoluteExpiresAtSeconds - NOW()).toBeGreaterThan(12 * 3600 - 5);
    expect(campus.origin.absoluteExpiresAtSeconds - NOW()).toBeLessThanOrEqual(12 * 3600);
    expect(campus.returnTo).toBe("/candidates");
  });

  it("a Campus role change at sign-in updates the role and bumps the epoch BEFORE the gate (B6)", async () => {
    const { signIn, auth, admins, state } = setup({ link: {}, account: { role: "analyst" } });
    await signIn({ campus_role: "super_admin" });
    expect(admins.updateRole).toHaveBeenCalledWith(ADMIN_ID, "ops_admin", expect.anything());
    const [account, , , campus] = auth.gateMfaThenMaybeMint.mock.calls[0] as unknown as [
      AdminUser,
      unknown,
      unknown,
      { origin: { sessionEpoch: number } },
    ];
    expect(account.role).toBe("ops_admin");
    expect(campus.origin.sessionEpoch).toBe(3);
    expect(state.link!.sessionEpoch).toBe(3);
  });

  it.each([
    ["two-step is off", { mfaEnabled: false }],
    ["its authenticator was reset", { mfaEnrolled: false }],
  ])("a BadaBhai-owned linked admin is refused when %s (no Campus-password-only way in)", async (_w, account) => {
    const { signIn, auth } = setup({ link: { roleSource: "badabhai" }, account: { role: "super_admin", ...account } });
    expect(await signIn()).toEqual({ status: "refused" });
    expect(auth.gateMfaThenMaybeMint).not.toHaveBeenCalled();
  });

  it("the origin names the link it was born under (its linked_at)", async () => {
    const { signIn, auth, state } = setup({ link: {} });
    await signIn();
    const [, , , campus] = auth.gateMfaThenMaybeMint.mock.calls[0] as unknown as [unknown, unknown, unknown, { origin: { linkedAtMs: number } }];
    expect(campus.origin.linkedAtMs).toBe(state.link!.linkedAt.getTime());
  });

  it("a BadaBhai-owned linked admin keeps its BadaBhai role whatever Campus says", async () => {
    const { signIn, admins } = setup({ link: { roleSource: "badabhai" }, account: { role: "super_admin" } });
    await signIn({ campus_role: "admin" });
    expect(admins.updateRole).not.toHaveBeenCalled();
  });

  it("refuses a state from another sign-in, a replayed token, and a must-change-password account", async () => {
    const a = setup({ link: {} });
    const { started } = await a.begin();
    expect(
      await a.svc.completeSignIn({ flow_token: started.flow_token, state: "z".repeat(43), code: "c" }, CTX as never),
    ).toEqual({ status: "refused" });

    const b = setup({ link: {} });
    const fixed = { jti: "jti-the-same-one" };
    expect(await b.signIn(fixed)).toMatchObject({ status: "signed_in" });
    expect(await b.signIn(fixed)).toEqual({ status: "refused" });

    const c = setup({ link: {}, account: { mustChangePassword: true } });
    expect(await c.signIn()).toEqual({ status: "refused" });
  });

  it("Campus being down is a 503, not a refusal", async () => {
    const { svc, client, begin } = setup({ link: {} });
    client.exchangeCode.mockRejectedValueOnce(new CampusSsoUnavailable("timeout"));
    const { started, stateParam } = await begin();
    await expect(
      svc.completeSignIn({ flow_token: started.flow_token, state: stateParam, code: "c" }, CTX as never),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
