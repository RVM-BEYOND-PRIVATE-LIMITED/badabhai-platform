import "reflect-metadata";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JwtService } from "@nestjs/jwt";
import type { Queue } from "bullmq";
import type { ServerConfig } from "@badabhai/config";
import type { AdminCampusLink, AdminUser } from "@badabhai/db";
import { AdminSessionService, type CampusSessionOrigin } from "./admin-session.service";
import type { AdminRepository } from "./admin.repository";
import type { AdminCampusLinkRepository } from "./campus-sso/admin-campus-link.repository";

/**
 * #3240 / ADR-0074 §5 — a session born from a Campus sign-in. It carries `src`/`cse`/`sxp`, lives in
 * its own Redis namespace (security review B3: an older build cannot find it), never outlives its
 * absolute end, and dies the moment the switch goes off, the link goes, its epoch moves or Campus
 * says deactivated. A Campus-OWNED admin holds no other kind of session (review B2).
 */
const SECRET = "admin-secret-distinct-from-worker-and-payer";
const ADMIN_ID = "aaaaaaaa-0000-4000-8000-000000000001";

function setup(opts: { enabled?: boolean; link?: Partial<AdminCampusLink> | null } = {}) {
  const store = new Map<string, string>();
  const ttls = new Map<string, number>();
  const redis = {
    async set(key: string, value: string, _mode: string, ttl: number) {
      store.set(key, value);
      ttls.set(key, ttl);
      return "OK";
    },
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async del(...keys: string[]) {
      let n = 0;
      for (const k of keys) if (store.delete(k)) n += 1;
      return n;
    },
    async expire(key: string, ttl: number) {
      ttls.set(key, ttl);
      return 1;
    },
  };
  const config = {
    SESSION_TTL_DAYS: 30,
    CAMPUS_ADMIN_SSO_ENABLED: opts.enabled ?? true,
    CAMPUS_SSO_CLIENT_SECRET: "s".repeat(40),
  } as unknown as ServerConfig;
  const admins = {
    findById: vi.fn(
      async (id: string) =>
        ({ id, role: "ops_admin", status: "active", passwordSetAt: null }) as unknown as AdminUser,
    ),
  } as unknown as AdminRepository;
  const state = {
    link:
      opts.link === null
        ? undefined
        : ({
            adminId: ADMIN_ID,
            roleSource: "campus",
            sessionEpoch: 3,
            linkedAt: LINKED_AT,
            campusDeactivated: false,
            badabhaiSuspendedAt: null,
            ...opts.link,
          } as AdminCampusLink),
  };
  const links = {
    findByAdminId: vi.fn(async () => state.link),
    isCampusOwned: vi.fn(async () => state.link?.roleSource === "campus"),
  } as unknown as AdminCampusLinkRepository;
  const queue = { client: Promise.resolve(redis) } as unknown as Queue;
  const jwt = new JwtService({ secret: SECRET, signOptions: { algorithm: "HS256" } });
  const svc = new AdminSessionService(config, jwt, queue, admins, links);
  return { svc, jwt, store, ttls, state, config };
}

const nowS = () => Math.floor(Date.now() / 1000);
const LINKED_AT = new Date("2026-12-15T10:00:00.123Z");
const origin = (over: Partial<CampusSessionOrigin> = {}): CampusSessionOrigin => ({
  sessionEpoch: 3,
  absoluteExpiresAtSeconds: nowS() + 12 * 3600,
  linkedAtMs: LINKED_AT.getTime(),
  ...over,
});

afterEach(() => vi.useRealTimers());

