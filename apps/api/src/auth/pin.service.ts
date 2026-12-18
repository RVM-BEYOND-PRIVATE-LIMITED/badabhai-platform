import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../config/config.module";
import type { RequestContext } from "../common/request-context";
import { PiiCryptoService } from "../common/pii-crypto.service";
import { EventsService } from "../events/events.service";
import { RESUME_RENDER_QUEUE } from "../queue/queue.constants";
import { WorkersRepository } from "../workers/workers.repository";
import { AuthService } from "./auth.service";
import { OtpService } from "./otp.service";
import { SessionService } from "./session.service";
import { DevicesRepository } from "./devices.repository";
import { PinHasher } from "./pin-hasher.service";
import { PinRepository } from "./pin.repository";
import { ConsentRepository } from "../consent/consent.repository";
import { consentAcceptedFrom, withConsentAccepted } from "../consent/consent-flag";
import {
  readWorkerAccountState,
  WorkerAccountDeletedException,
  WorkerAccountSuspendedException,
} from "./worker-account-deleted.exception";
import type { DeviceInfoDto } from "./devices.dto";
import type { PinResetConfirmResponse, PinVerifyResponse } from "./pin.dto";

/** Minimal typed view of the Redis commands the PIN throttle needs (ioredis at runtime). */
interface RedisThrottleClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
}

/** The transient per-(worker,device) throttle record in Redis. */
interface ThrottleRecord {
  failed: number;
  lockedUntil: number | null;
  cycle: number;
}

/** Args for a PIN verify. Identity is derived from `refreshToken`, never from a body id. */
export interface VerifyPinInput {
  refreshToken: string;
  pin: string;
  /** Advisory only — the trusted device is resolved from the refresh token, not this. */
  deviceId?: string;
}

/**
 * Device-bound unlock PIN (ADR-0026 Phase 3).
 *
 * A correct PIN NEVER authenticates from scratch — it only unlocks a session on a device
 * the worker already OTP-bound. The identity for /verify comes from the device-bound
 * REFRESH TOKEN the client holds from its last login; a new/unknown device has no trusted
 * refresh token, so the worker must OTP (the existing path). THIS is the SIM-swap defense.
 *
 * THROTTLE = transient per-(worker,device) in Redis (`pin_throttle:<workerId>:<deviceId>`)
 * + durable per-worker force-OTP escalation in `worker_credentials` (otp_cycle_count +
 * lockout_cycles), so a Redis flush cannot wipe the force-OTP state.
 *
 * NEUTRAL NO-ORACLE: wrong-PIN / locked / untrusted-device / invalidated-PIN / unresolvable token
 * ALL return the IDENTICAL failure to the client (one 401, one generic body). Internally we still
 * emit distinct PII-FREE events for ops. The raw PIN, the pin_hash, the device fingerprint, and
 * the phone NEVER enter an event/log (CLAUDE.md §2) — logs carry only static reasons + ids.
 *
 * #2562 adds SUSPENDED to that neutral set on THIS surface: a suspended worker's unlock attempt
 * gets the same 401 as a wrong PIN and a `pin_verify_failed` fact for ops. The app's existing
 * failure budget then routes them back to OTP login; the explicit suspended refusal (403) lives
 * on sign-in and PIN-reset confirmation, where no session exists to protect.
 *
 * THE ONE EXCEPTION is the reserved 410 WORKER_ACCOUNT_DELETED (ADR-0026 Phase-3 Finding-3
 * addendum, owner ruling 2026-10-08), and it fires only for the holder of a once-valid credential:
 *   (a0) the presented refresh token no longer resolves, but it was a live device-bound tip of a
 *        worker whose erasure COMPLETED (#2113 — the `refresh_erased:*` tombstone);
 *   (a2) the presented refresh token resolves, but the worker's row is gone (#1176).
 * The PIN is never evaluated on either branch, so neither is a PIN oracle.
 */
/** #3215 — the worker fields the reset reads to activate, write the PIN and mint. */
type ResetTarget = { id: string; status: string; deletionScheduledAt: Date | null };

@Injectable()
export class PinService {
  private readonly logger = new Logger(PinService.name);

  /** Transient throttle TTL — a few days; the durable force-OTP state lives in the DB. */
  private static readonly THROTTLE_TTL_SECONDS = 3 * 86400;

  constructor(
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    private readonly events: EventsService,
    private readonly pii: PiiCryptoService,
    private readonly hasher: PinHasher,
    private readonly pins: PinRepository,
    private readonly workers: WorkersRepository,
    private readonly sessions: SessionService,
    private readonly devices: DevicesRepository,
    private readonly otp: OtpService,
    private readonly auth: AuthService,
    private readonly consents: ConsentRepository,
    @InjectQueue(RESUME_RENDER_QUEUE) private readonly queue: Queue,
  ) {}

