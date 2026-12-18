import "reflect-metadata";
import { describe, it, expect, vi } from "vitest";
import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { Queue } from "bullmq";
import type { ServerConfig } from "@badabhai/config";
import { PinService, type VerifyPinInput } from "./pin.service";
import { PinHasher, CURRENT_PIN_PEPPER_VERSION } from "./pin-hasher.service";
import { PinSetSchema, PinResetConfirmSchema } from "./pin.dto";
import {
  WorkerAccountDeletedException,
  WorkerAccountSuspendedException,
  WORKER_ACCOUNT_DELETED_CODE,
} from "./worker-account-deleted.exception";

/**
 * SERVICE behaviour for the device-bound unlock PIN (ADR-0026 Phase 3). Every collaborator is
 * an in-memory double — NO live Redis / Postgres / scrypt. The scrypt round-trip is covered in
 * packages/db/src/crypto.test.ts; here we drive the throttle state machine, the neutral no-
 * oracle contract, the force-OTP durability across a Redis flush, and the PII-free events.
 *
 * Mirrors the auth test style: a `build()` factory wiring doubles, PII-crypto that never echoes
 * the raw value, and explicit `JSON.stringify(event)` PII assertions.
 */

const ctx = { requestId: "req-1", correlationId: "11111111-1111-4111-8111-111111111111" };

const PHONE = "+919876543210";
const WORKER = "worker-1";
const DEVICE = "device-1";
const REFRESH = "rt_opaque_value";
/** The refresh token the (doubled) reset mint hands back — distinct from REFRESH. */
const MINTED_REFRESH = "rt_minted_by_reset";
const GOOD_PIN = "1357";
const WRONG_PIN = "2468";

const BASE_CONFIG = {
  PIN_LENGTH: 4,
  PIN_MAX_ATTEMPTS: 5,
  PIN_LOCKOUT_BASE_SECONDS: 60,
  PIN_MAX_LOCKOUT_CYCLES: 5,
} as unknown as ServerConfig;

// ---------------------------------------------------------------------------
// In-memory doubles
// ---------------------------------------------------------------------------

/**
 * Redis double covering ONLY the commands the PIN throttle uses: get / set key val EX sec /
 * del. Same shape as session.service.test.ts makeRedis(), trimmed to the `pin_throttle:*`
 * surface. `store` is exposed so a test can simulate a Redis flush (store.clear()).
 */
function makeRedis() {
  const store = new Map<string, string>();
  const calls: Array<[string, ...unknown[]]> = [];
  const client = {
    async get(key: string) {
      calls.push(["get", key]);
      return store.get(key) ?? null;
    },
    async set(key: string, value: string, mode: "EX", seconds: number) {
      calls.push(["set", key, value, mode, seconds]);
      store.set(key, value);
      return "OK";
    },
    async del(...keys: string[]) {
      calls.push(["del", ...keys]);
      let n = 0;
      for (const k of keys) if (store.delete(k)) n += 1;
      return n;
    },
  };
  return { store, calls, client };
}

/**
 * A deterministic PIN hasher double standing in for the real scrypt boundary. `hash` wraps the
 * PIN in a non-identity envelope; `verify` unwraps + version-checks (fails closed on a wrong
 * version, matching the real boundary). `verify` is a vi.fn so a test can assert scrypt was /
 * was NOT consulted on a given path. The format method delegates to the REAL
 * PinHasher (the actual policy under test for setPin/resetConfirm).
 */
function makeHasher() {
  const realPolicy = new PinHasher(BASE_CONFIG, {} as never);
  const verify = vi.fn((pin: string, token: string, version: number) => {
    if (version !== CURRENT_PIN_PEPPER_VERSION) return false;
    return token === `pin$${pin}`;
  });
  const hash = vi.fn((pin: string) => ({
    pinHash: `pin$${pin}`,
    pepperVersion: CURRENT_PIN_PEPPER_VERSION,
  }));
  return {
    verify,
    hash,
    isCorrectFormat: (pin: string) => realPolicy.isCorrectFormat(pin),
  };
}

/** A mutable in-memory `worker_credentials` row + a PinRepository double over it. */
function makeCred(
  over: Partial<{
    pinHash: string;
    pepperVersion: number;
    failedAttempts: number;
    lockedUntil: Date | null;
    lockoutCycles: number;
    otpCycleCount: number;
  }> = {},
) {
  return {
    workerId: WORKER,
    pinHash: `pin$${GOOD_PIN}`,
    pepperVersion: CURRENT_PIN_PEPPER_VERSION,
    failedAttempts: 0,
    lockedUntil: null as Date | null,
    lockoutCycles: 0,
    otpCycleCount: 0,
    ...over,
  };
}

/**
 * A PinRepository double over a single mutable credential row (or `null` = no PIN set). All
 * methods are vi.fn so tests can assert call-shape, while mutating the shared `row` so the
 * durable force-OTP state survives a Redis flush exactly like the real DB mirror.
 */
function makePins(initial: ReturnType<typeof makeCred> | null) {
  const state = { row: initial };
  const upsertPin = vi.fn(async (workerId: string, pinHash: string, pepperVersion: number) => {
    // Fresh start: a set/reset clears the WHOLE throttle incl. otp_cycle_count.
    state.row = makeCred({ pinHash, pepperVersion });
    state.row.workerId = workerId;
  });
  const findByWorkerId = vi.fn(async () => state.row ?? undefined);
  const clearThrottle = vi.fn(async () => {
    if (state.row) {
      state.row.failedAttempts = 0;
      state.row.lockedUntil = null;
      state.row.lockoutCycles = 0;
      // Deliberately LEAVES otp_cycle_count.
    }
  });
  const incrementOtpCycle = vi.fn(async () => {
    if (!state.row) return 0;
    state.row.otpCycleCount += 1;
    return state.row.otpCycleCount;
  });
  const recordFailureEscalation = vi.fn(
    async (_workerId: string, args: { lockoutCycles: number; otpCycleCount: number }) => {
      if (state.row) {
        state.row.failedAttempts = 0; // a lockout STEP resets the transient failed counter
        // MUST mirror the real repo's GREATEST monotonic write (pin.repository.ts): the two
        // force-OTP latches only ever RISE, so a lagging non-final write from a second device
        // cannot clobber a concurrently-raised latch. pin.repository.test.ts pins the SQL side.
        state.row.lockoutCycles = Math.max(state.row.lockoutCycles, args.lockoutCycles);
        state.row.otpCycleCount = Math.max(state.row.otpCycleCount, args.otpCycleCount);
      }
    },
  );
  const recordFailedAttempts = vi.fn(async (_workerId: string, failedAttempts: number) => {
    if (state.row) state.row.failedAttempts = failedAttempts;
  });
  return {
    state,
    repo: {
      upsertPin,
      findByWorkerId,
      clearThrottle,
      incrementOtpCycle,
      recordFailureEscalation,
      recordFailedAttempts,
      // #2562 — no admin reset in these fixtures; the durable gate is tested separately.
      latestAdminPinResetAt: vi.fn(async () => null),
    },
  };
}

/** A SessionService double that mints a deterministic login-shape session. */
function makeSessions(
  resolved: { workerId: string; deviceId: string } | null,
  tombstone: { erased?: boolean; erasedRejects?: boolean } = {},
) {
  const ABSOLUTE_MS = Date.UTC(2026, 8, 25);
  return {
    resolveRefreshToken: vi.fn().mockResolvedValue(
      resolved === null
        ? null
        : { ...resolved, createdViaOtpAtMs: 1_700_000_000_000 },
    ),
    // #2562 - no sweep watermark in these fixtures.
    sessionsRevokedAtMs: vi.fn().mockResolvedValue(null),
    // #2113 — the erased-credential tombstone read (a0). Default: no tombstone. `erasedRejects`
    // models the read itself failing, which must land on the neutral 401, never the 410.
    isErasedRefreshToken: tombstone.erasedRejects
      ? vi.fn().mockRejectedValue(new Error("redis down"))
      : vi.fn().mockResolvedValue(tombstone.erased ?? false),
    create: vi.fn().mockResolvedValue({
      access: { token: "jwt.token.value", expiresInSeconds: 2592000 },
      refresh: { token: "rt_new_value", expiresInSeconds: 7776000 },
      session: { tier: 0, expiresAtMs: Date.UTC(2026, 6, 27), requiresOtpAfterMs: ABSOLUTE_MS },
    }),
  };
}

/** Stub PII crypto — phone hash never echoes the raw phone. */
const pii = {
  hashPhone: (phone: string) => `hmac:${phone.length}`,
} as never;

interface BuildOpts {
  config?: Partial<ServerConfig>;
  cred?: ReturnType<typeof makeCred> | null;
  resolved?: { workerId: string; deviceId: string } | null;
  device?: { id: string } | null;
  otpVerifyThrows?: boolean;
  /** Latest worker_consents row for the A5 consent-on-resume gate. undefined = never consented. */
  consent?: { revokedAt: Date | null };
  /** #994 — make the post-write session mint fail, to pin the fail-closed ordering. */
  mintThrows?: boolean;
  /**
   * #1164 cold-start gap — does the resolved worker ROW still exist? Default true (present).
   * `false` models an out-of-band `DELETE FROM workers` whose Redis refresh token survived.
   */
  workerExists?: boolean;
  /** Make the existence probe THROW (a DB blip) — must fail SAFE to the neutral path, no 410. */
  existsByIdThrows?: boolean;
  /** #2562 — the resolved worker's durable status is `suspended`. */
  workerSuspended?: boolean;
  /** #3215 — the worker found by phone is `pending` (created by the Campus link or the import). */
  workerPending?: boolean;
  /** #3215 — the activation misses (the row changed in between). */
  activateMisses?: boolean;
  /** #2113 — an erased-credential tombstone exists for the presented refresh token. */
  erased?: boolean;
  /** #2113 — the tombstone read REJECTS (a Redis blip) — must fail SAFE to the neutral 401. */
  erasedRejects?: boolean;
}

