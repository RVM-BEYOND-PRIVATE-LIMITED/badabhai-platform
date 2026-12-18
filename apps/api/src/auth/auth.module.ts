import { forwardRef, Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { JwtModule } from "@nestjs/jwt";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../config/config.module";
import { ACCOUNT_DELETION_QUEUE, RESUME_RENDER_QUEUE } from "../queue/queue.constants";
import { SmsModule } from "../sms/sms.module";
import { ConsentModule } from "../consent/consent.module";
import { PushQueueModule } from "../push/push-queue.module";
import { StorageModule } from "../storage/storage.module";
import { PayersModule } from "../payers/payers.module";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { OtpService } from "./otp.service";
import { OtpRequestIdempotency } from "./otp-request-idempotency.service";
import { RequestIdempotency } from "../common/idempotency/request-idempotency.service";
import { SessionService } from "./session.service";
import { AccountDeletionService } from "./account-deletion.service";
import { ErasureAuditRepository } from "./erasure-audit.repository";
import { AccountDeletionSweepProcessor } from "./account-deletion-sweep.processor";
import { WorkerAuthGuard } from "./worker-auth.guard";
import { OptionalWorkerAuthGuard } from "./optional-worker-auth.guard";
import { ConsentGuard, ConsentNotRevokedGuard } from "./consent.guard";
import { TestLoginGuard } from "./test-login.guard";
import { DevicesController } from "./devices.controller";
import { DevicesService } from "./devices.service";
import { DevicesRepository } from "./devices.repository";
import { PinController } from "./pin.controller";
import { PinService } from "./pin.service";
import { PinRepository } from "./pin.repository";
import { PinHasher } from "./pin-hasher.service";

@Module({
  imports: [
    SmsModule,
    // ConsentGuard reads the worker's latest consent via ConsentRepository.
    // ConsentModule imports AuthModule (forwardRef) to reach SessionService for the
    // TD69 consent-withdrawal seam; both sides forwardRef to break the cycle.
    forwardRef(() => ConsentModule),
    // ADR-0026 Phase 5 — AccountDeletionService erases resume PDFs + archived conversations
    // via StorageService (service-role Storage). StorageModule does NOT import AuthModule, so
    // there is no cycle. WorkersRepository + EventsService + PiiCryptoService are @Global.
    StorageModule,
    // #3180 (P-09) - the account-deletion sweep also erases overdue payers whose grace elapsed.
    PayersModule,
    // Reuse BullMQ's existing Redis connection for OTP + session keys (registers
    // the queue only to obtain its client — no second connection), exactly like
    // RateLimitModule does.
    BullModule.registerQueue({ name: RESUME_RENDER_QUEUE }),
    // ADR-0031 — the deletion-grace sweep queue (repeatable tick; DB marker authoritative).
    BullModule.registerQueue({ name: ACCOUNT_DELETION_QUEUE }),
    // ADR-0034 — PRODUCER-only push wiring (the queue + PushEnqueuer). Deliberately NOT
    // PushModule: the push PROCESSOR needs this module's device data, so importing the
    // full module here would be a cycle. This one knows only the queue, so the
    // dependency runs one way (auth -> push-queue, push -> auth).
    PushQueueModule,
    // Sign worker session tokens with JWT_SECRET from validated server config.
    // Pin the algorithm to HS256 (defense-in-depth): never accept a token signed
    // with a different/`none` alg, so a future asymmetric-key change can't open an
    // alg-confusion downgrade. Verification pins the allow-list too (session.service).
    JwtModule.registerAsync({
      inject: [SERVER_CONFIG],
      useFactory: (config: ServerConfig) => ({
        secret: config.JWT_SECRET,
        signOptions: { algorithm: "HS256" },
      }),
    }),
  ],
  controllers: [AuthController, DevicesController, PinController],
  // IpRateLimit is @Global (RateLimitModule) — do not re-provide it. DevicesRepository
  // reaches the @Global DATABASE token; DevicesService composes EventsService/PiiCrypto/
  // SessionService (all reachable here), and AuthService depends on DevicesService.
  // ADR-0026 Phase 3 (device-bound PIN): PinRepository reaches @Global DATABASE; PinHasher
  // composes PiiCryptoService; PinService composes SessionService/DevicesRepository/OtpService/
  // AuthService/EventsService/PiiCryptoService + the @Global WorkersRepository + the BullMQ
  // queue (the same Redis client SessionService uses) — all reachable in this module.
  providers: [
    AuthService,
    OtpService,
    // #1019/#1023 — the Idempotency-Key seam in front of every route the worker app retries on
    // a flaky link under one key. ALL FOUR are now covered, each with its own scope so a key
    // captured from one flow can never replay into another:
    //
    //   /auth/otp/request            otp_request              #1019
    //   /auth/pin/reset/request      pin_reset_request        #1019
    //   /auth/otp/verify             otp_verify               #1023, secret
    //   /auth/account/delete/request account_delete_request   #1023
    //
    // The two SEND routes were the outage: one tap fanned out to as many as three paid SMS
    // against four counters, including the platform-wide breaker that 429s every worker on
    // every device until UTC midnight.
    //
    // /auth/otp/verify sends no SMS, so it is not about spend — `OtpService.verify` increments
    // the attempt counter per CALL and deletes the code past OTP_MAX_ATTEMPTS, so a correct code
    // could be counted three times and refused. It is the one scope marked `secret`, because its
    // 200 is a LoginResponse carrying bearer credentials and those are never stored in the clear
    // (§11) — the same rule SessionService follows for its own refresh grace.
    //
    // /auth/account/delete/request reaches the same counters as login via the shared
    // issueAndSendWithSignals. Authenticated, deliberate and low-volume, so it is
    // scope-completeness rather than a live defect — but the counters are shared, and it should
    // not be the one route where a retry can still spend them.
    //
    // Composes PiiCryptoService (phone hashing for the key namespace, plus encrypt/decrypt for
    // the secret scope) + the BullMQ queue, the same Redis client OtpService and SessionService
    // already use; both are reachable here.
    OtpRequestIdempotency,
    // The generic seam OtpRequestIdempotency now delegates to (#1046).
    RequestIdempotency,
    SessionService,
    AccountDeletionService,
    // TD58 (#712) — the write-only `audit_logs` record proving what each store erased. Reaches
    // the @Global DATABASE token, so it needs no module import of its own.
    ErasureAuditRepository,
    AccountDeletionSweepProcessor,
    WorkerAuthGuard,
    // Attribution-only sibling of WorkerAuthGuard: attaches `req.worker` when a valid token
    // rides along and ALWAYS allows the request. Used by the PUBLIC interview-kit download
    // so `interview_kit.downloaded` can carry an optional `worker_id` without the route
    // ever requiring a session. It depends on SessionService (exported here) and the @Global
    // WorkersRepository (the same account probe WorkerAuthGuard uses).
    OptionalWorkerAuthGuard,
    ConsentGuard,
    ConsentNotRevokedGuard,
    // D-3 — gates POST /auth/test-login (neutral 404 while TEST_LOGIN_ENABLED is
    // off; prod-armed = boot failure via assertAuthConfig). SERVER_CONFIG is @Global.
    TestLoginGuard,
    DevicesService,
    DevicesRepository,
    PinService,
    PinRepository,
    PinHasher,
  ],
  // Export the guards AND their dependencies. When another module applies a guard
  // via @UseGuards, Nest resolves the guard's ctor deps in the IMPORTING module's
  // injector — so each dep must be reachable there, else it resolves to null and
  // the app fails to BOOT (caught by the boot test, not the plain unit tests).
  // SERVER_CONFIG is @Global. SessionService (this module) backs WorkerAuthGuard.
  // ConsentGuard depends on ConsentRepository, which lives in ConsentModule — a
  // module can only re-export a provider it OWNS, so we re-export the MODULE
  // (ConsentModule), which propagates its own export (ConsentRepository) onward.
  // DevicesRepository is exported for PushModule (ADR-0034), which imports AuthModule to
  // reach it for token invalidation. Providing it is NOT enough — a provider is private to
  // its module unless exported, so without this line PushService's 4th ctor param resolves
  // to null and the API fails to BOOT (exactly the failure this comment block warns about;
  // it took down the E2E run for #417 while every unit suite stayed green).
  exports: [
    WorkerAuthGuard,
    OptionalWorkerAuthGuard,
    ConsentGuard,
    SessionService,
    ConsentModule,
    DevicesRepository,
    // #2562 — the admin account actions delete the worker's PIN credential in the same
    // transaction as the audit row + admin action.
    PinRepository,
  ],
})
export class AuthModule {}