  // ---------------------------------------------------------------------------
  // set / reset — write the PIN (authenticated full session, or OTP-gated reset).
  // ---------------------------------------------------------------------------

  /**
   * Set (or replace) the PIN for an already-authenticated worker (the caller is behind
   * WorkerAuthGuard, so the worker id is the token's). Validates exact PIN_LENGTH (400 on a
   * malformed value — there is no strength rule since #1462), hashes, upserts (which clears the
   * whole throttle + force-OTP state), and emits `worker.pin_set`.
   *
   * #2562 — THE DURABLE ADMIN-RESET GATE. `sessionCreatedAtMs` is the epoch-ms of the OTP that
   * minted this session family. If an admin reset the PIN AFTER that sign-in, this session is
   * stale by definition: the reset exists precisely so the worker proves the phone again. A
   * Redis sweep alone is not the proof (an in-flight or partially-deleted session can survive),
   * so the audit row's timestamp is the authority. The guarded controller always supplies it.
   */
  async setPin(
    workerId: string,
    pin: string,
    ctx: RequestContext,
    sessionCreatedAtMs: number,
  ): Promise<void> {
    const resetAt = await this.pins.latestAdminPinResetAt(workerId);
    if (resetAt !== null && sessionCreatedAtMs < resetAt.getTime()) {
      // 403, not 401: this is not a dead session (it is valid for every OTHER route), it is a
      // credential action that requires a FRESH phone-code sign-in. The app's set-PIN screen
      // can route to OTP on this code; a 401 would invite a refresh loop that cannot help.
      throw new ForbiddenException({
        code: "PIN_RESET_REQUIRES_PHONE_CODE",
        message: "Sign in again with a phone code to set a new PIN",
      });
    }
    await this.writePin(workerId, pin, "worker.pin_set", ctx);
  }

  /**
   * Start a PIN reset by sending an OTP to the worker's phone. Reuses the existing OTP send
   * path (AuthService.requestOtp → OtpService) — NO new SMS path, NO new oracle (the
   * response is the same as a login OTP request). Identity is resolved on confirm, not here.
   */
  async resetRequest(phone: string, ctx: RequestContext): Promise<void> {
    await this.auth.requestOtp(phone, ctx);
  }