function build(opts: BuildOpts = {}) {
  const config = { ...BASE_CONFIG, ...opts.config } as ServerConfig;
  const redis = makeRedis();
  const queue = { client: Promise.resolve(redis.client) } as unknown as Queue;
  const emit = vi.fn().mockResolvedValue(undefined);
  const events = { emit } as never;
  const hasher = makeHasher();

  const credInitial = opts.cred === undefined ? makeCred() : opts.cred; // undefined → default row; null → no PIN
  const pins = makePins(credInitial);

  const resolved =
    opts.resolved === undefined ? { workerId: WORKER, deviceId: DEVICE } : opts.resolved;
  const sessions = makeSessions(resolved, {
    erased: opts.erased,
    erasedRejects: opts.erasedRejects,
  });

  const device = opts.device === undefined ? { id: DEVICE } : opts.device;
  const devices = { findActiveById: vi.fn().mockResolvedValue(device) };

  // Shaped like the row the REAL findByPhoneHash returns — it is a `select()`, i.e. SELECT *,
  // so it carries the encrypted phone, the phone hash and the name alongside the three fields
  // the mint reads. The PII columns are here ON PURPOSE: without them the "no phone crosses
  // the mint seam" assertion below is vacuous (a `{ id, status }` double structurally cannot
  // leak a phone, so it would pass no matter what resetConfirm did).
  const workers = {
    findByPhoneHash: vi.fn().mockResolvedValue({
      id: WORKER,
      status: opts.workerSuspended ? "suspended" : opts.workerPending ? "pending" : "active",
      deletionScheduledAt: null,
      phoneE164: `enc:${PHONE}`, // the at-rest ciphertext envelope
      phoneHash: "hmac:13",
      fullName: "enc:worker-name",
      preferredLanguage: "hi",
    }),
    // #1164 cold-start gap — the out-of-band-deletion existence probe verifyPin now takes
    // straight off the resolved (Redis) identity, before the cascade-emptied device/credential
    // gates. Default true (present); `workerExists:false` models a deleted row, and
    // `existsByIdThrows` a DB blip that must fail SAFE (never a false 410).
    existsById: opts.existsByIdThrows
      ? vi.fn().mockRejectedValue(new Error("db down"))
      : vi.fn().mockResolvedValue(opts.workerExists ?? true),
    // #2562 — the durable-status probe. Good path defaults to `active`; `workerSuspended`
    // models an admin suspension, which must beat the device/credential gates.
    findSelfView: opts.existsByIdThrows
      ? vi.fn().mockRejectedValue(new Error("db down"))
      : opts.workerExists === false
        ? vi.fn().mockResolvedValue(undefined)
        : vi.fn().mockResolvedValue({
            status: opts.workerSuspended ? "suspended" : "active",
            deletionScheduledAt: null,
          }),
  };

  const otp = {
    verify: opts.otpVerifyThrows
      ? vi.fn().mockRejectedValue(new UnauthorizedException("Incorrect code"))
      : vi.fn().mockResolvedValue(undefined),
  };
  const auth = {
    requestOtp: vi.fn().mockResolvedValue({ success: true }),
    // #3215 — the OTP sign-in's own activation of a pending row.
    activatePending: vi.fn(async (id: string) =>
      opts.activateMisses ? undefined : { id, status: "active" },
    ),
    // #994 — the shared post-verification mint seam. Deterministic login-shape payload; the
    // point of the double is that resetConfirm RETURNS it and passes the resolved worker +
    // device_info through, never a phone (a reset must not be able to create an account).
    mintSessionForWorker: opts.mintThrows
      ? vi.fn().mockRejectedValue(new Error("redis down"))
      : vi.fn().mockResolvedValue({
          access_token: "jwt.reset.value",
          token_type: "Bearer",
          expires_in_seconds: 900, // a real ACCESS token TTL, not the 30d session TTL
          worker_id: WORKER,
          is_new_worker: false,
          status: "active",
          pin_set: true,
          refresh_token: MINTED_REFRESH,
          refresh_expires_in_seconds: 7776000,
          session: {
            tier: 0,
            expires_at: "2026-07-27T00:00:00.000Z",
            requires_otp_after: null,
          },
        }),
  };
  const consents = { findLatestByWorker: vi.fn(async () => opts.consent) };

  const svc = new PinService(
    config,
    events,
    pii,
    hasher as unknown as PinHasher,
    pins.repo as never,
    workers as never,
    sessions as never,
    devices as never,
    otp as never,
    auth as never,
    consents as never,
    queue,
  );

  return { svc, redis, emit, hasher, pins, sessions, devices, workers, otp, auth, consents };
}

/** All event names emitted, in order. */
const emittedNames = (emit: ReturnType<typeof vi.fn>) =>
  emit.mock.calls.map((c) => (c[0] as { event_name: string }).event_name);

/** The (last) emitted event with the given name. */
const eventNamed = (emit: ReturnType<typeof vi.fn>, name: string) =>
  emit.mock.calls
    .map(
      (c) =>
        c[0] as {
          event_name: string;
          payload: Record<string, unknown>;
          actor?: Record<string, unknown>;
          subject?: Record<string, unknown>;
        },
    )
    .filter((e) => e.event_name === name)
    .pop();

const verifyInput = (over: Partial<VerifyPinInput> = {}): VerifyPinInput => ({
  refreshToken: REFRESH,
  pin: GOOD_PIN,
  ...over,
});

/** Assert a thrown verify failure is the ONE neutral 401 (no oracle in status/body). */
async function expectNeutral401(p: Promise<unknown>) {
  await expect(p).rejects.toBeInstanceOf(UnauthorizedException);
  await p.catch((e: UnauthorizedException) => {
    expect(e.getStatus()).toBe(401);
    expect(e.message).toBe("Could not verify PIN");
  });
}

