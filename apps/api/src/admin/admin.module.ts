import { Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { JwtModule } from "@nestjs/jwt";
import { areRealAdminInvitesEnabled, type ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../config/config.module";
import {
  CANDIDATE_INDEX_QUEUE,
  RESUME_GENERATE_QUEUE,
  RESUME_RENDER_QUEUE,
} from "../queue/queue.constants";
import { DatabaseModule } from "../database/database.module";
import { EventsModule } from "../events/events.module";
import { StorageModule } from "../storage/storage.module";
import { PayersModule } from "../payers/payers.module";
import { AuthModule } from "../auth/auth.module";
import { MatchModule } from "../match/match.module";
import { WorkersModule } from "../workers/workers.module";
import { PushQueueModule } from "../push/push-queue.module";
import { AdminRepository } from "./admin.repository";
import { AdminCampusLinkRepository } from "./campus-sso/admin-campus-link.repository";
import { AdminScopeRepository } from "./admin-scope.repository";
import { AdminScopeService } from "./admin-scope.service";
import { AdminSsoStore } from "./campus-sso/admin-sso.store";
import { CampusSsoClient } from "./campus-sso/campus-sso.client";
import { CampusSsoFlowTokens } from "./campus-sso/campus-sso-flow";
import { AdminSsoService } from "./campus-sso/admin-sso.service";
import { AdminSsoController } from "./campus-sso/admin-sso.controller";
import { AdminSessionService } from "./admin-session.service";
import { AdminOtpService } from "./admin-otp.service";
import { AdminMfaSecretStore } from "./admin-mfa.store";
import { AdminAuthGuard } from "./admin-auth.guard";
import { AdminRolesGuard } from "./admin-roles.guard";
import { AdminAiTraceFlagGuard } from "./admin-ai-trace-flag.guard";
import { AdminAuthService } from "./admin-auth.service";
import { AdminAuthController } from "./admin-auth.controller";
import { AdminAttemptLockoutService } from "./admin-attempt-lockout.service";
import { AdminTrustedDeviceService } from "./admin-trusted-device.service";
import { AdminPasswordService } from "./admin-password.service";
import { AdminMfaSelfService } from "./admin-mfa-self.service";
import { AdminProvisioningService } from "./admin-provisioning.service";
import { AdminInviteService } from "./admin-invite.service";
import {
  ADMIN_INVITE_MAILER,
  MockAdminInviteMailer,
  RealAdminInviteMailer,
  type AdminInviteMailer,
} from "./admin-invite.mailer";
import { AdminEventsRepository } from "./admin-events.repository";
import { AdminEventsService } from "./admin-events.service";
import { AdminEventsController } from "./admin-events.controller";
import { AdminActionsRepository } from "./admin-actions.repository";
import { AdminActionsService } from "./admin-actions.service";
import { AdminErasureReasonCheck } from "./admin-details-erasure";
import { AdminActionsController } from "./admin-actions.controller";
import { AdminPiiRevealRepository } from "./admin-pii-reveal.repository";
import { AdminPiiRevealCapService } from "./admin-pii-reveal-cap.service";
import { AdminPiiRevealService } from "./admin-pii-reveal.service";
import { AdminPiiRevealController } from "./admin-pii-reveal.controller";
import { AdminKillSwitchService } from "./admin-kill-switch.service";
import { AdminKillSwitchController } from "./admin-kill-switch.controller";
import { AdminIdentityRepository } from "./admin-identity.repository";
import { AdminIdentityCapService } from "./admin-identity-cap.service";
import { AdminCandidatesIdentityCapService } from "./admin-candidates-identity-cap.service";
import { AdminCandidatesSearchCapService } from "./admin-candidates-search-cap.service";
import { AdminIdentityService } from "./admin-identity.service";
import { AdminEntitiesRepository } from "./admin-entities.repository";
import { AdminEntitiesService } from "./admin-entities.service";
import { AdminEntitiesController } from "./admin-entities.controller";
import { AdminEmptyFeedRepository } from "./admin-empty-feed.repository";
import { AdminEmptyFeedService } from "./admin-empty-feed.service";
import { AdminEmptyFeedController } from "./admin-empty-feed.controller";
import { AdminPayerLoginsRepository } from "./admin-payer-logins.repository";
import { AdminPayerLoginsService } from "./admin-payer-logins.service";
import { AdminPayerLoginsController } from "./admin-payer-logins.controller";
import { AdminFinanceRepository } from "./admin-finance.repository";
import { AdminFinanceService } from "./admin-finance.service";
import { AdminFinanceController } from "./admin-finance.controller";
import { AdminPaymentHistoryRepository } from "./admin-payment-history.repository";
import { AdminPaymentHistoryService } from "./admin-payment-history.service";
import { AdminPaymentHistoryController } from "./admin-payment-history.controller";
import { AdminDirectoryRepository } from "./admin-directory.repository";
import { AdminDirectoryService } from "./admin-directory.service";
import { AdminDirectoryController } from "./admin-directory.controller";
import { AdminDashboardRepository } from "./admin-dashboard.repository";
import { AdminDashboardService } from "./admin-dashboard.service";
import { AdminDashboardController } from "./admin-dashboard.controller";
import { AdminAiAlertsController } from "./admin-ai-alerts.controller";
import { AdminFunnelRepository } from "./admin-funnel.repository";
import { AdminFunnelService } from "./admin-funnel.service";
import { AdminFunnelController } from "./admin-funnel.controller";
import { AdminWorkerJourneyRepository } from "./admin-worker-journey.repository";
import { AdminWorkerJourneyService } from "./admin-worker-journey.service";
import { AdminWorkerJourneyController } from "./admin-worker-journey.controller";
import { AdminFeedbackRepository } from "./admin-feedback.repository";
import { AdminFeedbackService } from "./admin-feedback.service";
import { AdminFeedbackController } from "./admin-feedback.controller";
import { AdminAiTracesRepository } from "./admin-ai-traces.repository";
import { AdminAiTraceCapService } from "./admin-ai-trace-cap.service";
import { AdminAiTracesService } from "./admin-ai-traces.service";
import { AdminAiTracesController } from "./admin-ai-traces.controller";
import { AdminSkillDiscoveryRepository } from "./admin-skill-discovery.repository";
import { AdminSkillDiscoveryService } from "./admin-skill-discovery.service";
import { AdminSkillDiscoveryController } from "./admin-skill-discovery.controller";
import { AdminMatchEngineRepository } from "./admin-match-engine.repository";
import { AdminEngineDemoGate } from "./admin-engine-demo-gate";
import { AdminMatchEngineService } from "./admin-match-engine.service";
import { AdminMatchEngineController } from "./admin-match-engine.controller";
import { AdminCandidateDetailRepository } from "./admin-candidate-detail.repository";
import { AdminCandidateDetailService } from "./admin-candidate-detail.service";
import { AdminCandidateDetailController } from "./admin-candidate-detail.controller";
import { AdminCandidatesRepository } from "./admin-candidates.repository";
import { AdminCandidatesService } from "./admin-candidates.service";
import { AdminCandidatesController } from "./admin-candidates.controller";
import { CandidateIndexRepository } from "./candidate-index/candidate-index.repository";
import { CandidateIndexProjector } from "./candidate-index/candidate-index.projector";
import { CandidateIndexProcessor } from "./candidate-index/candidate-index.processor";
import { NameTokenService } from "./candidate-index/name-token.service";
import { AdminCompaniesRepository } from "./companies/admin-companies.repository";
import { AdminCompaniesService } from "./companies/admin-companies.service";
import { AdminCompaniesController } from "./companies/admin-companies.controller";
import { AdminDirectorySummaryController } from "./directory-summary/admin-directory-summary.controller";
import { AdminDirectorySummaryService } from "./directory-summary/admin-directory-summary.service";
import { AdminDirectorySummaryRepository } from "./directory-summary/admin-directory-summary.repository";
import {
  AdminCompanyImportController,
  AdminCompanyImportRepository,
} from "./companies/admin-company-import.controller";
import { AdminCreditRulesController } from "./credit-rules/admin-credit-rules.controller";
import { CreditRulesModule } from "../credit-rules/credit-rules.module";
import { AdminWaiversController } from "./waivers/admin-waivers.controller";
import { RvmWaiversModule } from "../rvm-waivers/rvm-waivers.module";
import { AdminTradeReleaseController } from "./trade-release/admin-trade-release.controller";
import { TradeReleaseModule } from "../trade-release/trade-release.module";
import { AdminCampusHeldRolesController } from "./campus-held-roles/admin-campus-held-roles.controller";
import { AdminCampusHeldRolesService } from "./campus-held-roles/admin-campus-held-roles.service";
import { AdminCampusDriveContactController } from "./campus-drives/admin-campus-drive-contact.controller";
import { AdminCampusDriveContactRepository } from "./campus-drives/admin-campus-drive-contact.repository";
import { AdminCampusDriveContactService } from "./campus-drives/admin-campus-drive-contact.service";
import { AdminAppReleasePolicyController } from "./app-release-policy/admin-app-release-policy.controller";
import { AppVersionModule } from "../app-version/app-version.module";
import { AdminReachDeskController } from "./reach-desk/admin-reach-desk.controller";
import { ReachDeskModule } from "../reach-desk/reach-desk.module";
import { ManagedHiringModule } from "../managed-hiring/managed-hiring.module";
import { AdminManagedHiringController } from "./managed-hiring/admin-managed-hiring.controller";
import { OnlineInterviewsModule } from "../online-interviews/online-interviews.module";
import { AdminOnlineInterviewsController } from "./online-interviews/admin-online-interviews.controller";
import { PaymentRefundsModule } from "../payment-refunds/payment-refunds.module";
import { AdminPaymentRefundsController } from "./payment-refunds/admin-payment-refunds.controller";
import { UnlocksModule } from "../unlocks/unlocks.module";
import { AdminPaymentSettleController } from "./payment-settle/admin-payment-settle.controller";
import { AdminStudentsController } from "./students/admin-students.controller";
import { StudentMoveModule } from "../student-move/student-move.module";
import { CandidateSearchRepository } from "../candidates/candidate-search.repository";
import { WorkerAttributesRepository } from "../profiles/worker-attributes.repository";
import { WorkerPreferencesService } from "../profiles/worker-preferences.service";
import { AdminCorrectionsRepository } from "./corrections/admin-corrections.repository";
import { AdminCorrectionService } from "./corrections/admin-corrections.service";
import { AdminCorrectionFactsService } from "./corrections/admin-correction-facts.service";
import { AdminCorrectionsController } from "./corrections/admin-corrections.controller";
import { AdminCorrectionEffectsService } from "./corrections/admin-correction-effects.service";
import { ProfilesRepository } from "../profiles/profiles.repository";
import { ProfileSkillsRepository } from "../profiles/profile-skills.repository";
import { WorkerEmploymentRepository } from "../profiles/worker-employment.repository";
import { WorkerLanguagesRepository } from "../profiles/worker-languages.repository";
import { WorkerOccupationsRepository } from "../profiles/worker-occupations.repository";
import { WorkerQualificationsRepository } from "../profiles/worker-qualifications.repository";

/**
 * Admin Ops Portal — AUTH + RBAC + MFA foundation (ADR-0025 ADMIN-1). The 4th, highly-
 * privileged principal: a real per-person admin identity (`admin_users`), a revocable
 * rolling httpOnly-JWT session (own `ADMIN_JWT_SECRET` + `admin_session:` namespace +
 * `typ:"admin"` audience pin), email-OTP + a TOTP second factor (Node-crypto only), and the
 * deny-by-default capability model. Mirrors the payer module's structure.
 *
 * The session JWT is signed with `ADMIN_JWT_SECRET` (DISTINCT from the worker/payer
 * `JWT_SECRET`) via a module-LOCAL {@link JwtModule} registration — so the `JwtService`
 * injected into {@link AdminSessionService} uses the admin secret, never the worker/payer one.
 * `EventsModule` provides `EventsService` (the admin auth events ride the spine, READ-ONLY:
 * the admin code only EMITs via EventsService, never UPDATE/DELETE on `events`). `PiiCryptoService`
 * (CryptoModule), `SERVER_CONFIG`, and `IpRateLimit` (RateLimitModule) are @Global.
 *
 * SCOPE NOTE (ADR-0025): ADMIN-1 is auth + RBAC + MFA. ADMIN-2 adds the READ-ONLY event-spine
 * query API (`AdminEventsController`/`AdminEventsService`/`AdminEventsRepository`): list/detail/
 * trace/timeline/metrics/export, all `read_events`-gated except export (`export` capability,
 * super_admin/ops_admin only). The events repository is SELECT-ONLY (spine immutability, must-fix
 * #3). ADMIN-3a adds the GOVERNED ENTITY ACTIONS (`AdminActionsController`/`AdminActionsService`/
 * `AdminActionsRepository`): suspend/reinstate payer, grant credits, force-close posting,
 * flag/unflag worker, and admin management (invite/role/suspend, `manage_admins` super_admin
 * only). Each mutates a SYSTEM-OF-RECORD table and emits EXACTLY ONE value-free
 * `admin.action_performed` via EventsService — the spine stays append-only (must-fix #3): the
 * actions repository writes payers/credit_ledger/job_postings/worker_flags/admin_users, NEVER
 * `events`. ADMIN-3b adds the reason-gated, audited, rate-capped worker-PII REVEAL
 * (`AdminPiiRevealController`/`AdminPiiRevealService`/`AdminPiiRevealRepository` +
 * `AdminPiiRevealCapService`): `POST /admin/workers/:id/reveal-contact`, `reveal_pii`-gated
 * (super_admin/support ONLY), behind the DEFAULT-OFF `ADMIN_PII_REVEAL_ENABLED` flag (neutral 404
 * when off). It audits BEFORE decrypt (`admin.pii_viewed`, value-free), per-admin rate-caps
 * fail-closed (`admin.pii_reveal_cap_exceeded` breach), and decrypts the phone ONLY into the HTTP
 * response (never logged/cached/persisted/evented). ADMIN-3c adds the KILL-SWITCH surface
 * (`AdminKillSwitchController`/`AdminKillSwitchService`): `GET /admin/kill-switch/status` (read-only
 * DISPLAY) + `POST /admin/kill-switch/pause-request` (a value-free `admin.kill_switch_pause_requested`
 * audit of a SAFE-DIRECTION pause INTENT), `toggle_kill_switch`-gated (super_admin ONLY). Per OQ-6 it
 * DISPLAYS + records a pause intent ONLY — it NEVER enables a real provider (enabling stays
 * env/deploy-gated, §2 #5); there is no enable/resume/toggle route by construction. OBS-4 (migrating the existing
 * ops read routes behind a dual-accept guard) is DEFERRED — this module does NOT touch the
 * existing ops/InternalService routes or `apps/web`. SSE live-tail is DEFERRED to ADMIN-7.
 * BP-5 adds the DASHBOARD SUMMARY (`AdminDashboardController`/`AdminDashboardService`/
 * `AdminDashboardRepository`): `GET /admin/dashboard/summary`, `read_entities`-gated — the same
 * capability the finance aggregates declare, chosen by the DATA (live system-of-record state +
 * money; only the cap-breach block reads the spine). SELECT-ONLY and ID-FREE: AI spend from 0077's
 * `platform_ai_cost_totals` (total, by provider, by task type) carrying an explicit
 * `accruing_since` marker — those totals START at 0077 and no backfill has run — plus cap
 * breaches split by `ai.spend_cap_exceeded`'s `reason` and unfiltered volume counts. It has its
 * OWN read repository; the WRITER (`AiCostTotalsRepository`) stays unexported from `AiModule`.
 *
 * #997 adds the WORKER-FEEDBACK read (`AdminFeedbackController`/`AdminFeedbackService`/
 * `AdminFeedbackRepository`): `GET /admin/feedback`, `read_identity`-gated (#2926), SELECT-ONLY and
 * keyset-paginated like BP-1. It is the ONE read on this surface that is not faceless — it
 * projects `message`, the worker's own free text, which #997 rules is fine to store and show
 * because the worker chose to say it to us. The boundary is unchanged everywhere else: no name,
 * no phone, no join to `workers`, and no search over the message body (a substring search over
 * free text is a PII discovery tool). Identity egress remains `reveal-contact` and only that.
 * ADR-0025 Amendment 1 adds `admin.feedback_viewed` to that read and an optional `workerId`
 * LOOKUP filter — an id the admin already holds, never a search over what anyone wrote.
 *
 * Migration 0093 adds the SKILL-CANDIDATE REVIEW QUEUE (`AdminSkillDiscoveryController`/
 * `AdminSkillDiscoveryService`/`AdminSkillDiscoveryRepository`) — the FIRST surface in this module
 * to mint a new capability. Six reads sit on the `read_entities` floor; the decision write sits
 * behind `review_skill_candidates` (super_admin/ops_admin), because taxonomy AUTHORSHIP is a
 * different data class from entity moderation, money, a worker's standing or admin identity, and
 * folding it into `flag_worker` would grant vocabulary authorship as a side effect of a
 * moderation grant. It is the one capability row with no ADR-0025 §3.1 cell behind it yet — the
 * owner ruling is owed, and `admin-roles.guard.test.ts` says so rather than implying otherwise.
 *
 * The write is a RECORD, never a corpus write: no request-path code in this module may create a
 * `skill`, `skill_alias` or `job_domain_skill` row. Its audit reuses the already-registered
 * `admin.action_performed` — no new event name, no version bump — with the decision carried as
 * one of five `skill_candidate_*` ACTION CODES, because on a value-free spine the direction of a
 * decision is the one thing that cannot be a payload field. `skill_candidate` is a registered
 * `SUBJECT_TYPES` member as of 0093.
 *
 * THE WRITE ROUTE IS MOUNTED. `@Post("skill-discovery/:id/decision")` carries
 * `review_skill_candidates` on its own line, and `admin-skill-discovery.authz.test.ts` now holds
 * the per-role allow/deny cases for it — the tripwire that was deliberately red while the
 * capability existed with nothing enforcing it is green. The CLASS declares no capability, and
 * that absence is itself asserted: a class-level `@RequireAdminRole` would be INHERITED by the
 * write and would gate taxonomy authorship on the read floor, with nothing wrong on the
 * write's own line to see.
 */
@Module({
  imports: [
    DatabaseModule,
    EventsModule,
    // #1191 — AdminFeedbackService mints a short-lived signed GET per stored attachment key so
    // the Feedback screen can show the images beside the message. StorageModule is NOT global,
    // and its absence would be a boot-time resolve failure no unit test constructing the
    // service by hand can see.
    StorageModule,
    // ADR-0037 — AdminActionsService needs PayerSessionService so suspending a payer
    // revokes their live sessions immediately. PayersModule exports it. One-directional:
    // PayersModule does not import AdminModule, so no forwardRef is needed.
    PayersModule,
    // #2562 — the worker-account actions need the WORKER SessionService and PinRepository.
    // AuthModule exports both; it does not import AdminModule, so no cycle.
    AuthModule,
    // The Engine view reads through the match module's OWN read paths (feed composition,
    // candidate list), never a copy of their ORDER BY.
    MatchModule,
    // #2750 item 1 - the credit rules settings routes read and write through CreditRulesService.
    // CreditRulesModule does not import AdminModule, so no cycle.
    CreditRulesModule,
    // #2750 items 5 and 12 - the placement team's waivers (`/admin/waivers`). RvmWaiversModule
    // does not import AdminModule, so no cycle.
    RvmWaiversModule,
    // #3002 - the per-trade release switch (`/admin/trade-release`). TradeReleaseModule does
    // not import AdminModule, so no cycle.
    TradeReleaseModule,
    // #3048 - the minimum supported app build (`/admin/app-release-policy`). AppVersionModule
    // imports nothing, so no cycle.
    AppVersionModule,
    // #2750 items 7 and 12 - the worker desk (`/admin/desk/reach-cases`). ReachDeskModule does not
    // import AdminModule, so no cycle.
    ReachDeskModule,
    // #2751 items 8 and 12 - the Managed Hiring desk (`/admin/managed-hiring/*`). ManagedHiringModule
    // does not import AdminModule, so no cycle.
    ManagedHiringModule,
    // #3227 - online interviews with Campus students (`/admin/online-interviews/*`).
    // OnlineInterviewsModule does not import AdminModule, so no cycle.
    OnlineInterviewsModule,
    // #2750 items 10 and 12 - refunds of real paid packs (`/admin/payment-orders/:id/refund`,
    // `/admin/payment-refunds/*`). PaymentRefundsModule does not import AdminModule.
    PaymentRefundsModule,
    // Play launch PL-K21 (P-44) - the admin settle (`/admin/payment-orders/:id/settle`) runs the ONE
    // settle path in UnlockService. UnlocksModule does not import AdminModule, so no cycle (it is
    // already reached through ManagedHiringModule).
    UnlocksModule,
    // #2887 - the moved students' visibility switch (`/admin/students/*`). StudentMoveModule does
    // not import AdminModule, so no cycle.
    StudentMoveModule,
    // The Engine view's demo-worker gate resolves demo phones to worker ids through the workers
    // domain (`WorkersRepository.findLiveIdsByPhoneHashes`), so nothing under admin/** names a
    // phone column. WorkersModule does not import AdminModule.
    WorkersModule,
    // Reuse BullMQ's Redis connection (client only) for the admin session/OTP/MFA-secret stores.
    BullModule.registerQueue({ name: RESUME_RENDER_QUEUE }),
    // #2561 PR 3 — a snapshot-field correction queues a new `admin_edit` résumé generation.
    BullModule.registerQueue({ name: RESUME_GENERATE_QUEUE }),
    // B4 (#2557) — the candidate read-table projector's own queue (poll + nightly rebuild).
    BullModule.registerQueue({ name: CANDIDATE_INDEX_QUEUE }),
    // #2561 PR 3 — the producer-only push seam (the correction's faceless worker notification).
    PushQueueModule,
    // The admin session is signed with ITS OWN secret — distinct from the worker/payer JWT.
    JwtModule.registerAsync({
      inject: [SERVER_CONFIG],
      useFactory: (config: ServerConfig) => ({
        secret: config.ADMIN_JWT_SECRET,
        signOptions: { algorithm: "HS256" },
      }),
    }),
  ],
  controllers: [
    AdminAuthController,
    // #3240 / ADR-0074 — Campus admin single sign-on (404 while CAMPUS_ADMIN_SSO_ENABLED is off).
    AdminSsoController,
    AdminEventsController,
    AdminActionsController,
    AdminPiiRevealController,
    AdminKillSwitchController,
    // #2569 — MUST precede AdminEntitiesController: its literal `workers/empty-feed` route
    // would otherwise be captured by that controller's `workers/:id` UUID route.
    AdminEmptyFeedController,
    AdminEntitiesController,
    AdminPayerLoginsController,
    AdminFinanceController,
    AdminPaymentHistoryController,
    AdminDirectoryController,
    AdminDashboardController,
    AdminAiAlertsController,
    AdminFunnelController,
    AdminWorkerJourneyController,
    AdminFeedbackController,
    AdminAiTracesController,
    AdminSkillDiscoveryController,
    AdminMatchEngineController,
    AdminCandidateDetailController,
    // B5 (#2559) — the Candidates data-bank search list (POST: the term travels
    // in the body, never the URL — ADR-0062 §3.6).
    AdminCandidatesController,
    // Counts-only directory summaries (cards/dashboard); each route carries its own gate.
    AdminDirectorySummaryController,
    // #2564 (B10) — the company record (create / edit / archive / restore / list / detail).
    AdminCompaniesController,
    // #3121 - the never-registered Campus payments, read from the company move's ledger.
    AdminCompanyImportController,
    AdminCreditRulesController,
    AdminWaiversController,
    AdminTradeReleaseController,
    // #3014 - the Campus held list (`/admin/campus-roles/held`), read through TradeReleaseModule.
    AdminCampusHeldRolesController,
    // #2991 - erase one campus-drive request's contact (DPDP, at the contact's own request).
    AdminCampusDriveContactController,
    AdminAppReleasePolicyController,
    AdminReachDeskController,
    AdminManagedHiringController,
    AdminOnlineInterviewsController,
    AdminPaymentRefundsController,
    AdminPaymentSettleController,
    AdminStudentsController,
    // #2561 — admin corrections of candidate fields (ADR-0062).
    AdminCorrectionsController,
  ],
  providers: [
    // #3240 / ADR-0074 - Campus admin single sign-on.
    AdminCampusLinkRepository,
    // #3242 / ADR-0075 - per-admin row scopes.
    AdminScopeRepository,
    AdminScopeService,
    AdminSsoStore,
    CampusSsoClient,
    CampusSsoFlowTokens,
    AdminSsoService,
    AdminDirectorySummaryRepository,
    AdminDirectorySummaryService,
    AdminCompanyImportRepository,
    AdminCampusHeldRolesService,
    AdminCampusDriveContactRepository,
    AdminCampusDriveContactService,
    AdminRepository,
    AdminSessionService,
    AdminOtpService,
    AdminMfaSecretStore,
    AdminAuthService,
    AdminAuthGuard,
    AdminRolesGuard,
    // Migration 0144 — password sign-in, forgot/reset, self-service password change, the
    // per-admin two-step switch (owner Amendment 1), "trust this device", and direct admin
    // creation. The lockout + trusted-device providers reuse the BullMQ Redis client (the
    // queue registered below); AdminPasswordService hands every first factor to the SAME
    // AdminAuthService MFA gate the emailed-code door uses. A dropped registration here is a
    // BOOT failure no unit test constructing these by hand can see (admin.module.boot.test.ts).
    AdminAttemptLockoutService,
    AdminTrustedDeviceService,
    AdminPasswordService,
    AdminMfaSelfService,
    AdminProvisioningService,
    // The invite accept-link seam: mints/hashes the single-use token, renders the link, and
    // delivers it. Shared by BOTH sides of the flow — AdminActionsService issues the token,
    // AdminAuthService hashes a presented one — which is why it is a provider rather than a
    // private helper on either.
    AdminInviteService,
    // Mailer swap, mirroring MEMBER_INVITE_MAILER: mock (no send) unless the master gate, the
    // email provider creds AND the accept URL are all present. A blocked gate is NOT an
    // onboarding outage here — the invite response hands the link to the inviting super_admin
    // regardless, so mock mode simply means "share it yourself".
    MockAdminInviteMailer,
    RealAdminInviteMailer,
    {
      provide: ADMIN_INVITE_MAILER,
      inject: [SERVER_CONFIG, MockAdminInviteMailer, RealAdminInviteMailer],
      useFactory: (
        config: ServerConfig,
        mock: MockAdminInviteMailer,
        real: RealAdminInviteMailer,
      ): AdminInviteMailer => (areRealAdminInvitesEnabled(config) ? real : mock),
    },
    // 0083 — the ADMIN_AI_TRACE_READ_ENABLED master switch, listed AHEAD of AdminRolesGuard in
    // AdminAiTracesController so the flag-off answer is a uniform neutral 404 for every role.
    AdminAiTraceFlagGuard,
    // ADMIN-2: read-only event-spine query API (select-only over `events`).
    AdminEventsRepository,
    AdminEventsService,
    // ADMIN-3a: governed entity actions (system-of-record writes + one value-free event each).
    AdminActionsRepository,
    AdminActionsService,
    // #3243 — the erasure's reason check (the one decrypting seam of the admin erasure).
    AdminErasureReasonCheck,
    // ADMIN-3b: reason-gated, audited, rate-capped worker-PII reveal (default-OFF flag). The
    // reveal repo is SELECT-ONLY on `workers` (encrypted phone) — never touches `events`. The
    // cap service reuses the BullMQ Redis client (fail-closed per-admin hour+day caps).
    AdminPiiRevealRepository,
    AdminPiiRevealCapService,
    AdminPiiRevealService,
    // ADMIN-3c: kill-switch surface — read-only DISPLAY + safe-direction PAUSE INTENT only. Reads
    // existing server-config gates; emits a value-free `admin.kill_switch_pause_requested`. It NEVER
    // enables a provider (enabling stays env/deploy-gated, §2 #5) — there is no enable code path.
    AdminKillSwitchService,
    // Owner ruling 2026-08-18 (reversing ADR-0025 Decision 4): the NAME layer shared by the
    // entity reads and the admin directory. `read_identity` (super_admin/ops_admin/support;
    // analyst DENIED) is checked INSIDE the service rather than by a second decorator, because
    // the routes must stay reachable on `read_entities` for every role — names are ADDITIVE.
    // Its repository is the ONE place under admin/** that projects a name column, so the
    // faceless projections next to it stay provably faceless. Its cap is a SEPARATE
    // `admin_identity:*` budget on the shared `AdminEgressCapService` — a list of names is a
    // bulk disclosure the single-subject reveal cap structurally cannot see, so without it the
    // reveal cap is bypassed by paging. Emits `admin.identity_viewed` (awaited, fail-closed,
    // BEFORE any decrypt) and the PII-free `admin.identity_cap_exceeded` breach — hence
    // EventsService, and PiiCryptoService for the decrypt-at-boundary.
    AdminIdentityRepository,
    AdminIdentityCapService,
    // B5 (#2559) — the Candidates screen's OWN name budget (ADR-0062 §3.7), on its
    // own Redis namespace. Wired into AdminIdentityService's per-surface policy.
    AdminCandidatesIdentityCapService,
    // B5 (#2559) — the Candidates per-admin SEARCH cap (ADR-0062 §3.6). Consumed
    // by the search service, not the identity pipeline.
    AdminCandidatesSearchCapService,
    AdminIdentityService,
    // BP-1: entity reads (workers/payers/job-postings/applications/credits) behind
    // `read_entities`. SELECT-ONLY, explicit column projections, keyset-paginated. It does NOT
    // widen InternalServiceGuard and does not touch the existing ops read routes. Names on the
    // worker/payer reads come from AdminIdentityService above, never from this repository.
    AdminEntitiesRepository,
    AdminEntitiesService,
    // #2569 — the empty-feed read; its own repository keeps the feed-mode anti-join out of
    // the faceless entity projections.
    AdminEmptyFeedRepository,
    AdminEmptyFeedService,
    // #2563: payer login management — create/issue/revoke + the User accounts list, behind
    // `manage_payer_credentials`. The credential write, the `audit_logs` reason row and the
    // value-free `admin.action_performed` share ONE transaction; the login ID and organisation
    // name on the list go through AdminIdentityService above, never through this repository.
    AdminPayerLoginsRepository,
    AdminPayerLoginsService,
    // BP-2: finance reads (credit position, platform-wide ledger, payment orders) behind
    // `read_entities`. SELECT-ONLY. Every money-bearing response carries the payments
    // posture, so a mock rupee can never be read as a real one.
    AdminFinanceRepository,
    AdminFinanceService,
    // #2565 B11: the per-company payment history (the Companies page "what have we
    // paid for" timeline). SELECT-ONLY, behind `read_entities` like the finance
    // aggregates. Every row carries the simulated flag + the payments posture, so
    // a mock rupee can never be read as a real one.
    AdminPaymentHistoryRepository,
    AdminPaymentHistoryService,
    // BP-3: the admin directory (`manage_admins`, super_admin only) + the role→capability
    // matrix (`read_entities`), served so the portal carries no second copy of the
    // authorization table. Its OWN repository is SELECT-ONLY and still projects no
    // email/name/mfa_secret; the `name` column comes from AdminIdentityService, gated on
    // `read_identity` rather than on the route's `manage_admins` — one capability, one meaning.
    AdminDirectoryRepository,
    AdminDirectoryService,
    // BP-5: the dashboard summary (platform AI spend by provider/task/breach-reason + volume
    // counts) behind `read_entities`, the same capability the finance aggregates declare.
    // SELECT-ONLY, with its OWN read-only repository over `platform_ai_cost_totals` —
    // `AiCostTotalsRepository` is the single WRITER of that table and stays unexported from
    // `AiModule`. The cap-breach split reuses `AdminEventsRepository` so `events` keeps exactly
    // one admin reader (build-blocked in `admin-static-guards.test.ts`).
    AdminDashboardRepository,
    AdminDashboardService,
    // B13 (#2567): the LOUD-AI-ALERT read has NO provider here — `AdminAiAlertsController`
    // (declared in `controllers` above) reads through the @Global `AiAlertsService`
    // (AiModule). Evaluation (the raised/cleared verdicts) runs in `AiCostRecorder`'s
    // wake, never on a GET, so there is no admin write to audit on this surface.
    // B14 (#2568): the ONBOARDING FUNNEL read. `AdminFunnelService` composes the new
    // SELECT-ONLY `AdminFunnelRepository` (every non-spine table) with the shared
    // `AdminEventsRepository` (the two spine signals — `events` keeps exactly one admin
    // reader) and the journey's universal-pack lookup. SELECT-ONLY, no audit event:
    // k-anon'd aggregates are the dashboard's data class, not a per-person read.
    AdminFunnelRepository,
    AdminFunnelService,
    // Phase 6: the per-worker JOURNEY — the 7-step funnel plus the interview session reads
    // (list + detail, with the derived stuck question). Behind `read_entities`, SELECT-ONLY,
    // explicit column projections, keyset-paginated. It returns NO transcript text of any
    // kind: `chat_messages.body_text` and `voice_notes.transcript_text` are stored unmasked
    // and are deliberately outside this surface's projection (see the DTO header).
    // It is the ONE read service here that emits: `admin.worker_journey_viewed` (PII-free,
    // awaited, fail-closed) on both per-worker reads, because the journey is a behavioural
    // profile rather than an entity snapshot — hence EventsService in its constructor.
    //
    // Its event-spine reads live on `AdminEventsRepository`, not on its own repository, for
    // the same single-reader reason BP-5's cap-breach split does.
    AdminWorkerJourneyRepository,
    AdminWorkerJourneyService,
    // #997: the worker-FEEDBACK read (`read_entities`). SELECT-ONLY, keyset-paginated, and the
    // ONE non-faceless read on this surface — it projects `message`, the worker's own free text.
    // Deliberately its own module rather than a ninth entity read, so the faceless contract
    // stays absolute in the file that declares it. No name/phone, no join to `workers`, and no
    // search over the message body — narrowing by `workerId` is a LOOKUP, not a search.
    //
    // The SECOND read service here that emits: `admin.feedback_viewed` (ADR-0025 Amendment 1),
    // awaited and fail-closed, so reading a worker's WORDS leaves the same kind of trail as
    // reading their step counts — hence EventsService in its constructor too.
    AdminFeedbackRepository,
    AdminFeedbackService,
    // Migration 0083: the AI CALL TRACE read — two routes at two privilege levels over one
    // table. The LIST is PII-free (`read_entities`): task type, model, success, and the two
    // LENGTHS, so ops can answer "which calls are failing" without reading anyone's words.
    // The DETAIL DECRYPTS, and is the narrowest surface in this module: `read_ai_traces`
    // (super_admin ONLY) + the default-OFF `ADMIN_AI_TRACE_READ_ENABLED` flag (a NEUTRAL 404
    // when off, never a 403) + its OWN `admin_ai_trace:*` egress budget on the shared
    // `AdminEgressCapService` + a fail-closed `admin.ai_trace_viewed` audit row that must
    // commit BEFORE any plaintext exists — hence EventsService and PiiCryptoService.
    //
    // Its repository is SELECT-ONLY and is NOT `AiTracesRepository`: that class can insert,
    // and it stays unexported from the @Global `AiModule` so no class capable of writing a
    // trace enters this injector — the same rule that keeps `AiCostTotalsRepository` out, and
    // the same FeedbackRepository/AdminFeedbackRepository split.
    AdminAiTracesRepository,
    AdminAiTraceCapService,
    AdminAiTracesService,
    // Migration 0093: the SKILL-CANDIDATE REVIEW QUEUE — six reads on the `read_entities`
    // floor (queue list, candidate detail, queue metrics, review batches, canonical-skill
    // search, one candidate's audit trail) plus ONE write behind the new
    // `review_skill_candidates` capability (super_admin/ops_admin). The write RECORDS a decision
    // on a `skill_candidate` row — reviewer_admin_id + reviewed_at + review_reason together, in
    // one guarded UPDATE, with the status the reviewer saw as the optimistic-concurrency token —
    // and emits ONE value-free `admin.action_performed` on the same transaction.
    //
    // WHAT THIS MODULE MAY NOT DO, and the reason it is a separate surface rather than a sixth
    // method on AdminActionsService: NO request-path code here may create a `skill`, a
    // `skill_alias` or a `job_domain_skill` row. An approval is a RECOMMENDATION; minting the
    // corpus stays in the offline guarded chain (validateTaxonomyCorpus → taxonomyQualityVerdict
    // → a human commit → db:seed:domain-skills → db:promote:skills C1..C5), which has its own
    // human gate. `resulting_skill_id` therefore stays NULL on an `approved_create` until that
    // chain actually ships the skill, which is what makes the column the honest answer to "did
    // this approval ever land?".
    //
    // The `mskill_*` match vocabulary (18 closed members) is refused at the wire, by prefix AND
    // by set membership, so no route can accept, return or resolve onto one — the same wall the
    // two 0093 CHECK constraints hold at the database end.
    //
    // Its repository is SELECT-plus-one-guarded-UPDATE and is NOT a writer of `skill_candidate`
    // provenance: the 19 PROVENANCE_FIELDS are frozen, and a decision may touch only the review
    // columns. It reads the four 0093 tables through the owner connection — they are FORCE RLS
    // with zero policies and REVOKE ALL from anon/authenticated/service_role, so a Supabase-role
    // client would return an empty page with no error, and that zero is not evidence.
    AdminSkillDiscoveryRepository,
    AdminSkillDiscoveryService,
    AdminMatchEngineRepository,
    AdminEngineDemoGate,
    AdminMatchEngineService,
    // ADR-0062 (#2560): the Candidates FULL-DETAIL read, `read_candidates` (all four roles). It
    // reads through the repositories the employer-facing reads use, so the values cannot drift
    // from them. The five non-admin ones below need only DATABASE and are PROVIDED here rather
    // than imported with their modules — the `ResumeDisclosureModule` pattern — so this module's
    // boot never depends on the profiles or candidates subtrees. Only their READ methods are
    // called from this module (`admin-static-guards.test.ts` pins that).
    AdminCandidateDetailRepository,
    // B4 (#2557) — the candidate read-table projector (poll + rebuild) and its store.
    CandidateIndexRepository,
    CandidateIndexProjector,
    CandidateIndexProcessor,
    NameTokenService,
    AdminCandidateDetailService,
    // B5 (#2559) — the search list over the read table (SELECT-ONLY repository,
    // PII-free rows; names ride the identity service, never this repository).
    AdminCandidatesRepository,
    AdminCandidatesService,
    WorkerAttributesRepository,
    WorkerQualificationsRepository,
    WorkerLanguagesRepository,
    WorkerOccupationsRepository,
    CandidateSearchRepository,
    // #2564 (B10) — the company record. Reuses AdminPayerLoginsService (create), the
    // AdminActionsRepository inventory cascade (archive/restore), AdminIdentityService (names +
    // contact PII) and NameTokenService (company-name search), all provided above.
    AdminCompaniesRepository,
    AdminCompaniesService,
    // #2561 — the correction layer. `EffectiveFactsService` (read + supersede) is exported by the
    // @Global WorkersModule; the preferences writer is re-provided here so this module's boot
    // does not depend on the profiles subtree (the existing AdminModule pattern).
    AdminCorrectionsRepository,
    AdminCorrectionService,
    AdminCorrectionFactsService,
    AdminCorrectionEffectsService,
    WorkerPreferencesService,
    // #2561 PR 2 — the profile/employment stores the remaining field groups write. The other
    // repositories (attributes, qualifications, languages, occupations) are provided above;
    // WorkerSkillsRepository arrives through MatchModule.
    ProfilesRepository,
    ProfileSkillsRepository,
    WorkerEmploymentRepository,
  ],
  // #2755 part D — AdminIdentityService is exported for the launch-test cohort list's factory names
  // (the ONE audited name path; `AdminLaunchTestsModule` sits above this module, not inside it).
  exports: [
    AdminAuthGuard,
    AdminRolesGuard,
    AdminSessionService,
    AdminRepository,
    // #3240 — for the Campus admin-events receiver (CampusAdminEventsModule).
    AdminCampusLinkRepository,
    // #3242 — for the Campus scope-snapshot receiver (CampusAdminEventsModule).
    AdminScopeRepository,
    AdminScopeService,
    AdminIdentityService,
  ],
})
export class AdminModule {}