  /**
   * Confirm a PIN reset: verify the OTP via the EXISTING OtpService.verify (throws 401/429 on
   * a bad/expired code — same neutral behavior as login), then set the new PIN (format gate +
   * hash + upsert, which clears the throttle + otp_cycle_count), emit `worker.pin_reset`, and
   * MINT A FRESH LOGIN-SHAPE SESSION. The worker is resolved from the phone the verified OTP
   * proves ownership of — never a body worker_id.
   *
   * #994 — WHY THIS RETURNS A SESSION (it used to return void / 204). A reset left the client
   * sitting on its OLD refresh token. That is fine while the token is alive, but the whole
   * reason a worker reaches this endpoint is that PIN unlock is failing — and the dominant
   * cause of that is a DEAD refresh token (a wiped/re-created session store), surfaced through
   * /auth/pin/verify's deliberately-neutral 401 as "PIN sahi nahi". So the recovery path
   * depended on the very credential that was broken: the worker set a new PIN, re-entered it,
   * and got "wrong PIN" again — the loop in #994. Minting here makes the reset self-healing
   * regardless of store state, and it is safe to do so because a verified OTP is exactly the
   * proof /auth/otp/verify mints on.
   *
   * ORDERING is load-bearing:
   *   1. PIN POLICY is checked BEFORE the OTP is consumed, so a MALFORMED PIN costs a 400 and
   *      nothing else. Consuming the single-use OTP and THEN rejecting the PIN forced the worker
   *      back through the rate-limited request/send loop to try again — exactly the "recurring
   *      again and again" the issue reports. Same 400, no oracle: the length rule is public
   *      policy about the CALLER'S OWN input and says nothing about the phone or the code.
   *      #1462 REMOVED THE STRENGTH HALF of this gate, which shrinks the set of PINs that can
   *      reach step 2 and be rejected here to "wrong length or not digits" — the ordering itself
   *      is unchanged and still load-bearing for exactly that case.
   *   2. OTP verify — a bad code throws before any credential row is touched.
   *   3. writePin BEFORE the mint, so the returned `pin_set` is true rather than a race.
   */
  async resetConfirm(
    phone: string,
    otp: string,
    newPin: string,
    ctx: RequestContext,
    deviceInfo?: DeviceInfoDto,
  ): Promise<PinResetConfirmResponse> {
    // (1) Reject a MALFORMED PIN before the one-time code is spent (see ORDERING above). Since
    // #1462 that is the only thing this gate rejects — a guessable PIN is the worker's own call.
    this.assertPinPolicy(newPin);

    // (2) Verify the OTP — a bad code throws before we touch any credential row.
    await this.otp.verify(phone, otp);

    // The verified OTP proves phone ownership; resolve the worker by phone HASH (the raw
    // phone never leaves PiiCryptoService into a lookup key) — never a body worker_id.
    const worker = await this.workers.findByPhoneHash(this.pii.hashPhone(phone));
    if (!worker) {
      // An OTP that verified but maps to no worker is not reachable on the normal path (a
      // worker row is created on first OTP login). Fail neutrally rather than leak anything.
      throw new BadRequestException("PIN reset could not be completed");
    }

    // #2562 — a suspended worker must not be able to set a new PIN. The OTP proves the phone,
    // but the ACCOUNT is closed: writing the credential here would leave a usable secret on a
    // suspended row and force the mint below to fail after the code was spent.
    if (worker.status === "suspended") throw new WorkerAccountSuspendedException();

    // #3215 — a `pending` row (created by the Campus link or the student import, never signed in)
    // is ACTIVATED first, exactly as the OTP sign-in does (with its one `worker.created`), and
    // before any PIN is written: no pending row ever holds a PIN or a session.
    const target = await this.activateIfPending(worker, phone, ctx);

    // (3) Write the new PIN + emit worker.pin_reset (the audit fact for this request).
    await this.writePin(target.id, newPin, "worker.pin_reset", ctx);

    // Mint through the SHARED seam /auth/otp/verify uses — same optional trusted-device
    // registration, same session shape, no forked mint logic. The worker row resolved above
    // is handed in, so this path never create-or-gets by phone hash: a PIN RESET must never
    // be able to bring an account into existence. No second outcome event either —
    // worker.pin_reset above IS this request's fact, and it shares the mint's correlationId.
    //
    // NARROWED explicitly, not spread: `worker` is a full SELECT * row carrying the encrypted
    // phone and the phone hash, and structural typing would hand both to the mint unnoticed.
    //
    // A mint failure here is a genuine 5xx (the session store is unreachable — the very
    // condition #994 is about), but it leaves a SPLIT STATE: the new PIN is already written
    // and the OTP already spent. Logged with a distinct PII-free marker so support can tell
    // "the reset did nothing" from "the reset worked, only the session could not be minted" —
    // in the latter the worker's NEW PIN is live and a plain OTP login recovers them.
    let login: Omit<PinResetConfirmResponse, "consent_accepted">;
    try {
      login = await this.auth.mintSessionForWorker(
        {
          id: target.id,
          status: target.status,
          deletionScheduledAt: target.deletionScheduledAt ?? null,
        },
        ctx,
        deviceInfo,
      );
    } catch (err) {
      this.logger.error(
        `pin reset WROTE THE NEW PIN but could not mint a session worker=${target.id}; the new PIN is live — the worker recovers with a plain OTP login (errorType: ${
          err instanceof Error ? err.name : "unknown"
        })`,
      );
      throw err;
    }

    // TD62 — the ADDITIVE consent signal, composed by the SHARED helper: the session is
    // already minted and the OTP already spent, so a consent-read blip OMITS the field
    // rather than 500-ing a reset that server-side succeeded.
    return withConsentAccepted(this.consents, login);
  }

  /**
   * #3215 — the reset's activation of a `pending` row, the OTP sign-in's own
   * (`AuthService.activatePending`). When the row changed in between (a concurrent sign-in
   * activated it, the Campus link moved it to a new number or deleted it), THIS phone is resolved
   * again, as the sign-in does: a moved row belongs to the new number. Twice pending is churn
   * nothing legitimate causes: refused rather than guessed.
   */
  private async activateIfPending(
    worker: ResetTarget,
    phone: string,
    ctx: RequestContext,
  ): Promise<ResetTarget> {
    if (worker.status !== "pending") return worker;
    const phoneHash = this.pii.hashPhone(phone);
    const activated = await this.auth.activatePending(worker.id, phoneHash, ctx);
    if (activated) return activated;
    const again = await this.workers.findByPhoneHash(phoneHash);
    if (!again) throw new BadRequestException("PIN reset could not be completed");
    if (again.status === "suspended") throw new WorkerAccountSuspendedException();
    if (again.status === "pending") {
      throw new ServiceUnavailableException("PIN reset could not be completed");
    }
    return again;
  }