// ===========================================================================
// CASE 2 — setPin
// ===========================================================================
describe("PinService.setPin", () => {
  it("rejects a wrong-LENGTH PIN with 400 BEFORE hashing", async () => {
    const { svc, hasher, pins, emit } = build();
    await expect(svc.setPin(WORKER, "135", ctx, Date.now())).rejects.toBeInstanceOf(BadRequestException);
    expect(hasher.hash).not.toHaveBeenCalled();
    expect(pins.repo.upsertPin).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it("ACCEPTS every PIN the old denylist refused (#1462)", async () => {
    // OWNER RULING 2026-09-08, and the assertion is inverted rather than deleted. Each of these
    // used to be a 400 on the first screen a worker meets: he picked a PIN he would remember, the
    // API refused it, and the app showed "PIN set nahi hua". The strength policy is gone —
    // client and server — so every one of them must now write a credential row.
    const wasDenylisted = [
      "0000",
      "1111",
      "2222",
      "9999", // all-same
      "1234",
      "2345",
      "6789", // ascending
      "4321",
      "9876", // descending
      "2580",
      "6969", // the old explicit list
    ];
    for (const pin of wasDenylisted) {
      const { svc, hasher, pins, emit } = build();
      await expect(
        svc.setPin(WORKER, pin, ctx, Date.now()),
        `expected ${pin} accepted`,
      ).resolves.toBeUndefined();
      expect(hasher.hash, `${pin} must hash`).toHaveBeenCalledWith(pin);
      expect(pins.repo.upsertPin, `${pin} must be stored`).toHaveBeenCalled();
      expect(emittedNames(emit), `${pin} must emit`).toContain("worker.pin_set");
    }
  });

  it("still rejects a MALFORMED PIN — the format gate is not a strength rule", async () => {
    // The half of the gate #1462 deliberately KEPT. A 3-digit typo or a non-digit is not a
    // choice the worker made; it is a value that must never reach the credential store.
    for (const bad of ["135", "13570", "13a7", ""]) {
      const { svc, hasher, pins } = build();
      await expect(svc.setPin(WORKER, bad, ctx, Date.now()), `expected ${bad} rejected`).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(hasher.hash, `${bad} must not hash`).not.toHaveBeenCalled();
      expect(pins.repo.upsertPin).not.toHaveBeenCalled();
    }
  });

  it("a good PIN hashes, upserts, and emits a PII-free worker.pin_set ({worker_id} only)", async () => {
    const { svc, hasher, pins, emit } = build();
    await svc.setPin(WORKER, GOOD_PIN, ctx, Date.now());

    expect(hasher.hash).toHaveBeenCalledWith(GOOD_PIN);
    expect(pins.repo.upsertPin).toHaveBeenCalledWith(
      WORKER,
      `pin$${GOOD_PIN}`,
      CURRENT_PIN_PEPPER_VERSION,
    );

    const ev = eventNamed(emit, "worker.pin_set")!;
    expect(ev).toBeDefined();
    expect(ev.payload).toEqual({ worker_id: WORKER });
    expect(ev.actor).toEqual({ actor_type: "worker", actor_id: WORKER });
    // No PIN / hash anywhere in the event.
    const json = JSON.stringify(ev);
    expect(json).not.toContain(GOOD_PIN);
    expect(json).not.toContain(`pin$${GOOD_PIN}`);
  });

  it("identity is the passed (token) worker id — never a body id (the controller passes CurrentWorker)", async () => {
    const { svc, pins } = build();
    await svc.setPin("worker-from-token", GOOD_PIN, ctx, Date.now());
    expect(pins.repo.upsertPin).toHaveBeenCalledWith(
      "worker-from-token",
      expect.any(String),
      expect.any(Number),
    );
  });

  // ADR-0062 §3.8 (approval condition) — the DURABLE admin-reset gate. A session minted before
  // the reset must prove the phone again; the Redis sweep alone is not the proof.
  describe("admin PIN-reset watermark", () => {
    it("REFUSES a session minted BEFORE the latest admin reset, with a distinct 403 code", async () => {
      const { svc, hasher, pins, emit } = build();
      const sessionCreatedAt = Date.UTC(2026, 10, 5, 9, 0, 0);
      const resetAt = new Date(sessionCreatedAt + 60_000); // reset happened AFTER sign-in
      (pins.repo.latestAdminPinResetAt as ReturnType<typeof vi.fn>).mockResolvedValue(resetAt);

      const err = await svc
        .setPin(WORKER, GOOD_PIN, ctx, sessionCreatedAt)
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as ForbiddenException).getStatus()).toBe(403);
      expect((err as ForbiddenException).getResponse()).toMatchObject({
        code: "PIN_RESET_REQUIRES_PHONE_CODE",
      });
      // Nothing was written and no credential event was emitted.
      expect(hasher.hash).not.toHaveBeenCalled();
      expect(pins.repo.upsertPin).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it("ALLOWS a fresh phone-code session minted AFTER the reset", async () => {
      const { svc, pins } = build();
      const resetAt = new Date(Date.UTC(2026, 10, 5, 9, 0, 0));
      const sessionCreatedAt = resetAt.getTime() + 1; // signed in with the phone code afterwards
      (pins.repo.latestAdminPinResetAt as ReturnType<typeof vi.fn>).mockResolvedValue(resetAt);

      await expect(
        svc.setPin(WORKER, GOOD_PIN, ctx, sessionCreatedAt),
      ).resolves.toBeUndefined();
      expect(pins.repo.upsertPin).toHaveBeenCalled();
    });

    it("a worker never reset by an admin sets a PIN from any valid session", async () => {
      const { svc, pins } = build();
      await svc.setPin(WORKER, GOOD_PIN, ctx, 0);
      expect(pins.repo.latestAdminPinResetAt).toHaveBeenCalledWith(WORKER);
      expect(pins.repo.upsertPin).toHaveBeenCalled();
    });
  });
});

// ===========================================================================
// CASE 3 — verifyPin happy path (trusted device)
// ===========================================================================
describe("PinService.verifyPin — happy path (trusted device)", () => {
  it("a correct PIN on a trusted device clears throttle, mints a session, emits pin_verified", async () => {
    const { svc, redis, pins, sessions, emit } = build();
    // Seed a stale transient throttle to prove SUCCESS clears it.
    redis.store.set(
      `pin_throttle:${WORKER}:${DEVICE}`,
      JSON.stringify({ failed: 2, lockedUntil: null, cycle: 0 }),
    );

    const res = await svc.verifyPin(verifyInput(), ctx);

    // Login-shape session returned.
    expect(res.access_token).toBe("jwt.token.value");
    expect(res.token_type).toBe("Bearer");
    expect(res.expires_in_seconds).toBe(2592000);
    expect(res.worker_id).toBe(WORKER);
    expect(res.refresh_token).toBe("rt_new_value");
    expect(res.refresh_expires_in_seconds).toBe(7776000);
    expect(res.session.tier).toBe(0);
    expect(typeof res.session.expires_at).toBe("string");

    // Session minted on the device-bound identity.
    expect(sessions.create).toHaveBeenCalledWith(WORKER, DEVICE);

    // Throttle cleared in BOTH stores.
    expect(redis.store.has(`pin_throttle:${WORKER}:${DEVICE}`)).toBe(false);
    expect(pins.repo.clearThrottle).toHaveBeenCalledWith(WORKER);

    // PII-free pin_verified with ONLY worker_id + device_id.
    const ev = eventNamed(emit, "worker.pin_verified")!;
    expect(ev.payload).toEqual({ worker_id: WORKER, device_id: DEVICE });
    const json = JSON.stringify(ev);
    expect(json).not.toContain(GOOD_PIN);
    expect(json).not.toContain(`pin$${GOOD_PIN}`);
    expect(json).not.toContain(REFRESH);
  });

  it("A5: a correct PIN but REVOKED consent → neutral 401, NO session minted, no pin_verified", async () => {
    const { svc, sessions, emit } = build({ consent: { revokedAt: new Date() } });
    await expectNeutral401(svc.verifyPin(verifyInput(), ctx));
    // A revoked-consent worker cannot resume via PIN, even with the correct PIN.
    expect(sessions.create).not.toHaveBeenCalled();
    expect(emittedNames(emit)).not.toContain("worker.pin_verified");
    // Ops still gets the PII-free verify-failed fact (reason is a log-only static code).
    expect(emittedNames(emit)).toContain("worker.pin_verify_failed");
  });

  it("A5: a correct PIN with never-consented (no row) still succeeds — onboarding not broken", async () => {
    const { svc, sessions } = build({ consent: undefined });
    const res = await svc.verifyPin(verifyInput(), ctx);
    expect(res.worker_id).toBe(WORKER);
    expect(sessions.create).toHaveBeenCalledWith(WORKER, DEVICE);
    // TD62: never-consented → a definitive false so the app routes to /consent.
    expect(res.consent_accepted).toBe(false);
  });

  it("TD62: a correct PIN with an ACTIVE consent (revokedAt null) → consent_accepted true", async () => {
    const { svc } = build({ consent: { revokedAt: null } });
    const res = await svc.verifyPin(verifyInput(), ctx);
    expect(res.consent_accepted).toBe(true);
  });
});

// ===========================================================================
// CASE 4 — untrusted / unknown device
// ===========================================================================
describe("PinService.verifyPin — untrusted / unknown device (neutral, scrypt NOT consulted)", () => {
  it("an unresolvable refresh token → neutral 401, scrypt NOT consulted, no session, no event", async () => {
    const { svc, hasher, sessions, emit } = build({ resolved: null });
    await expectNeutral401(svc.verifyPin(verifyInput(), ctx));
    expect(hasher.verify).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
    // No identity resolved ⇒ nothing to emit.
    expect(emit).not.toHaveBeenCalled();
  });

  it("a refresh token without a deviceId (unbound legacy) → neutral 401, no scrypt, no session", async () => {
    const { svc, hasher, sessions } = build({
      resolved: { workerId: WORKER, deviceId: "" as unknown as string },
    });
    await expectNeutral401(svc.verifyPin(verifyInput(), ctx));
    expect(hasher.verify).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
  });

  it("a resolved token whose device is revoked/unknown (findActiveById null) → neutral 401, no scrypt, verify-failed fact", async () => {
    const { svc, hasher, sessions, emit } = build({ device: null });
    await expectNeutral401(svc.verifyPin(verifyInput(), ctx));
    expect(hasher.verify).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
    // A verify-failed fact is emitted (PII-free), but no pin_verified.
    expect(emittedNames(emit)).toContain("worker.pin_verify_failed");
    expect(emittedNames(emit)).not.toContain("worker.pin_verified");
    const ev = eventNamed(emit, "worker.pin_verify_failed")!;
    expect(ev.payload).toEqual({ worker_id: WORKER, device_id: DEVICE });
  });
});

// ===========================================================================
// CASE 4c — #1164 cold-start: an out-of-band DELETE FROM workers → the reserved 410
//
// The Enter-PIN screen is the ONE authed surface a cold-started app reaches with NO
// WorkerAuthGuard. Identity resolves from the REDIS refresh token (which survives a raw
// `DELETE FROM workers`), while worker_devices + worker_credentials FK-CASCADE away — so the
// probe MUST sit ahead of those cascade-emptied gates or the deletion masks as a neutral 401.
// ===========================================================================
/** Assert a thrown failure is the reserved 410 WORKER_ACCOUNT_DELETED (NOT the neutral 401). */
async function expect410(p: Promise<unknown>) {
  await expect(p).rejects.toBeInstanceOf(WorkerAccountDeletedException);
  await p.catch((e: WorkerAccountDeletedException) => {
    expect(e.getStatus()).toBe(410);
    expect(e.getResponse()).toMatchObject({ code: WORKER_ACCOUNT_DELETED_CODE });
  });
}

describe("PinService.verifyPin — cold-start out-of-band deletion (#1164)", () => {
  it("(a) valid refresh token but the worker row is GONE → 410 WORKER_ACCOUNT_DELETED", async () => {
    // The exact cold-start scenario: the Redis refresh token still resolves the workerId, but a
    // raw DELETE FROM workers removed the row. device:null models the CASCADE-deleted
    // worker_devices row — proving the 410 wins over the (b) untrusted-device neutral path.
    const { svc, workers, devices, hasher } = build({ workerExists: false, device: null });
    await expect410(svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx));
    expect(workers.findSelfView).toHaveBeenCalledWith(WORKER);
    // The probe fires BEFORE the device gate + before scrypt — the deletion is not masked.
    expect(devices.findActiveById).not.toHaveBeenCalled();
    expect(hasher.verify).not.toHaveBeenCalled();
  });

  it("(a') the 410 fires even with a live device + a valid credential — a wrong PIN never masks it", async () => {
    // worker row absent, but device + credential rows still present (a partial/racy delete):
    // existence is the decisive signal, so it must still be the 410 and never reach scrypt.
    const { svc, hasher } = build({ workerExists: false });
    await expect410(svc.verifyPin(verifyInput({ pin: WRONG_PIN }), ctx));
    expect(hasher.verify).not.toHaveBeenCalled();
  });

  it("(b) worker EXISTS + WRONG pin → the neutral 401 is UNCHANGED (existence probe returns true)", async () => {
    const { svc, workers, hasher } = build(); // workerExists defaults to true
    await expectNeutral401(svc.verifyPin(verifyInput({ pin: WRONG_PIN }), ctx));
    expect(workers.findSelfView).toHaveBeenCalledWith(WORKER);
    // The probe passed, so the flow reaches scrypt and fails there → the ordinary neutral 401.
    expect(hasher.verify).toHaveBeenCalled();
  });

  it("(c) an unresolvable / dead token → neutral 401 and the probe is NEVER reached (no worker)", async () => {
    const { svc, workers } = build({ resolved: null });
    await expectNeutral401(svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx));
    // No identity resolved ⇒ existence is never probed and the 410 is impossible here.
    expect(workers.findSelfView).not.toHaveBeenCalled();
  });

  it("(d) worker EXISTS + CORRECT pin → 200 login-shape session, UNCHANGED", async () => {
    const { svc, workers } = build();
    const res = await svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx);
    expect(res.worker_id).toBe(WORKER);
    expect(res.access_token).toBe("jwt.token.value");
    expect(workers.findSelfView).toHaveBeenCalledWith(WORKER);
  });

  it("(e) the existence probe THROWS (DB blip) → fail SAFE to the neutral path, NEVER a false 410", async () => {
    // A DB error leaves existence UNKNOWN → treated as present, so the flow continues to its
    // ordinary outcome (here: correct PIN → 200). It must not become a 410 storm.
    const { svc, workers } = build({ existsByIdThrows: true });
    const res = await svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx);
    expect(res.worker_id).toBe(WORKER);
    expect(workers.findSelfView).toHaveBeenCalledWith(WORKER);
  });

  it("(e') a DB blip on the probe + a WRONG pin → the neutral 401 (fail-safe, still no 410)", async () => {
    const { svc } = build({ existsByIdThrows: true });
    await expectNeutral401(svc.verifyPin(verifyInput({ pin: WRONG_PIN }), ctx));
  });
});

