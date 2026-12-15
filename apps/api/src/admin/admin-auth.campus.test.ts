import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { UnauthorizedException } from "@nestjs/common";
import type { Queue } from "bullmq";
import type { ServerConfig } from "@badabhai/config";
import type { AdminCampusLink, AdminRole } from "@badabhai/db";
import type { RequestContext } from "../common/request-context";
import { AdminAuthService } from "./admin-auth.service";
import { currentTotpCode, generateTotpEnrollment } from "./admin-mfa";
import { AdminAttemptLockoutService } from "./admin-attempt-lockout.service";
import { fakeRedis } from "./testing/fake-redis";
import type { SsoMfaTicketRecord } from "./campus-sso/admin-sso.store";

/**
 * #3240 / ADR-0074 §5 — the two-step gate after a CAMPUS first factor (security review B1, S8):
 *   - every mint carries the Campus origin (so the 12-hour cap and the kill switch apply);
 *   - the step is a single-use TICKET, never the email-keyed "OTP passed" marker, so the email
 *     step cannot finish a Campus sign-in into an uncapped session;
 *   - the ticket step checks the lockout before spending the ticket, re-checks the link epoch and
 *     the credential epoch, and one wrong code burns it;
 *   - the local doors treat a Campus-owned admin as an unknown email (C7).
 */
const CTX: RequestContext = { correlationId: "11111111-1111-4111-8111-111111111111", requestId: "r" };
const ADMIN_ID = "aaaaaaaa-0000-4000-8000-000000000001";
const LINKED_AT = new Date("2026-12-15T10:00:00.000Z");
const ORIGIN = { sessionEpoch: 5, absoluteExpiresAtSeconds: 2_000_000_000, linkedAtMs: LINKED_AT.getTime() };
const { secret } = generateTotpEnrollment("BadaBhai Admin", ADMIN_ID);

function setup(over: { role?: AdminRole; mfaEnabled?: boolean; trusted?: boolean; link?: Partial<AdminCampusLink> | null } = {}) {
  const config = { ADMIN_MFA_REQUIRED: true, ADMIN_TOTP_ISSUER: "BadaBhai Admin" } as unknown as ServerConfig;
  const account = {
    id: ADMIN_ID,
    role: over.role ?? "ops_admin",
    status: "active",
    mfaEnrolled: true,
    mfaEnabled: over.mfaEnabled ?? true,
    mfaSecretEnc: "v1.seed",
    passwordSetAt: null,
    mustChangePassword: false,
  };
  const admins = {
    emailHash: (e: string) => `h<${e}>`,
    findByEmailHash: vi.fn(async () => account as never),
    findById: vi.fn(async () => account as never),
    setMfaEnrolled: vi.fn(),
    touchLastLogin: vi.fn(async () => undefined),
    enableMfa: vi.fn(async () => true),
    withTransaction: vi.fn(async <T>(cb: (tx: unknown) => Promise<T>) => cb({})),
  };
  const otp = {
    issueAndDispatch: vi.fn(async () => undefined),
    issueWithoutDelivery: vi.fn(async () => undefined),
    verify: vi.fn(async () => undefined),
  };
  const sessions = { create: vi.fn(async () => ({ token: "jwt", expiresInSeconds: 100 })) };
  const mfaStore = {
    save: vi.fn(async () => undefined),
    load: vi.fn(async () => secret),
    markOtpPassed: vi.fn(async () => undefined),
    consumeOtpPending: vi.fn(async () => true),
  };
  const events = { emit: vi.fn(async () => undefined) };
  const devices = { isTrusted: vi.fn(async () => over.trusted ?? false), issue: vi.fn(async () => null) };
  const redis = fakeRedis({});
  const lockout = new AdminAttemptLockoutService(
    { ADMIN_PASSWORD_MAX_ATTEMPTS: 3, ADMIN_PASSWORD_LOCKOUT_SECONDS: 900 } as unknown as ServerConfig,
    { client: Promise.resolve(redis.client) } as unknown as Queue,
  );
  const state = {
    link:
      over.link === null
        ? undefined
        : ({ adminId: ADMIN_ID, roleSource: "campus", sessionEpoch: 5, linkedAt: LINKED_AT, campusDeactivated: false, badabhaiSuspendedAt: null, ...over.link } as AdminCampusLink),
  };
  const links = {
    isCampusOwned: vi.fn(async () => state.link?.roleSource === "campus"),
    findByAdminId: vi.fn(async () => state.link),
  };
  const tickets = new Map<string, SsoMfaTicketRecord>();
  const sso = {
    issueMfaTicket: vi.fn(async (r: SsoMfaTicketRecord) => {
      const t = `ticket-${tickets.size}-${"x".repeat(30)}`;
      tickets.set(t, r);
      return t;
    }),
    peekMfaTicket: vi.fn(async (t: string) => tickets.get(t)),
    takeMfaTicket: vi.fn(async (t: string) => {
      const r = tickets.get(t);
      tickets.delete(t);
      return r;
    }),
  };
  const svc = new AdminAuthService(
    config,
    admins as never,
    otp as never,
    sessions as never,
    mfaStore as never,
    events as never,
    {} as never,
    devices as never,
    lockout,
    links as never,
    sso as never,
  );
  return { svc, sessions, mfaStore, otp, sso, tickets, state, account, lockout };
}

const campus = { origin: ORIGIN, returnTo: "/companies" };