  /**
   * The PIN policy gate — EXACT CONFIGURED LENGTH, AND NOTHING ELSE.
   *
   * Extracted from {@link writePin} so {@link resetConfirm} can run it BEFORE spending the OTP
   * (#994) while writePin still runs it for every write. Idempotent and side-effect free, so
   * running it twice on the reset path is free. The PIN itself is NEVER echoed back or logged.
   *
   * ── THE STRENGTH POLICY WAS REMOVED, DELIBERATELY (#1462, owner ruling 2026-09-08) ────
   *
   * "The worker chooses their own PIN. No strength policy, client or server. 1234, 1111, 0000 —
   * all must be accepted." This gate used to also run a denylist (`0000`/`1234`/`2580`/…) plus
   * structural rules (all-same-digit, consecutive runs), and `PinHasher.isWeakPin` implemented
   * them. Both are gone rather than flagged off: a switch nobody may turn on is dead config, and
   * the ruling is not conditional.
   *
   * WHY IT IS NOT THE SAFETY IT LOOKED LIKE. The PIN never authenticates from scratch (ADR-0026's
   * first principle) — it unlocks an already-established session on an already-bound device — so
   * the attacker this denylist imagined has to hold the handset first. Against that attacker the
   * controls that actually bite are unchanged and all still here: the slow-KDF hash
   * (`PiiCryptoService`, scrypt), `PIN_MAX_ATTEMPTS` with exponential lockout
   * (`PIN_LOCKOUT_BASE_SECONDS` × `PIN_MAX_LOCKOUT_CYCLES`), device binding, and the step-up OTP
   * that gates a reset. What the denylist did buy was a 400 on the one screen a low-literacy
   * worker meets first, on the value he had just chosen and confirmed — and a worker who cannot
   * set a PIN he will remember is a worker who cannot use the product at all.
   *
   * THE FORMAT GATE STAYS, and it is not a strength rule: `isCorrectFormat` is what keeps a
   * malformed value — a 3-digit typo, a non-digit — out of the credential store.
   */
  private assertPinPolicy(pin: string): void {
    if (!this.hasher.isCorrectFormat(pin)) {
      throw new BadRequestException(`PIN must be exactly ${this.config.PIN_LENGTH} digits`);
    }
  }