// #2562 — suspension beats a valid refresh token, a trusted device and the correct PIN, but
// answers the SAME neutral 401 as every other PIN failure (no new oracle; the app's existing
// failure budget sends the worker back to OTP login).
describe("PinService.verifyPin — suspended worker is refused", () => {
  it("suspended row → neutral 401 before the device/credential gates", async () => {
    const { svc, workers, devices, hasher, emit } = build({ workerSuspended: true });
    await expectNeutral401(svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx));
    expect(workers.findSelfView).toHaveBeenCalledWith(WORKER);
    // The status probe fires BEFORE the device gate + before scrypt.
    expect(devices.findActiveById).not.toHaveBeenCalled();
    expect(hasher.verify).not.toHaveBeenCalled();
    // The reason is a STATIC code for the log only; the payload stays the two-uuid shape.
    expect(emittedNames(emit)).toContain("worker.pin_verify_failed");
  });

  it("status probe THROWS (DB blip) → fail SAFE to the normal path, never a false lockout", async () => {
    const { svc, workers } = build();
    (workers.findSelfView as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("pg down"));
    const res = await svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx);
    expect(res.worker_id).toBe(WORKER);
  });
});

// ===========================================================================
// CASE 4d — #2113: a NORMAL erasure → the reserved 410 via the erased-credential tombstone (a0)
//
// A normal erasure revokes every session first, so the deleted worker's token no longer
// resolves and (a2) above can never fire. (a0) consults `refresh_erased:<sha256(token)>` — written
// only after the hard delete — on the UNRESOLVED branch only. A hit is the 410 without the PIN
// being evaluated and without touching Postgres, the throttle or the event spine; a miss or a
// read error is the unchanged neutral 401.
// ===========================================================================
describe("PinService.verifyPin — erased-credential tombstone (a0, #2113)", () => {
  it("(f) unresolved + tombstone → 410 WORKER_ACCOUNT_DELETED; no PIN evaluated, no Postgres, no throttle, no event", async () => {
    const { svc, sessions, workers, devices, pins, hasher, redis, emit, consents } = build({
      resolved: null,
      erased: true,
    });
    await expect410(svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx));

    expect(sessions.isErasedRefreshToken).toHaveBeenCalledTimes(1);
    expect(sessions.isErasedRefreshToken).toHaveBeenCalledWith(REFRESH);
    // Nothing past the branch ran.
    expect(workers.findSelfView).not.toHaveBeenCalled();
    expect(devices.findActiveById).not.toHaveBeenCalled();
    expect(pins.repo.findByWorkerId).not.toHaveBeenCalled();
    expect(consents.findLatestByWorker).not.toHaveBeenCalled();
    expect(hasher.verify).not.toHaveBeenCalled();
    expect(hasher.hash).not.toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
    // The throttle store was never read or written, and no durable throttle write happened.
    expect(redis.calls).toEqual([]);
    for (const fn of Object.values(pins.repo)) expect(fn).not.toHaveBeenCalled();
  });

  it("(f') the 410 does not depend on the PIN — a WRONG pin gets the identical 410", async () => {
    const { svc, hasher } = build({ resolved: null, erased: true });
    await expect410(svc.verifyPin(verifyInput({ pin: WRONG_PIN }), ctx));
    expect(hasher.verify).not.toHaveBeenCalled();
  });

  it("(g) unresolved + NO tombstone → the neutral 401, unchanged", async () => {
    const { svc, sessions, workers } = build({ resolved: null, erased: false });
    await expectNeutral401(svc.verifyPin(verifyInput(), ctx));
    expect(sessions.isErasedRefreshToken).toHaveBeenCalledWith(REFRESH);
    expect(workers.findSelfView).not.toHaveBeenCalled();
  });

  it("(h) unresolved + the tombstone read REJECTS → the neutral 401, never a 410 (fail closed)", async () => {
    const { svc, sessions } = build({ resolved: null, erasedRejects: true });
    await expectNeutral401(svc.verifyPin(verifyInput(), ctx));
    expect(sessions.isErasedRefreshToken).toHaveBeenCalledTimes(1);
  });

  it("(i) a token that RESOLVES never consults the tombstone — the normal path wins, even if one exists", async () => {
    // erased:true models an inconsistent store (a live record AND a tombstone): the live record
    // must win, so a tombstone can never deny a live credential.
    const ok = build({ erased: true });
    const res = await ok.svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx);
    expect(res.worker_id).toBe(WORKER);
    expect(ok.sessions.isErasedRefreshToken).not.toHaveBeenCalled();

    const wrong = build({ erased: true });
    await expectNeutral401(wrong.svc.verifyPin(verifyInput({ pin: WRONG_PIN }), ctx));
    expect(wrong.sessions.isErasedRefreshToken).not.toHaveBeenCalled();
  });

  it("(j) a token that resolves WITHOUT a deviceId → the neutral 401 and the tombstone is never consulted", async () => {
    const { svc, sessions } = build({
      resolved: { workerId: WORKER, deviceId: "" as unknown as string },
      erased: true,
    });
    await expectNeutral401(svc.verifyPin(verifyInput(), ctx));
    expect(sessions.isErasedRefreshToken).not.toHaveBeenCalled();
  });

  it("(k) a body device_id changes nothing — the tombstone is keyed on the refresh token alone", async () => {
    const hit = build({ resolved: null, erased: true });
    await expect410(hit.svc.verifyPin(verifyInput({ deviceId: "attacker-chosen-device" }), ctx));
    expect(hit.sessions.isErasedRefreshToken).toHaveBeenCalledWith(REFRESH);
    expect(hit.sessions.isErasedRefreshToken.mock.calls[0]).toHaveLength(1);

    const miss = build({ resolved: null, erased: false });
    await expectNeutral401(miss.svc.verifyPin(verifyInput({ deviceId: DEVICE }), ctx));
  });
});