describe("the two-step gate after a Campus sign-in", () => {
  it("two-step ON: a ticket, never the email-keyed marker, and no session yet", async () => {
    const d = setup();
    const out = await d.svc.gateMfaThenMaybeMint(d.account as never, CTX, undefined, campus);
    expect(out).toMatchObject({ status: "mfa_required", needs_enrollment: false });
    expect((out as { mfa_ticket?: string }).mfa_ticket).toMatch(/^ticket-/);
    expect(d.mfaStore.markOtpPassed).not.toHaveBeenCalled();
    expect(d.sessions.create).not.toHaveBeenCalled();
    expect([...d.tickets.values()][0]).toMatchObject({ admin_id: ADMIN_ID, cse: 5, sxp: ORIGIN.absoluteExpiresAtSeconds, return_to: "/companies" });
  });

  it("a local sign-in still uses the marker and gets no ticket", async () => {
    const d = setup({ link: null });
    const out = await d.svc.gateMfaThenMaybeMint(d.account as never, CTX);
    expect((out as { mfa_ticket?: string }).mfa_ticket).toBeUndefined();
    expect(d.mfaStore.markOtpPassed).toHaveBeenCalled();
  });

  it("every branch that mints carries the Campus origin (two-step off; trusted device)", async () => {
    const off = setup({ role: "analyst", mfaEnabled: false });
    await off.svc.gateMfaThenMaybeMint(off.account as never, CTX, undefined, campus);
    expect(off.sessions.create).toHaveBeenCalledWith(ADMIN_ID, "analyst", 0, ORIGIN);

    const trusted = setup({ trusted: true });
    await trusted.svc.gateMfaThenMaybeMint(trusted.account as never, CTX, "device-token-0123456789abcdef", campus);
    expect(trusted.sessions.create).toHaveBeenCalledWith(ADMIN_ID, "ops_admin", 0, ORIGIN);
  });
});

describe("POST /admin/sso/campus/mfa/verify — the ticket step", () => {
  async function ticketFor(d: ReturnType<typeof setup>) {
    const out = await d.svc.gateMfaThenMaybeMint(d.account as never, CTX, undefined, campus);
    return (out as { mfa_ticket: string }).mfa_ticket;
  }

  it("a right code mints a Campus-born session and says where to land", async () => {
    const d = setup();
    const t = await ticketFor(d);
    const out = await d.svc.verifyMfaTicket(t, currentTotpCode(secret), false, CTX);
    expect(out.returnTo).toBe("/companies");
    expect(d.sessions.create).toHaveBeenCalledWith(ADMIN_ID, "ops_admin", 0, ORIGIN);
  });

  it("one wrong code burns the ticket", async () => {
    const d = setup();
    const t = await ticketFor(d);
    const wrong = currentTotpCode(secret) === "000000" ? "111111" : "000000";
    await expect(d.svc.verifyMfaTicket(t, wrong, false, CTX)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(d.svc.verifyMfaTicket(t, currentTotpCode(secret), false, CTX)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(d.sessions.create).not.toHaveBeenCalled();
  });

  it("a locked-out admin is refused BEFORE the ticket is spent", async () => {
    const d = setup();
    for (let i = 0; i < 3; i++) await d.lockout.recordFailure("mfa_login", ADMIN_ID);
    const t = await ticketFor(d);
    await expect(d.svc.verifyMfaTicket(t, currentTotpCode(secret), false, CTX)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(d.sso.takeMfaTicket).not.toHaveBeenCalled();
  });

  it.each([
    ["the link epoch moved", { sessionEpoch: 6 }],
    ["Campus deactivated it", { campusDeactivated: true }],
    ["BadaBhai suspended it", { badabhaiSuspendedAt: new Date() }],
    ["the link was replaced (unlink + re-link)", { linkedAt: new Date(LINKED_AT.getTime() + 1000) }],
  ])("is refused when %s after the ticket was issued", async (_w, change) => {
    const d = setup();
    const t = await ticketFor(d);
    Object.assign(d.state.link!, change);
    await expect(d.svc.verifyMfaTicket(t, currentTotpCode(secret), false, CTX)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it("an unknown ticket is the same neutral 401", async () => {
    const d = setup();
    await expect(d.svc.verifyMfaTicket("nope".repeat(8), "123456", false, CTX)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});

describe("C7 — a Campus-owned admin has no local door", () => {
  it("the emailed code is reserved but never delivered", async () => {
    const d = setup();
    await d.svc.requestLogin({ email: "staff@campus.example" });
    expect(d.otp.issueAndDispatch).not.toHaveBeenCalled();
    expect(d.otp.issueWithoutDelivery).toHaveBeenCalled();
  });

  it("verifying a code, and the email-keyed two-step step, are the neutral 401", async () => {
    const d = setup();
    await expect(d.svc.verifyLogin({ email: "staff@campus.example", code: "123456" }, CTX)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(
      d.svc.verifyMfa({ email: "staff@campus.example", code: currentTotpCode(secret) }, CTX),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(d.sessions.create).not.toHaveBeenCalled();
  });

  it("a BadaBhai-owned linked admin keeps its local doors", async () => {
    const d = setup({ link: { roleSource: "badabhai" } });
    await d.svc.requestLogin({ email: "owner@badabhai.example" });
    expect(d.otp.issueAndDispatch).toHaveBeenCalled();
  });
});