  /** Shared PIN write: format gate → hash → upsert (clears throttle) → emit. */
  private async writePin(
    workerId: string,
    pin: string,
    eventName: "worker.pin_set" | "worker.pin_reset",
    ctx: RequestContext,
  ): Promise<void> {
    this.assertPinPolicy(pin);

    const { pinHash, pepperVersion } = this.hasher.hash(pin);
    await this.pins.upsertPin(workerId, pinHash, pepperVersion);
    // Also drop any transient Redis throttle for this worker's devices is unnecessary here:
    // the durable state is cleared by the upsert, and a stale transient lockout only ever
    // makes the next verify MORE conservative (it re-reads the DB invalidation = cleared).

    await this.events.emit({
      event_name: eventName,
      actor: { actor_type: "worker", actor_id: workerId },
      subject: { subject_type: "worker", subject_id: workerId },
      payload: { worker_id: workerId },
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }

  // ---------------------------------------------------------------------------
  // verify — the device-bound PIN unlock. Neutral on every negative path.
  // ---------------------------------------------------------------------------

  /**
   * Verify a device-bound PIN and, on success, mint a fresh login-shape session. Every
   * negative path returns the IDENTICAL neutral 401 (no oracle) EXCEPT the reserved 410
   * WORKER_ACCOUNT_DELETED — (a0) an erased-credential tombstone, (a2) a valid token whose
   * worker row is gone; both only for a once-valid credential, neither evaluates the PIN. Ops
   * still gets a distinct PII-free event. See the class doc for the throttle + identity model.
   */
  async verifyPin(input: VerifyPinInput, ctx: RequestContext): Promise<PinVerifyResponse> {
    // (a) Identity from the device-bound refresh token — NEVER a body worker_id. A missing/
    // unresolvable token has no identity to even emit against → no event.
    const resolved = await this.sessions.resolveRefreshToken(input.refreshToken);
    if (!resolved) {
      // (a0) #2113 — the token resolves to nothing. The common reason a deleted worker lands
      // here is that a NORMAL erasure revoked every session first (D4), which deleted exactly the
      // record (a2) below needs. So consult the erased-credential tombstone: written ONLY after
      // the hard delete returned, keyed ONLY on sha256 of this credential, and only for a token
      // that was a live device-bound tip at that moment. A hit is therefore the same fact (a2)
      // answers — this account is gone — told to the same party: the holder of a once-valid
      // credential.
      //
      // Read ONLY on this branch, AFTER the resolve: a live record always wins and never reaches
      // the tombstone. Nothing else happens here — no PIN evaluated (not a PIN oracle), no
      // Postgres, no throttle write, no event. A miss, the kill switch, or a Redis error all
      // read as false (`.catch` too, belt-and-braces over a method that already never throws),
      // which is the unchanged neutral 401 — so an outage cannot become a 410 storm. The device
      // id in the body is still never read.
      const erased = await this.sessions
        .isErasedRefreshToken(input.refreshToken)
        .catch(() => false);
      if (erased) {
        this.logger.log(
          "pin verify: erased-account refresh token presented -> reserved 410 (#2113)",
        );
        throw new WorkerAccountDeletedException();
      }
      // No trusted refresh token ⇒ this is not a trusted device; the worker must OTP.
      throw PinService.neutralFailure();
    }
    if (!resolved.deviceId) {
      // An unbound legacy token cannot PIN-unlock: the worker must OTP. Nothing to emit.
      throw PinService.neutralFailure();
    }
    const { workerId, deviceId } = resolved;

    // (a2) ONE durable account read: deletion is the reserved 410; suspension is the SAME
    // neutral 401 as a wrong PIN (no new oracle on this surface). A DB error is UNKNOWN and
    // fails open to the normal neutral path.
    const accountState = await readWorkerAccountState(this.workers, workerId, this.logger);
    if (accountState === "deleted") throw new WorkerAccountDeletedException();
    if (accountState === "suspended") {
      await this.emitVerifyFailed(workerId, deviceId, "suspended", ctx);
      throw PinService.neutralFailure();
    }

    // #2562 — a family minted before the latest admin sweep is dead even if its refresh record
    // survived. The refresh token is the credential here, so the same watermark applies.
    const revokedAtMs = await this.sessions.sessionsRevokedAtMs(workerId);
    if (revokedAtMs !== null && resolved.createdViaOtpAtMs < revokedAtMs) {
      await this.emitVerifyFailed(workerId, deviceId, "swept", ctx);
      throw PinService.neutralFailure();
    }

    // (b) Trusted-device gate: the resolved device must be a NON-revoked device owned by the
    // worker. A revoked/foreign device is untrusted ⇒ neutral failure (+ a verify-failed
    // fact for ops). (A revoked device already fails refresh in Phase 2; we gate here too.)
    const device = await this.devices.findActiveById(workerId, deviceId);
    if (!device) {
      // INTENTIONAL pre-scrypt early return (not a PIN-value oracle): a latency probe can
      // only learn device-trust STATE, which the refresh-token holder already controls and
      // which is independently observable (an untrusted device must OTP regardless). Padding
      // this with a throwaway scrypt would hand an attacker a 32MB-KDF CPU/memory
      // amplification lever. See the ADR-0026 Phase-3 residual-timing note.
      await this.emitVerifyFailed(workerId, deviceId, "untrusted_device", ctx);
      throw PinService.neutralFailure();
    }

    const cred = await this.pins.findByWorkerId(workerId);
    if (!cred) {
      // No PIN set for this worker ⇒ nothing to verify. Neutral (do NOT distinguish from a
      // wrong PIN). We still do an equivalent-cost scrypt verify against a throwaway to keep
      // timing roughly uniform with the wrong-PIN path.
      this.hasher.verify(input.pin, this.hasher.hash(input.pin).pinHash, 1);
      await this.emitVerifyFailed(workerId, deviceId, "no_pin_set", ctx);
      throw PinService.neutralFailure();
    }

    // (c) Durable force-OTP invalidation. A PIN whose lockout ladder was exhausted is dead
    // until an OTP-gated reset (the client just re-OTPs). The escalation bumps BOTH the
    // durable `lockout_cycles` mirror (to PIN_MAX_LOCKOUT_CYCLES at exhaustion) AND
    // `otp_cycle_count` (≥1 = at-least-one force-OTP round); checking EITHER makes the gate
    // survive a Redis flush (the whole point of the durable mirror — only an OTP reset, which
    // zeroes both, clears it). We do NOT compare otp_cycle_count to PIN_MAX_LOCKOUT_CYCLES
    // (that counter starts at 0 and only reaches 1 on the first exhaustion).
    if (
      cred.otpCycleCount >= 1 ||
      cred.lockoutCycles >= this.config.PIN_MAX_LOCKOUT_CYCLES
    ) {
      // INTENTIONAL pre-scrypt early return (not a PIN-value oracle): leaks only force-OTP
      // STATE, which is the intended UX signal (the client must re-OTP) — see Finding 3.
      await this.emitVerifyFailed(workerId, deviceId, "force_otp", ctx);
      throw PinService.neutralFailure();
    }

    const redis = await this.client();
    const now = Date.now();
    // Rehydrate the transient throttle from the DURABLE lockout_cycles mirror on a Redis
    // miss (flush/eviction) so the exponential ladder + force-OTP progress cannot be reset
    // to cycle 0 with a zero-wait fresh attempt budget (security Finding 1).
    const throttle = await this.readThrottle(
      redis,
      workerId,
      deviceId,
      cred.lockoutCycles,
      cred.failedAttempts,
      now,
    );

    // (d) Redis transient lockout window still open ⇒ neutral failure. We deliberately still
    // run the scrypt verify below ONLY on the success/normal path; a locked path returns
    // early (the lockout itself is the timing-uniform behaviour — see the residual-timing
    // note in the report).
    if (throttle.lockedUntil !== null && throttle.lockedUntil > now) {
      await this.emitVerifyFailed(workerId, deviceId, "locked", ctx);
      // #3180 (W-41): the lockout state is the intended UX signal (the app shows "X minute baad")
      // and is not a PIN-value oracle - a correct and a wrong PIN while locked get the same body.
      throw PinService.neutralFailure(PinService.secondsLeft(throttle.lockedUntil, now));
    }

    // (e) scrypt verify (slow KDF, constant-time, fail-closed).
    const ok = this.hasher.verify(input.pin, cred.pinHash, cred.pepperVersion);

    if (ok) {
      // A5 (ADR-0026 amendment): a correct PIN unlocks/RESUMES a session — but a worker whose
      // consent was REVOKED must not resume (parity with /auth/token/refresh). Checked AFTER the
      // scrypt verify so it is not a pre-scrypt oracle — only the legitimate PIN-holder reaches
      // it — and returns the SAME neutral 401 as every other negative path (no consent oracle on
      // this strict no-oracle surface). A never-consented worker is allowed (pre-consent
      // onboarding); profiling stays ConsentGuard-blocked regardless.
      const consent = await this.consents.findLatestByWorker(workerId);
      if (consent && consent.revokedAt !== null) {
        await this.emitVerifyFailed(workerId, deviceId, "consent_revoked", ctx);
        throw PinService.neutralFailure();
      }

      // SUCCESS — clear the transient + DB throttle (leave otp_cycle_count as-is), mint a
      // fresh device-bound session (the SAME shape OTP login returns), emit pin_verified.
      await this.clearThrottle(redis, workerId, deviceId);
      await this.pins.clearThrottle(workerId);

      const minted = await this.sessions.create(workerId, deviceId);
      await this.events.emit({
        event_name: "worker.pin_verified",
        actor: { actor_type: "worker", actor_id: workerId },
        subject: { subject_type: "worker", subject_id: workerId },
        payload: { worker_id: workerId, device_id: deviceId },
        correlationId: ctx.correlationId,
        requestId: ctx.requestId,
      });

      return {
        access_token: minted.access.token,
        token_type: "Bearer",
        expires_in_seconds: minted.access.expiresInSeconds,
        worker_id: workerId,
        refresh_token: minted.refresh.token,
        refresh_expires_in_seconds: minted.refresh.expiresInSeconds,
        session: {
          tier: minted.session.tier,
          expires_at: new Date(minted.session.expiresAtMs).toISOString(),
          requires_otp_after:
            minted.session.requiresOtpAfterMs === null
              ? null
              : new Date(minted.session.requiresOtpAfterMs).toISOString(),
        },
        // TD62 — ADDITIVE consent signal for client-side consent routing, derived
        // from the consent row the A5 gate above ALREADY fetched (no extra query).
        // A revoked consent threw the neutral 401 before reaching here, so the only
        // cases left are never-consented (false) and active (true).
        // #2887 — a moved student's imported Campus consent reads as not yet accepted here.
        consent_accepted: consentAcceptedFrom(consent),
      };
    }

    // FAILURE - escalate the throttle and emit pin_verify_failed (+ pin_locked on a cycle
    // step). Always a neutral 401; if this failure armed a lockout, tell the client how long.
    const lockoutSeconds = await this.recordFailure(redis, workerId, deviceId, throttle, now, ctx);
    throw PinService.neutralFailure(lockoutSeconds ?? undefined);
  }

  // ---------------------------------------------------------------------------
  // throttle internals (Redis transient + DB durable mirror).
  // ---------------------------------------------------------------------------

  /**
   * One wrong-PIN step. Increment the transient `failed`; at PIN_MAX_ATTEMPTS arm the
   * exponential lockout (PIN_LOCKOUT_BASE_SECONDS * 2^cycle), advance the cycle, reset
   * `failed`, durably mirror lockout_cycles, and — when the cycle reaches
   * PIN_MAX_LOCKOUT_CYCLES — durably bump otp_cycle_count (force-OTP) + emit pin_locked with
   * force_otp:true. A non-final cycle step still emits pin_locked (force_otp:false). Always
   * emits pin_verify_failed last.
   */
  private async recordFailure(
    redis: RedisThrottleClient,
    workerId: string,
    deviceId: string,
    current: ThrottleRecord,
    now: number,
    ctx: RequestContext,
  ): Promise<number | null> {
    const failed = current.failed + 1;
    let next: ThrottleRecord = { failed, lockedUntil: current.lockedUntil, cycle: current.cycle };
    let lockoutStepped = false;
    let forceOtp = false;

    if (failed >= this.config.PIN_MAX_ATTEMPTS) {
      const cycle = current.cycle; // lock for the CURRENT cycle's backoff, then advance.
      const backoffSeconds = this.config.PIN_LOCKOUT_BASE_SECONDS * 2 ** cycle;
      const nextCycle = cycle + 1;
      next = { failed: 0, lockedUntil: now + backoffSeconds * 1000, cycle: nextCycle };
      lockoutStepped = true;

      // Durably mirror the lockout cycle count (a Redis flush can't wipe the escalation).
      // INVARIANT: otp_cycle_count is only BUMPED at the FINAL cycle (nextCycle >=
      // PIN_MAX_LOCKOUT_CYCLES); a non-final step passes 0. Sequentially it IS 0 here — the
      // durable force-OTP guard in verifyPin (~L220) returns before recordFailure once the row's
      // otp_cycle_count is >= 1. But that guard-read → this write is NOT atomic and the row is
      // shared across a worker's trusted devices, so a lagging non-final write can race a
      // concurrent final-cycle latch. recordFailureEscalation writes these two latches
      // MONOTONICALLY (GREATEST), so passing 0 here can never LOWER a concurrently-raised
      // otp_cycle_count — the cap holds under multi-device concurrency, not just sequentially.
      let otpCycleCount = 0;
      if (nextCycle >= this.config.PIN_MAX_LOCKOUT_CYCLES) {
        // Final cycle reached ⇒ durably bump the force-OTP counter (atomic) + mirror cycles.
        otpCycleCount = await this.pins.incrementOtpCycle(workerId);
        await this.pins.recordFailureEscalation(workerId, {
          lockoutCycles: nextCycle,
          otpCycleCount,
        });
        forceOtp = true;
      } else {
        await this.pins.recordFailureEscalation(workerId, {
          lockoutCycles: nextCycle,
          // Stays 0 until the final cycle. Writing current.cycle here (the old bug) mirrored a
          // non-zero count from cycle 2 onward, which tripped the durable force-OTP guard at
          // cycle 2 instead of the configured K for any K >= 3.
          otpCycleCount: 0,
        });
      }
    } else {
      // Non-lockout wrong attempt (still within a cycle): durably mirror the running failed
      // count so a Redis flush/eviction at cycle 0 — before any lockout arms lockout_cycles —
      // cannot hand back a fresh zero-attempt budget (security Finding 1). The lockout-step
      // path above resets failed_attempts to 0 via recordFailureEscalation.
      await this.pins.recordFailedAttempts(workerId, next.failed);
    }

    await this.writeThrottle(redis, workerId, deviceId, next);

    if (lockoutStepped) {
      await this.events.emit({
        event_name: "worker.pin_locked",
        actor: { actor_type: "worker", actor_id: workerId },
        subject: { subject_type: "worker", subject_id: workerId },
        payload: {
          worker_id: workerId,
          device_id: deviceId,
          lockout_cycle: next.cycle,
          force_otp: forceOtp,
        },
        correlationId: ctx.correlationId,
        requestId: ctx.requestId,
      });
    }

    await this.emitVerifyFailed(workerId, deviceId, "wrong_pin", ctx);
    // #3180 (W-41): a wrong PIN that just armed a lockout returns the same lockout timing
    // fields as a request made while the lockout is open, so the app can show the countdown
    // at once. Force-OTP is not a timed lockout (no countdown); the client re-OTPs.
    if (lockoutStepped && forceOtp) return null;
    return lockoutStepped ? PinService.secondsLeft(next.lockedUntil as number, now) : null;
  }

  /** Emit the PII-free pin_verify_failed fact. `reason` is a STATIC code for the log only —
   * it is NOT placed in the payload (the event stays the two-uuid shape; no oracle). */
  private async emitVerifyFailed(
    workerId: string,
    deviceId: string,
    reason: string,
    ctx: RequestContext,
  ): Promise<void> {
    this.logger.warn(`pin verify failed worker=${workerId} reason=${reason}`);
    await this.events.emit({
      event_name: "worker.pin_verify_failed",
      actor: { actor_type: "worker", actor_id: workerId },
      subject: { subject_type: "worker", subject_id: workerId },
      payload: { worker_id: workerId, device_id: deviceId },
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }

  private async readThrottle(
    redis: RedisThrottleClient,
    workerId: string,
    deviceId: string,
    durableCycles: number,
    durableFailed: number,
    now: number,
  ): Promise<ThrottleRecord> {
    try {
      const raw = await redis.get(PinService.throttleKey(workerId, deviceId));
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ThrottleRecord>;
        return {
          failed: typeof parsed.failed === "number" ? parsed.failed : 0,
          lockedUntil: typeof parsed.lockedUntil === "number" ? parsed.lockedUntil : null,
          cycle: typeof parsed.cycle === "number" ? parsed.cycle : 0,
        };
      }
      // Redis MISS. If the worker carries a durable lockout-cycle escalation (mirrored in
      // worker_credentials), the transient was flushed/evicted — REHYDRATE from the durable
      // mirror rather than hand back a fresh cycle-0, zero-wait budget: preserve the cycle
      // (so the backoff exponent + force-OTP-after-K progress can't be reset below the
      // durably-recorded cycle) and re-impose the current cycle's lockout window, then
      // persist it so it counts down normally (security Finding 1). A flush therefore costs
      // the attacker a lockout, never a free reset. (force-OTP cycles never reach here — the
      // durable invalidation guard returns before readThrottle.)
      if (durableCycles > 0) {
        const rehydrated = this.rehydratedThrottle(durableCycles, now);
        await this.writeThrottle(redis, workerId, deviceId, rehydrated);
        return rehydrated;
      }
      // Cycle 0 (no lockout armed yet) but the worker has durably-mirrored failed attempts:
      // rehydrate the running count so a flush at cycle 0 is NOT a fresh zero-attempt budget
      // (security Finding 1). No lockout window is imposed (none was armed); the count simply
      // resumes toward PIN_MAX_ATTEMPTS. Persist it so this window's transient view is stable.
      if (durableFailed > 0) {
        const rehydrated: ThrottleRecord = { failed: durableFailed, lockedUntil: null, cycle: 0 };
        await this.writeThrottle(redis, workerId, deviceId, rehydrated);
        return rehydrated;
      }
      return { failed: 0, lockedUntil: null, cycle: 0 };
    } catch {
      // A Redis read error reads as "no transient state" — but the DURABLE mirror must still
      // hold during an outage: a mid-ladder worker stays conservatively locked (cycle≥1) and
      // a cycle-0 worker keeps its durably-mirrored failed count (never a fresh budget)
      // (security Finding 1). The DB force-OTP guard above already covers the final cycle. We
      // do NOT write here (Redis is erroring).
      if (durableCycles > 0) return this.rehydratedThrottle(durableCycles, now);
      if (durableFailed > 0) return { failed: durableFailed, lockedUntil: null, cycle: 0 };
      return { failed: 0, lockedUntil: null, cycle: 0 };
    }
  }

  /**
   * Reconstruct a conservative, re-locked transient record from the durable lockout-cycle
   * mirror after a Redis flush/eviction/error (security Finding 1). Keeps the cycle (so the
   * exponential ladder + force-OTP progress survive) and re-imposes the current cycle's
   * backoff window. `durableCycles` is < PIN_MAX_LOCKOUT_CYCLES here (the force-OTP guard
   * catches the final cycle before the throttle is read), so the backoff stays bounded.
   */
  private rehydratedThrottle(durableCycles: number, now: number): ThrottleRecord {
    const backoffMs = this.config.PIN_LOCKOUT_BASE_SECONDS * 2 ** durableCycles * 1000;
    return { failed: 0, cycle: durableCycles, lockedUntil: now + backoffMs };
  }

  private async writeThrottle(
    redis: RedisThrottleClient,
    workerId: string,
    deviceId: string,
    record: ThrottleRecord,
  ): Promise<void> {
    try {
      await redis.set(
        PinService.throttleKey(workerId, deviceId),
        JSON.stringify(record),
        "EX",
        PinService.THROTTLE_TTL_SECONDS,
      );
    } catch (err) {
      // Best-effort: a failed transient write still leaves the DB durable mirror intact.
      this.logger.error(
        `pin throttle write failed; durable DB state still holds (errorType: ${
          err instanceof Error ? err.name : "unknown"
        })`,
      );
    }
  }

  private async clearThrottle(
    redis: RedisThrottleClient,
    workerId: string,
    deviceId: string,
  ): Promise<void> {
    try {
      await redis.del(PinService.throttleKey(workerId, deviceId));
    } catch {
      // Non-fatal — a leftover transient record only makes the next verify more conservative.
    }
  }

  private async client(): Promise<RedisThrottleClient> {
    return (await this.queue.client) as unknown as RedisThrottleClient;
  }

  private static throttleKey(workerId: string, deviceId: string): string {
    return `pin_throttle:${workerId}:${deviceId}`;
  }

  /** Whole seconds left until `lockedUntil`, at least 1. */
  private static secondsLeft(lockedUntil: number, now: number): number {
    return Math.max(1, Math.ceil((lockedUntil - now) / 1000));
  }

  /**
   * The ONE neutral failure every negative path returns — no PIN-value field/status/message
   * oracle. #3180 (W-41) adds ONLY the lockout waiting time (seconds and whole minutes, rounded
   * up) when a timed lockout is active or just armed, so the app can show "X minute baad".
   * Every other negative path (wrong PIN without a lockout, untrusted device, no PIN set,
   * force-OTP, unresolved token) keeps the exact pre-existing body; a correct and a wrong PIN
   * during the same lockout get the identical lockout body.
   */
  private static neutralFailure(lockoutSeconds?: number): UnauthorizedException {
    if (lockoutSeconds === undefined) return new UnauthorizedException("Could not verify PIN");
    return new UnauthorizedException({
      message: "Could not verify PIN",
      lockout_seconds: lockoutSeconds,
      lockout_minutes: Math.max(1, Math.ceil(lockoutSeconds / 60)),
    });
  }
}