// ===========================================================================
// CASE 5 — throttle / lockout ladder
// ===========================================================================
describe("PinService.verifyPin — throttle / lockout ladder", () => {
  it("PIN_MAX_ATTEMPTS wrong PINs arm an exponential lockout (locked_until set, base*2^0 on cycle 0)", async () => {
    const { svc, redis, emit } = build();
    const before = Date.now();
    for (let i = 0; i < BASE_CONFIG.PIN_MAX_ATTEMPTS; i += 1) {
      await expectNeutral401(svc.verifyPin(verifyInput({ pin: WRONG_PIN }), ctx));
    }
    const rec = JSON.parse(redis.store.get(`pin_throttle:${WORKER}:${DEVICE}`)!);
    // failed reset to 0, cycle advanced to 1, locked_until ~ now + 60s.
    expect(rec.failed).toBe(0);
    expect(rec.cycle).toBe(1);
    expect(rec.lockedUntil).toBeGreaterThan(before);
    expect(rec.lockedUntil - before).toBeGreaterThanOrEqual(60 * 1000 - 50);
    expect(rec.lockedUntil - before).toBeLessThan(70 * 1000);

    // pin_locked emitted on the cycle step (force_otp:false on a non-final cycle).
    const locked = eventNamed(emit, "worker.pin_locked")!;
    expect(locked.payload).toMatchObject({
      worker_id: WORKER,
      device_id: DEVICE,
      lockout_cycle: 1,
      force_otp: false,
    });
  });

  it("a verify WHILE the transient lockout window is open → neutral 401 WITHOUT consuming a scrypt", async () => {
    const { svc, redis, hasher, emit } = build();
    // Arm a lockout window 60s into the future.
    redis.store.set(
      `pin_throttle:${WORKER}:${DEVICE}`,
      JSON.stringify({ failed: 0, lockedUntil: Date.now() + 60_000, cycle: 1 }),
    );
    await expectNeutral401(svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx));
    expect(hasher.verify).not.toHaveBeenCalled();
    const ev = eventNamed(emit, "worker.pin_verify_failed")!;
    expect(ev.payload).toEqual({ worker_id: WORKER, device_id: DEVICE });
  });

  it("the backoff doubles per cycle (base * 2^cycle) on each ladder step", async () => {
    const { svc, redis } = build();
    // Pre-seed the throttle on cycle 2 with PIN_MAX_ATTEMPTS-1 fails so ONE more wrong PIN steps it.
    redis.store.set(
      `pin_throttle:${WORKER}:${DEVICE}`,
      JSON.stringify({ failed: BASE_CONFIG.PIN_MAX_ATTEMPTS - 1, lockedUntil: null, cycle: 2 }),
    );
    const before = Date.now();
    await expectNeutral401(svc.verifyPin(verifyInput({ pin: WRONG_PIN }), ctx));
    const rec = JSON.parse(redis.store.get(`pin_throttle:${WORKER}:${DEVICE}`)!);
    expect(rec.cycle).toBe(3);
    // base * 2^2 = 60 * 4 = 240s.
    expect(rec.lockedUntil - before).toBeGreaterThanOrEqual(240 * 1000 - 50);
    expect(rec.lockedUntil - before).toBeLessThan(250 * 1000);
  });

  it("the FINAL cycle (nextCycle >= PIN_MAX_LOCKOUT_CYCLES) force-OTPs: increments otp_cycle, durably mirrors, emits pin_locked force_otp:true", async () => {
    const { svc, redis, pins, emit } = build();
    // Seed at cycle PIN_MAX_LOCKOUT_CYCLES-1 with one fail short of the lockout.
    redis.store.set(
      `pin_throttle:${WORKER}:${DEVICE}`,
      JSON.stringify({
        failed: BASE_CONFIG.PIN_MAX_ATTEMPTS - 1,
        lockedUntil: null,
        cycle: BASE_CONFIG.PIN_MAX_LOCKOUT_CYCLES - 1,
      }),
    );
    await expectNeutral401(svc.verifyPin(verifyInput({ pin: WRONG_PIN }), ctx));

    // Durable escalation: otp_cycle_count incremented + lockout_cycles mirrored.
    expect(pins.repo.incrementOtpCycle).toHaveBeenCalledWith(WORKER);
    expect(pins.repo.recordFailureEscalation).toHaveBeenCalledWith(WORKER, {
      lockoutCycles: BASE_CONFIG.PIN_MAX_LOCKOUT_CYCLES,
      otpCycleCount: 1,
    });
    expect(pins.state.row!.otpCycleCount).toBeGreaterThanOrEqual(1);

    const locked = eventNamed(emit, "worker.pin_locked")!;
    expect(locked.payload).toMatchObject({
      worker_id: WORKER,
      device_id: DEVICE,
      lockout_cycle: BASE_CONFIG.PIN_MAX_LOCKOUT_CYCLES,
      force_otp: true,
    });
  });

  // #168-#4 — the DURABLE-ladder regression test the fast-follow was missing. Drives ONE fresh
  // credential through the durable mirror across every NON-FINAL lockout cycle (the earlier
  // "backoff doubles per cycle" test pre-seeds the TRANSIENT Redis cycle for a single step and
  // never asserts the durable otp_cycle_count, so it does NOT cover this). Guards the #168-#2
  // fix: force-OTP must fire at the configured K, never prematurely at cycle 2.
  it("durable ladder: otp_cycle_count stays 0 across EVERY non-final cycle and only force-OTPs at the configured K", async () => {
    const { svc, redis, hasher, pins, emit } = build();
    const K = BASE_CONFIG.PIN_MAX_LOCKOUT_CYCLES; // 5
    const KEY = `pin_throttle:${WORKER}:${DEVICE}`;

    for (let cycle = 0; cycle < K; cycle += 1) {
      const nextCycle = cycle + 1;
      const isFinal = nextCycle >= K;

      // Seed the transient at THIS cycle one attempt short of a lockout, no open window, so a
      // single wrong PIN steps the ladder. The durable mirror (state.row) persists across the
      // loop exactly like the real DB row — that is what this test exercises.
      redis.store.set(
        KEY,
        JSON.stringify({ failed: BASE_CONFIG.PIN_MAX_ATTEMPTS - 1, lockedUntil: null, cycle }),
      );
      hasher.verify.mockClear();
      emit.mockClear();
      pins.repo.incrementOtpCycle.mockClear();

      // (b) Going IN we were NOT pre-scrypt force-OTP'd — the wrong PIN reaches scrypt and steps
      // the lockout. If the bug were live, cycle-2 onward would short-circuit here (no scrypt).
      await expectNeutral401(svc.verifyPin(verifyInput({ pin: WRONG_PIN }), ctx));
      expect(hasher.verify, `cycle ${cycle}: scrypt must be reached`).toHaveBeenCalled();

      // The pin_locked event carries force_otp ONLY on the final cycle (neutral 401 to the
      // client regardless — force_otp lives in the ops EVENT, never the HTTP response).
      const locked = eventNamed(emit, "worker.pin_locked")!;
      expect(locked.payload).toMatchObject({ lockout_cycle: nextCycle, force_otp: isFinal });

      if (isFinal) {
        // (c) ONLY nextCycle >= K bumps otp_cycle_count + emits force_otp:true.
        expect(pins.repo.incrementOtpCycle).toHaveBeenCalledWith(WORKER);
        expect(pins.state.row!.otpCycleCount).toBe(1);
        expect(pins.state.row!.lockoutCycles).toBe(K);
      } else {
        // (a) The durable otp_cycle_count stays 0 on every non-final step (the #168-#2 fix); the
        // force-OTP counter is NOT touched until the final cycle.
        expect(pins.repo.incrementOtpCycle).not.toHaveBeenCalled();
        expect(pins.state.row!.otpCycleCount, `cycle ${cycle}: otp_cycle_count must stay 0`).toBe(
          0,
        );
        expect(pins.state.row!.lockoutCycles).toBe(nextCycle);

        // (b) A SUBSEQUENT verify is NOT pre-scrypt force-OTP'd: expire the transient window and
        // confirm scrypt is reached (the durable guard did NOT short-circuit at this cycle).
        redis.store.set(KEY, JSON.stringify({ failed: 0, lockedUntil: null, cycle: nextCycle }));
        hasher.verify.mockClear();
        await expectNeutral401(svc.verifyPin(verifyInput({ pin: WRONG_PIN }), ctx));
        expect(
          hasher.verify,
          `cycle ${cycle}: subsequent verify must reach scrypt, not force_otp`,
        ).toHaveBeenCalled();
      }
    }
  });

  // A worker holds ONE worker_credentials row but can drive verifyPin from MULTIPLE trusted
  // devices, each with its own transient (Redis) cycle. The durable guard-read → escalation-
  // write is NOT atomic and straddles the slow scrypt KDF, so a second device can pass the
  // guard at otp_cycle_count=0, enter scrypt, and land its non-final escalation AFTER a first
  // device latched force-OTP at the final cycle. Guards F1: the durable mirror is written
  // MONOTONICALLY (GREATEST), so the lagging non-final write can NEVER reset the latch. A blind
  // absolute write (the earlier form) would clobber otp_cycle_count 1→0 and defeat the OTP cap.
  it("multi-device race: a lagging non-final escalation cannot clobber a concurrently-latched force-OTP (F1)", async () => {
    const K = BASE_CONFIG.PIN_MAX_LOCKOUT_CYCLES as number; // 5
    // Both devices read the shared row pre-latch (otp_cycle_count=0) and enter scrypt.
    const pins = makePins(makeCred({ lockoutCycles: K - 1, otpCycleCount: 0 }));

    // Device D1 finishes first, steps to the FINAL cycle, and durably latches force-OTP.
    await pins.repo.incrementOtpCycle();
    await pins.repo.recordFailureEscalation(WORKER, { lockoutCycles: K, otpCycleCount: 1 });
    expect(pins.state.row!.otpCycleCount).toBe(1);
    expect(pins.state.row!.lockoutCycles).toBe(K);

    // Device D2 was mid-scrypt with a STALE non-final throttle; its escalation lands AFTER D1's
    // latch, carrying the pre-fix clobber values (lockout_cycles=2, otp_cycle_count=0).
    await pins.repo.recordFailureEscalation(WORKER, { lockoutCycles: 2, otpCycleCount: 0 });

    // The latch survives: GREATEST(1,0)=1, GREATEST(K,2)=K → force-OTP still armed, cap holds.
    expect(
      pins.state.row!.otpCycleCount,
      "force-OTP latch must survive a lagging non-final write",
    ).toBe(1);
    expect(
      pins.state.row!.lockoutCycles,
      "lockout_cycles must not drop below the concurrent max",
    ).toBe(K);
  });

  it("once force-OTP'd (otp_cycle_count>=1), a verify is neutral-failed BEFORE any scrypt (durable gate)", async () => {
    const { svc, hasher, emit } = build({ cred: makeCred({ otpCycleCount: 1 }) });
    await expectNeutral401(svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx));
    expect(hasher.verify).not.toHaveBeenCalled();
    const ev = eventNamed(emit, "worker.pin_verify_failed")!;
    expect(ev.payload).toEqual({ worker_id: WORKER, device_id: DEVICE });
  });

  it("a correct PIN clears the Redis + DB throttle but LEAVES otp_cycle_count untouched", async () => {
    // A row with throttle armed but NOT yet force-OTP'd (otp_cycle_count 0), so verify proceeds.
    const { svc, redis, pins } = build({
      cred: makeCred({ failedAttempts: 3, lockoutCycles: 2, otpCycleCount: 0 }),
    });
    redis.store.set(
      `pin_throttle:${WORKER}:${DEVICE}`,
      JSON.stringify({ failed: 3, lockedUntil: null, cycle: 2 }),
    );
    await svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx);
    // Transient gone; clearThrottle called; otp_cycle_count NOT touched by clearThrottle.
    expect(redis.store.has(`pin_throttle:${WORKER}:${DEVICE}`)).toBe(false);
    expect(pins.repo.clearThrottle).toHaveBeenCalledWith(WORKER);
    expect(pins.state.row!.otpCycleCount).toBe(0);
    expect(pins.state.row!.failedAttempts).toBe(0);
    expect(pins.state.row!.lockoutCycles).toBe(0);
  });
});