describe("AdminSessionService — Campus-born sessions (#3240)", () => {
  it("mints src/cse/sxp, in its own Redis namespace, for no longer than the absolute end", async () => {
    const { svc, jwt, store, ttls } = setup();
    const o = origin();
    const { token, expiresInSeconds } = await svc.create(ADMIN_ID, "ops_admin", 0, o);
    const claims = jwt.decode(token) as Record<string, number | string>;
    expect(claims.src).toBe("campus");
    expect(claims.cse).toBe(3);
    expect(claims.sxp).toBe(o.absoluteExpiresAtSeconds);
    expect(claims.exp).toBeLessThanOrEqual(o.absoluteExpiresAtSeconds);
    expect(expiresInSeconds).toBeLessThanOrEqual(12 * 3600);
    const keys = [...store.keys()];
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^admin_sso_session:/);
    expect(ttls.get(keys[0]!)).toBeLessThanOrEqual(12 * 3600);

    const v = await svc.validateAndTouch(token);
    expect(v?.campus).toEqual(o);
    // Sliding never pushes the record past the absolute end.
    expect(ttls.get(keys[0]!)).toBeLessThanOrEqual(12 * 3600);
  });

  it("an ordinary session stays in the ordinary namespace with no Campus claims", async () => {
    const { svc, jwt, store } = setup({ link: null });
    const { token } = await svc.create(ADMIN_ID, "ops_admin", 0);
    expect((jwt.decode(token) as Record<string, unknown>).src).toBeUndefined();
    expect([...store.keys()][0]).toMatch(/^admin_session:/);
    expect(await svc.validateAndTouch(token)).not.toBeNull();
  });

  it("a build that only knows `admin_session:` cannot find a Campus session (rollback is closed)", async () => {
    const { svc, store } = setup();
    await svc.create(ADMIN_ID, "ops_admin", 0, origin());
    expect([...store.keys()].some((k) => k.startsWith("admin_session:"))).toBe(false);
  });

  it("dies when the switch is turned off", async () => {
    const { svc, config } = setup();
    const { token } = await svc.create(ADMIN_ID, "ops_admin", 0, origin());
    (config as { CAMPUS_ADMIN_SSO_ENABLED: boolean }).CAMPUS_ADMIN_SSO_ENABLED = false;
    expect(await svc.validateAndTouch(token)).toBeNull();
  });

  it("dies when the client secret is removed (the same on/off as the routes)", async () => {
    const { svc, config } = setup();
    const { token } = await svc.create(ADMIN_ID, "ops_admin", 0, origin());
    (config as { CAMPUS_SSO_CLIENT_SECRET?: string }).CAMPUS_SSO_CLIENT_SECRET = undefined;
    expect(await svc.validateAndTouch(token)).toBeNull();
  });

  it("an unlink followed by a re-link does NOT revive an old session (re-review N-B1)", async () => {
    const { svc, state } = setup({ link: { roleSource: "badabhai", sessionEpoch: 0 } });
    const { token } = await svc.create(ADMIN_ID, "super_admin", 0, origin({ sessionEpoch: 0 }));
    expect(await svc.validateAndTouch(token)).not.toBeNull();
    // Unlink deletes the row; the re-link is a NEW row, epoch 0 again, a later linked_at.
    state.link = { ...state.link!, linkedAt: new Date(LINKED_AT.getTime() + 60_000), sessionEpoch: 0 };
    expect(await svc.validateAndTouch(token)).toBeNull();
  });

  it("dies when BadaBhai suspends the linked admin", async () => {
    const { svc, state } = setup({ link: { roleSource: "badabhai" } });
    const { token } = await svc.create(ADMIN_ID, "super_admin", 0, origin());
    state.link!.badabhaiSuspendedAt = new Date();
    expect(await svc.validateAndTouch(token)).toBeNull();
  });

  it("dies past its absolute end, whatever the activity", async () => {
    const { svc } = setup();
    const { token } = await svc.create(ADMIN_ID, "ops_admin", 0, origin({ absoluteExpiresAtSeconds: nowS() + 60 }));
    expect(await svc.validateAndTouch(token)).not.toBeNull();
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 61_000);
    expect(await svc.validateAndTouch(token)).toBeNull();
  });

  it.each([
    ["the epoch moved", { sessionEpoch: 4 }],
    ["Campus says deactivated", { campusDeactivated: true }],
  ])("dies when %s", async (_what, change) => {
    const { svc, state } = setup();
    const { token } = await svc.create(ADMIN_ID, "ops_admin", 0, origin());
    Object.assign(state.link!, change);
    expect(await svc.validateAndTouch(token)).toBeNull();
  });

  it("dies when the link is gone (an unlink)", async () => {
    const { svc, state } = setup({ link: { roleSource: "badabhai" } });
    const { token } = await svc.create(ADMIN_ID, "super_admin", 0, origin());
    expect(await svc.validateAndTouch(token)).not.toBeNull();
    state.link = undefined;
    expect(await svc.validateAndTouch(token)).toBeNull();
  });

  it("a Campus-OWNED admin holding an ordinary session is refused (review B2)", async () => {
    const { svc } = setup({ link: { roleSource: "campus" } });
    const { token } = await svc.create(ADMIN_ID, "ops_admin", 0);
    expect(await svc.validateAndTouch(token)).toBeNull();
  });

  it("a BadaBhai-owned linked admin keeps its ordinary sessions", async () => {
    const { svc } = setup({ link: { roleSource: "badabhai" } });
    const { token } = await svc.create(ADMIN_ID, "super_admin", 0);
    expect(await svc.validateAndTouch(token)).not.toBeNull();
  });

  it("a refresh keeps the origin and never extends the absolute end", async () => {
    const { svc, jwt } = setup();
    const o = origin({ absoluteExpiresAtSeconds: nowS() + 3600 });
    const { token } = await svc.create(ADMIN_ID, "ops_admin", 0, o);
    const v = await svc.validateAndTouch(token);
    const fresh = await svc.mint(ADMIN_ID, v!.sid, "ops_admin", 0, v!.campus);
    const claims = jwt.decode(fresh.token) as Record<string, number>;
    expect(claims.sxp).toBe(o.absoluteExpiresAtSeconds);
    expect(claims.exp).toBeLessThanOrEqual(o.absoluteExpiresAtSeconds);
    expect(fresh.expiresInSeconds).toBeLessThanOrEqual(3600);
  });

  it("a forged token claiming a Campus origin its record does not carry is refused", async () => {
    const { svc, jwt } = setup();
    const { token } = await svc.create(ADMIN_ID, "ops_admin", 0, origin());
    const c = jwt.decode(token) as Record<string, unknown>;
    const forged = await jwt.signAsync({ sub: c.sub, sid: c.sid, typ: "admin", role: "ops_admin", pwe: 0, src: "campus", cse: 3, sxp: nowS() + 99_999, csl: LINKED_AT.getTime() });
    expect(await svc.validateAndTouch(forged)).toBeNull();
  });

  it("logout deletes the record in either namespace", async () => {
    const { svc, store } = setup();
    const { token } = await svc.create(ADMIN_ID, "ops_admin", 0, origin());
    const v = await svc.validateAndTouch(token);
    await svc.revoke(v!.sid);
    expect(store.size).toBe(0);
  });
});