// ===========================================================================
// CASE 6 — force-OTP durability across a Redis flush
// ===========================================================================
describe("PinService.verifyPin — force-OTP survives a Redis flush", () => {
  it("with otp_cycle_count>=1 in the DB and an EMPTY Redis (flushed), a correct PIN still neutral-fails", async () => {
    const { svc, redis, hasher } = build({ cred: makeCred({ otpCycleCount: 1 }) });
    // Simulate a Redis flush: no transient throttle exists at all.
    redis.store.clear();
    await expectNeutral401(svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx));
    // The durable DB gate short-circuits BEFORE Redis/scrypt.
    expect(hasher.verify).not.toHaveBeenCalled();
  });

  it("the durable lockout_cycles mirror ALSO gates (>= PIN_MAX_LOCKOUT_CYCLES) even with otp_cycle_count 0", async () => {
    const { svc, redis, hasher } = build({
      cred: makeCred({ otpCycleCount: 0, lockoutCycles: BASE_CONFIG.PIN_MAX_LOCKOUT_CYCLES }),
    });
    redis.store.clear();
    await expectNeutral401(svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx));
    expect(hasher.verify).not.toHaveBeenCalled();
  });

  // CASE 6b — sub-K ladder REHYDRATION across a Redis flush (security Finding 1): a flush
  // mid-ladder must NOT reset the exponential ladder to cycle 0 with a zero-wait fresh budget.
  it("mid-ladder (cycles < K) + flushed Redis rehydrates from the durable mirror — re-locks, cycle preserved, no scrypt, no fresh budget", async () => {
    const { svc, redis, hasher, emit } = build({
      cred: makeCred({ lockoutCycles: 2, otpCycleCount: 0 }), // mid-ladder, NOT yet force-OTP
    });
    redis.store.clear(); // simulate a Redis flush/eviction of the transient throttle

    await expectNeutral401(svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx));

    // Re-imposed lockout WITHOUT consuming a scrypt and WITHOUT a fresh attempt budget.
    expect(hasher.verify).not.toHaveBeenCalled();
    // Transient rehydrated from the durable cycle (preserved at 2, NOT reset to 0) + re-locked.
    const key = [...redis.store.keys()].find((k) => k.startsWith("pin_throttle:"));
    expect(key).toBeDefined();
    const rec = JSON.parse(redis.store.get(key!)!) as { cycle: number; lockedUntil: number };
    expect(rec.cycle).toBe(2);
    expect(rec.lockedUntil).toBeGreaterThan(Date.now());
    // Still a PII-free locked fact for ops.
    expect(emittedNames(emit)).toContain("worker.pin_verify_failed");
  });

  // CASE 6c — CYCLE-0 flush must NOT reset the attempt budget (security Finding 1). Before any
  // lockout is armed, lockout_cycles is still 0, so the cycle-mirror rehydration above does not
  // fire — the durable failed_attempts mirror is what stops a flush from handing back a fresh
  // zero-attempt budget.
  it("cycle-0 flush rehydrates failed_attempts from the durable mirror — the next wrong PIN arms the lockout, not a fresh budget", async () => {
    // Worker sits one attempt below PIN_MAX_ATTEMPTS at cycle 0 (no lockout yet), but Redis is
    // EMPTY (flushed/evicted). durable failed_attempts = MAX-1 must rehydrate so the next wrong
    // PIN is the MAX-th failure and arms the lockout.
    const { svc, redis, emit, pins } = build({
      cred: makeCred({
        failedAttempts: BASE_CONFIG.PIN_MAX_ATTEMPTS - 1,
        lockoutCycles: 0,
        otpCycleCount: 0,
      }),
    });
    expect(redis.store.size).toBe(0); // flushed: no transient pin_throttle key survives

    await expectNeutral401(svc.verifyPin(verifyInput({ pin: WRONG_PIN }), ctx));

    // The (MAX-1 durable + 1 now) = MAX-th failure armed the lockout — proof the flush did NOT
    // reset the budget to 0 (which would have given a non-lockout single failure instead).
    expect(emittedNames(emit)).toContain("worker.pin_locked");
    expect(pins.state.row?.lockoutCycles).toBe(1);
    const key = [...redis.store.keys()].find((k) => k.startsWith("pin_throttle:"));
    const rec = JSON.parse(redis.store.get(key!)!) as { cycle: number; lockedUntil: number };
    expect(rec.cycle).toBe(1);
    expect(rec.lockedUntil).toBeGreaterThan(Date.now());
  });
});

// ===========================================================================
// CASE 4b — no PIN set
// ===========================================================================
describe("PinService.verifyPin — no PIN set", () => {
  it("a worker with no credential row → neutral 401, equivalent-cost scrypt run, verify-failed fact", async () => {
    const { svc, hasher, sessions, emit } = build({ cred: null });
    await expectNeutral401(svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx));
    // The no-PIN path runs a throwaway scrypt to keep timing uniform — verify IS called here.
    expect(hasher.verify).toHaveBeenCalled();
    expect(sessions.create).not.toHaveBeenCalled();
    expect(emittedNames(emit)).toContain("worker.pin_verify_failed");
    expect(emittedNames(emit)).not.toContain("worker.pin_verified");
  });
});

// ===========================================================================
// CASE 7 — NO-ORACLE: every negative path is the IDENTICAL thrown failure
// ===========================================================================
describe("PinService.verifyPin — NO-ORACLE (identical neutral failure on every negative path)", () => {
  /** Run a verify and capture the thrown UnauthorizedException's status + message + body. */
  async function captureFailure(opts: BuildOpts, pin = GOOD_PIN) {
    const { svc } = build(opts);
    try {
      await svc.verifyPin(verifyInput({ pin }), ctx);
      throw new Error("expected a neutral failure but verify resolved");
    } catch (e) {
      const ex = e as UnauthorizedException;
      return { status: ex.getStatus(), response: ex.getResponse(), message: ex.message };
    }
  }

  it("every non-lockout negative path throws the SAME status + body (no distinguishing field)", async () => {
    const wrongPin = await captureFailure({}, WRONG_PIN);
    const untrusted = await captureFailure({ device: null });
    const noPin = await captureFailure({ cred: null });
    const forceOtp = await captureFailure({ cred: makeCred({ otpCycleCount: 1 }) });
    const unresolved = await captureFailure({ resolved: null });
    // #2113 - an unresolved token whose tombstone READ fails must be byte-identical to a wrong
    // PIN too: a Redis blip on the (a0) read can never become an oracle (or a 410).
    const unresolvedTombstoneReadError = await captureFailure({
      resolved: null,
      erasedRejects: true,
    });

    const all = [wrongPin, untrusted, noPin, forceOtp, unresolved, unresolvedTombstoneReadError];
    for (const f of all) {
      expect(f.status).toBe(401);
      expect(f.message).toBe("Could not verify PIN");
      expect(f).toEqual(all[0]); // byte-for-byte identical thrown shape
    }
  });

  it("#3180 (W-41): a locked verify carries the lockout time, identical for a right and a wrong PIN", async () => {
    const responseFor = async (pin: string) => {
      const b = build();
      b.redis.store.set(
        `pin_throttle:${WORKER}:${DEVICE}`,
        JSON.stringify({ failed: 0, lockedUntil: Date.now() + 90_000, cycle: 1 }),
      );
      const ex = (await b.svc.verifyPin(verifyInput({ pin }), ctx).then(
        () => {
          throw new Error("expected neutral failure");
        },
        (e: unknown) => e,
      )) as UnauthorizedException;
      return { status: ex.getStatus(), response: ex.getResponse() as Record<string, unknown> };
    };
    const good = await responseFor(GOOD_PIN);
    const wrong = await responseFor(WRONG_PIN);
    expect(good.status).toBe(401);
    expect(good).toEqual(wrong);
    expect(good.response.message).toBe("Could not verify PIN");
    expect(good.response.lockout_seconds).toBeGreaterThanOrEqual(89);
    expect(good.response.lockout_seconds).toBeLessThanOrEqual(90);
    expect(good.response.lockout_minutes).toBe(2);
  });

  it("#3180 (W-41): the wrong PIN that arms the lockout also returns the waiting time", async () => {
    const b = build();
    const key = `pin_throttle:${WORKER}:${DEVICE}`;
    b.redis.store.set(key, JSON.stringify({ failed: BASE_CONFIG.PIN_MAX_ATTEMPTS - 1, lockedUntil: null, cycle: 0 }));
    const ex = (await b.svc.verifyPin(verifyInput({ pin: WRONG_PIN }), ctx).then(
      () => {
        throw new Error("expected neutral failure");
      },
      (e: unknown) => e,
    )) as UnauthorizedException;
    const body = ex.getResponse() as Record<string, unknown>;
    expect(ex.getStatus()).toBe(401);
    expect(body.lockout_seconds).toBeGreaterThanOrEqual(59);
    expect(body.lockout_seconds).toBeLessThanOrEqual(60);
    expect(body.lockout_minutes).toBe(1);
  });
});

// ===========================================================================
// CASE 8 — Forgot-PIN reset
// ===========================================================================
describe("PinService.resetRequest", () => {
  it("reuses the existing OTP send path (AuthService.requestOtp) — NO new SMS path / oracle", async () => {
    const { svc, auth } = build();
    await svc.resetRequest(PHONE, ctx);
    expect(auth.requestOtp).toHaveBeenCalledWith(PHONE, ctx);
  });
});

describe("PinService.resetConfirm", () => {
  it("#3215: a PENDING worker is activated first, before any PIN is written, and minted active", async () => {
    const { svc, auth, pins } = build({ workerPending: true, cred: null });

    await svc.resetConfirm(PHONE, "123456", "4826", ctx);

    expect(auth.activatePending).toHaveBeenCalledWith(WORKER, "hmac:13", ctx);
    const upsert = pins.repo.upsertPin as unknown as { mock: { invocationCallOrder: number[] } };
    expect(auth.activatePending.mock.invocationCallOrder[0]!).toBeLessThan(
      upsert.mock.invocationCallOrder[0]!,
    );
    expect(auth.mintSessionForWorker.mock.calls[0]![0]).toMatchObject({
      id: WORKER,
      status: "active",
    });
  });

  it("#3215: an active worker is never activated again", async () => {
    const { svc, auth } = build();
    await svc.resetConfirm(PHONE, "123456", "4826", ctx);
    expect(auth.activatePending).not.toHaveBeenCalled();
  });

  it("#3215: when the activation misses, the phone is read again; still pending is refused, no PIN written", async () => {
    const raced = build({ workerPending: true, activateMisses: true });
    raced.workers.findByPhoneHash.mockResolvedValueOnce({
      id: WORKER,
      status: "pending",
      deletionScheduledAt: null,
    });
    raced.workers.findByPhoneHash.mockResolvedValueOnce({
      id: WORKER,
      status: "active",
      deletionScheduledAt: null,
    });
    await raced.svc.resetConfirm(PHONE, "123456", "4826", ctx);
    expect(raced.workers.findByPhoneHash).toHaveBeenCalledTimes(2);
    expect(raced.auth.mintSessionForWorker).toHaveBeenCalledTimes(1);

    const churn = build({ workerPending: true, activateMisses: true });
    await expect(churn.svc.resetConfirm(PHONE, "123456", "4826", ctx)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(churn.pins.repo.upsertPin).not.toHaveBeenCalled();
    expect(churn.auth.mintSessionForWorker).not.toHaveBeenCalled();
  });

  it("#3215: a re-read that finds the row gone is the neutral 400; suspended is refused; no PIN either way", async () => {
    const gone = build({ workerPending: true, activateMisses: true });
    gone.workers.findByPhoneHash.mockResolvedValueOnce({
      id: WORKER,
      status: "pending",
      deletionScheduledAt: null,
    });
    gone.workers.findByPhoneHash.mockResolvedValueOnce(undefined);
    await expect(gone.svc.resetConfirm(PHONE, "123456", "4826", ctx)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(gone.pins.repo.upsertPin).not.toHaveBeenCalled();
    expect(gone.auth.mintSessionForWorker).not.toHaveBeenCalled();

    const suspended = build({ workerPending: true, activateMisses: true });
    suspended.workers.findByPhoneHash.mockResolvedValueOnce({
      id: WORKER,
      status: "pending",
      deletionScheduledAt: null,
    });
    suspended.workers.findByPhoneHash.mockResolvedValueOnce({
      id: WORKER,
      status: "suspended",
      deletionScheduledAt: null,
    });
    await expect(
      suspended.svc.resetConfirm(PHONE, "123456", "4826", ctx),
    ).rejects.toBeInstanceOf(WorkerAccountSuspendedException);
    expect(suspended.pins.repo.upsertPin).not.toHaveBeenCalled();
  });

  it("#3215: a re-read that finds ANOTHER row on this phone writes the PIN and mints for that row", async () => {
    const OTHER = "99999999-9999-4999-8999-999999999999";
    const moved = build({ workerPending: true, activateMisses: true });
    moved.workers.findByPhoneHash.mockResolvedValueOnce({
      id: WORKER,
      status: "pending",
      deletionScheduledAt: null,
    });
    moved.workers.findByPhoneHash.mockResolvedValueOnce({
      id: OTHER,
      status: "active",
      deletionScheduledAt: null,
    });
    await moved.svc.resetConfirm(PHONE, "123456", "4826", ctx);
    expect((moved.pins.repo.upsertPin as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0]).toBe(
      OTHER,
    );
    expect(moved.auth.mintSessionForWorker.mock.calls[0]![0]).toMatchObject({ id: OTHER });
  });

  it("a valid OTP → format-gate+hash the new PIN, upsert (clears throttle+otp_cycle), emit worker.pin_reset", async () => {
    const { svc, otp, workers, pins, hasher, emit } = build({
      cred: makeCred({ otpCycleCount: 2, failedAttempts: 4 }),
    });
    const NEW_PIN = "4826";

    await svc.resetConfirm(PHONE, "123456", NEW_PIN, ctx);

    expect(otp.verify).toHaveBeenCalledWith(PHONE, "123456");
    expect(workers.findByPhoneHash).toHaveBeenCalledWith("hmac:13"); // phone HASH, not raw
    expect(hasher.hash).toHaveBeenCalledWith(NEW_PIN);
    expect(pins.repo.upsertPin).toHaveBeenCalledWith(
      WORKER,
      `pin$${NEW_PIN}`,
      CURRENT_PIN_PEPPER_VERSION,
    );
    // The upsert double clears the whole throttle incl. otp_cycle_count.
    expect(pins.state.row!.otpCycleCount).toBe(0);
    expect(pins.state.row!.failedAttempts).toBe(0);

    const ev = eventNamed(emit, "worker.pin_reset")!;
    expect(ev.payload).toEqual({ worker_id: WORKER });
    const json = JSON.stringify(ev);
    expect(json).not.toContain(NEW_PIN);
    expect(json).not.toContain("123456"); // the OTP
    expect(json).not.toContain(PHONE);
  });

  it("a BAD OTP → rejected BEFORE any credential write (PIN unchanged, no pin_reset)", async () => {
    const original = makeCred({ otpCycleCount: 2 });
    const { svc, otp, workers, pins, emit } = build({ cred: original, otpVerifyThrows: true });

    await expect(svc.resetConfirm(PHONE, "000000", "4826", ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(otp.verify).toHaveBeenCalledWith(PHONE, "000000");
    // No worker lookup, no upsert, no event — the OTP gate fails first.
    expect(workers.findByPhoneHash).not.toHaveBeenCalled();
    expect(pins.repo.upsertPin).not.toHaveBeenCalled();
    expect(emittedNames(emit)).not.toContain("worker.pin_reset");
    // The credential row is untouched.
    expect(pins.state.row!.otpCycleCount).toBe(2);
  });

  it("a SUSPENDED worker is refused after the OTP but BEFORE the credential write (#2562)", async () => {
    const { svc, otp, pins, emit } = build({ workerSuspended: true });

    const err = await svc.resetConfirm(PHONE, "123456", "4826", ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WorkerAccountSuspendedException);
    // The code is verified (phone ownership WAS proved), but no PIN is written and no
    // worker.pin_reset is emitted: the account is closed.
    expect(otp.verify).toHaveBeenCalledWith(PHONE, "123456");
    expect(pins.repo.upsertPin).not.toHaveBeenCalled();
    expect(emittedNames(emit)).not.toContain("worker.pin_reset");
  });

  it("a MALFORMED new PIN is rejected (400) BEFORE hashing — and before the OTP too", async () => {
    // The name used to say "denylisted". #1462 removed the strength half of this gate, so the
    // ordering property is now asserted with the only input it still refuses: a wrong-length PIN.
    // #994's inversion is the part under test — the gate runs AHEAD of otp.verify, so a rejected
    // PIN no longer spends the worker's single-use code. Without the otp.verify assertion this
    // test passes under either ordering.
    const { svc, hasher, pins, otp } = build();
    await expect(svc.resetConfirm(PHONE, "123456", "13", ctx)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(otp.verify).not.toHaveBeenCalled();
    expect(hasher.hash).not.toHaveBeenCalled();
    expect(pins.repo.upsertPin).not.toHaveBeenCalled();
  });

  it("a GUESSABLE new PIN now resets successfully, OTP and all (#1462)", async () => {
    // The end of the loop this issue is about: the client stopped blocking 1234, so the server
    // refusing it turned a hard block into a 400 dialog — strictly worse. It must complete.
    const { svc, otp, pins, emit } = build();
    const res = await svc.resetConfirm(PHONE, "123456", "1234", ctx);
    expect(otp.verify).toHaveBeenCalledWith(PHONE, "123456");
    expect(pins.repo.upsertPin).toHaveBeenCalled();
    expect(emittedNames(emit)).toContain("worker.pin_reset");
    expect(res.pin_set).toBe(true);
  });

  // -------------------------------------------------------------------------
  // #994 — the reset now RETURNS a session, and the PIN gate runs before the OTP burn.
  // -------------------------------------------------------------------------

  it("a malformed PIN is rejected BEFORE the single-use OTP is spent", async () => {
    // THE POINT: burning the OTP and only then rejecting the PIN forced the worker back
    // through the rate-limited OTP request/send loop to try a different PIN — the
    // "recurring again and again" in #994. The PIN gate is caller-input policy and can
    // answer first; it leaks nothing about the phone or the code (same 400 either way).
    // "1234" and "0000" used to belong in this list and no longer do (#1462) — they are
    // accepted, and the test above proves the reset completes for them.
    for (const bad of ["13", "135700", "12a4"]) {
      const { svc, otp, workers, pins, auth } = build();
      await expect(svc.resetConfirm(PHONE, "123456", bad, ctx)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(otp.verify, `${bad} must not spend the OTP`).not.toHaveBeenCalled();
      expect(workers.findByPhoneHash).not.toHaveBeenCalled();
      expect(pins.repo.upsertPin).not.toHaveBeenCalled();
      expect(auth.mintSessionForWorker).not.toHaveBeenCalled();
    }
  });

  it("returns a FRESH login-shape session so the reset self-heals a dead refresh token", async () => {
    // The whole reason a worker reaches forgot-PIN is that unlock is failing, and the
    // dominant cause is a DEAD refresh token surfaced as /auth/pin/verify's neutral 401
    // ("PIN sahi nahi"). Returning void left the client on that same dead token, so the
    // reset could not recover them. The response must carry a NEW credential.
    const { svc, auth } = build();

    const res = await svc.resetConfirm(PHONE, "123456", "4826", ctx);

    expect(res.refresh_token).toBe(MINTED_REFRESH);
    expect(res.access_token).toBe("jwt.reset.value");
    expect(res.worker_id).toBe(WORKER);
    expect(res.token_type).toBe("Bearer");
    // The session block is the /auth/otp/verify shape — tier is a NUMBER, not a label
    // (apps/FLUTTER_ISSUES_TRACKER.json records the crash a String fixture once hid).
    expect(typeof res.session.tier).toBe("number");
    expect(res.session.expires_at).toBe("2026-07-27T00:00:00.000Z");
    // Exactly one mint, and the service passes it straight out — pin_set / is_new_worker
    // are the MINT's to compute (from pins.findByWorkerId and the isNew argument), so they
    // are pinned where the service actually controls them, in the two tests below, not by
    // re-reading this double's canned literals.
    expect(auth.mintSessionForWorker).toHaveBeenCalledTimes(1);
  });

  it("mints from a NARROWED worker projection — no account creation, and no PII across the seam", async () => {
    // Two things at once, both of which were real ways to get this wrong:
    //  (a) routing through the PHONE-based mint would have made create-or-get-by-phone-hash
    //      reachable from an endpoint whose contract is "reset an EXISTING worker's PIN";
    //  (b) passing the resolved row straight through would have handed the mint the encrypted
    //      phone, the phone hash and the name — structural typing does not strip them, so the
    //      MintableWorker type alone guarantees nothing at runtime.
    const { svc, auth, workers } = build();

    await svc.resetConfirm(PHONE, "123456", "4826", ctx);

    const [worker, passedCtx] = auth.mintSessionForWorker.mock.calls[0]!;
    expect(worker).toEqual({ id: WORKER, status: "active", deletionScheduledAt: null });
    expect(passedCtx).toBe(ctx);
    expect(workers.findByPhoneHash).toHaveBeenCalledTimes(1); // resolved ONCE, not re-read

    // The double DOES carry PII (see the workers double in build()), so these can fail.
    const args = JSON.stringify(auth.mintSessionForWorker.mock.calls[0]);
    expect(args, "the raw phone reached the mint").not.toContain(PHONE);
    expect(args, "the phone ciphertext reached the mint").not.toContain("enc:");
    expect(args, "the phone hash reached the mint").not.toContain("hmac:");
  });

  it("never claims a reset created the worker (is_new_worker must not be forced true)", async () => {
    // Asserted on the CALL, not on the double's canned response: the service controls the
    // 4th argument and nothing else, so this is the only place the regression is visible.
    // `mintSessionForWorker(worker, ctx, deviceInfo, true)` would report a returning worker
    // as brand-new and route the app into first-run onboarding.
    const { svc, auth } = build();
    await svc.resetConfirm(PHONE, "123456", "4826", ctx);
    expect(auth.mintSessionForWorker.mock.calls[0]![3]).toBeUndefined();
  });

  it("passes device_info through, so the minted session is device-BOUND and PIN-unlockable", async () => {
    // Load-bearing, not cosmetic: verifyPin refuses any refresh token that resolves without
    // a deviceId. A reset that minted an UNBOUND session would hand the worker a session
    // they could never unlock with the PIN they just set — the same loop, one cold start later.
    const deviceInfo = { device_id: "device-abcdef12", platform: "android" as const };
    const { svc, auth } = build();

    await svc.resetConfirm(PHONE, "123456", "4826", ctx, deviceInfo);

    expect(auth.mintSessionForWorker.mock.calls[0]![2]).toBe(deviceInfo);
  });

  it("composes consent_accepted, and OMITS it (never 500s) when the consent read fails", async () => {
    const active = build({ consent: { revokedAt: null } });
    expect((await active.svc.resetConfirm(PHONE, "123456", "4826", ctx)).consent_accepted).toBe(
      true,
    );

    const revoked = build({ consent: { revokedAt: new Date() } });
    expect((await revoked.svc.resetConfirm(PHONE, "123456", "4826", ctx)).consent_accepted).toBe(
      false,
    );

    // The OTP is already spent and the session already minted by the time this read runs —
    // a blip must not 500 a reset that server-side succeeded and cost the worker their code.
    const blip = build();
    blip.consents.findLatestByWorker.mockRejectedValueOnce(new Error("db down"));
    const res = await blip.svc.resetConfirm(PHONE, "123456", "4826", ctx);
    expect(res).not.toHaveProperty("consent_accepted");
    expect(res.refresh_token).toBe(MINTED_REFRESH);
  });

  it("writes the PIN BEFORE minting, and a mint failure fails the request (no silent 204)", async () => {
    // Ordering: pin_set in the response must be a fact, not a race. And if the session store
    // is unreachable the caller gets an error — the same fail-closed posture /auth/otp/verify
    // has — rather than a success with no credential in it.
    const { svc, pins } = build({ mintThrows: true });

    await expect(svc.resetConfirm(PHONE, "123456", "4826", ctx)).rejects.toThrow("redis down");
    expect(pins.repo.upsertPin).toHaveBeenCalled();
  });

  it("keeps the returned refresh token out of every event (it is a live credential)", async () => {
    const { svc, emit } = build();

    const res = await svc.resetConfirm(PHONE, "123456", "4826", ctx);

    for (const call of emit.mock.calls) {
      const json = JSON.stringify(call[0]);
      expect(json, "an event leaked the minted refresh token").not.toContain(res.refresh_token);
      expect(json, "an event leaked the minted access token").not.toContain(res.access_token);
    }
  });
});

// ===========================================================================
// CASE 9 — NO-PII: every emitted event is opaque-id/int/bool only
// ===========================================================================
describe("PinService — every emitted event is PII-free (no PIN / hash / fingerprint)", () => {
  it("across set, a full lockout ladder, a verify, and a reset, NO event leaks the PIN/hash/refresh/phone", async () => {
    // 1) set
    const setB = build();
    await setB.svc.setPin(WORKER, GOOD_PIN, ctx, Date.now());

    // 2) a wrong-PIN ladder to force-OTP on a fresh service
    const ladderB = build();
    ladderB.redis.store.set(
      `pin_throttle:${WORKER}:${DEVICE}`,
      JSON.stringify({
        failed: BASE_CONFIG.PIN_MAX_ATTEMPTS - 1,
        lockedUntil: null,
        cycle: BASE_CONFIG.PIN_MAX_LOCKOUT_CYCLES - 1,
      }),
    );
    await expectNeutral401(ladderB.svc.verifyPin(verifyInput({ pin: WRONG_PIN }), ctx));

    // 3) a successful verify
    const okB = build();
    await okB.svc.verifyPin(verifyInput({ pin: GOOD_PIN }), ctx);

    // 4) a reset
    const resetB = build();
    await resetB.svc.resetConfirm(PHONE, "123456", "4826", ctx);

    const allCalls = [
      ...setB.emit.mock.calls,
      ...ladderB.emit.mock.calls,
      ...okB.emit.mock.calls,
      ...resetB.emit.mock.calls,
    ];
    expect(allCalls.length).toBeGreaterThan(0);

    for (const call of allCalls) {
      const event = call[0] as { event_name: string; payload: Record<string, unknown> };
      const json = JSON.stringify(event);
      // No raw PINs, no hash tokens, no refresh token, no raw phone.
      expect(json, `${event.event_name} leaked a PIN`).not.toContain(GOOD_PIN);
      expect(json, `${event.event_name} leaked a PIN`).not.toContain(WRONG_PIN);
      expect(json, `${event.event_name} leaked a PIN`).not.toContain("4826");
      expect(json, `${event.event_name} leaked a hash`).not.toContain("pin$");
      expect(json, `${event.event_name} leaked a refresh token`).not.toContain(REFRESH);
      expect(json, `${event.event_name} leaked a phone`).not.toContain(PHONE);
      expect(json, `${event.event_name} leaked the OTP`).not.toContain("123456");

      // Every payload value is an opaque string id / number / boolean — never a nested object
      // that could smuggle a fingerprint, and the only known keys are id/int/bool fields.
      for (const [key, value] of Object.entries(event.payload)) {
        expect(
          ["string", "number", "boolean"].includes(typeof value),
          `${event.event_name}.${key} is not a scalar`,
        ).toBe(true);
      }
    }
  });
});

/**
 * THE SECOND PLACE A STRENGTH RULE COULD COME BACK (#1462).
 *
 * `pin-hasher.service.test.ts` scans `PinHasher`'s prototype, which catches a re-added
 * `isWeakPin` at the definition. It cannot see a rule added as a `.refine()` on the WIRE schema —
 * a one-line change in `pin.dto.ts` that would reject `1234` with a 400 before the service is
 * ever reached, and would look like validation rather than policy. So the DTO is asserted too:
 * the boundary must accept every PIN the ruling names, on both endpoints that carry one.
 */
describe("the PIN wire schema carries no strength rule either (#1462)", () => {
  const guessable = ["0000", "1111", "1234", "4321", "2580", "6969", "9876"];

  it("PinSetSchema accepts every guessable PIN", () => {
    for (const pin of guessable) {
      expect(PinSetSchema.safeParse({ pin }).success, `${pin} must parse`).toBe(true);
    }
  });

  it("PinResetConfirmSchema accepts them too", () => {
    for (const pin of guessable) {
      const body = { phone: "+919876543210", otp: "123456", pin };
      expect(PinResetConfirmSchema.safeParse(body).success, `${pin} must parse`).toBe(true);
    }
  });

  it("and still refuses a malformed one at the wire", () => {
    // The 4-8 digit RANGE is the wire's job; the exact PIN_LENGTH is the service's. Both are
    // format, neither is strength.
    for (const pin of ["123", "123456789", "12a4", ""]) {
      expect(PinSetSchema.safeParse({ pin }).success, `${pin} must not parse`).toBe(false);
    }
  });
});
