import { StorageModule } from "../storage/storage.module";
import { Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { JwtModule } from "@nestjs/jwt";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../config/config.module";
import { RESUME_RENDER_QUEUE } from "../queue/queue.constants";
import { DatabaseModule } from "../database/database.module";
import { PayersRepository } from "./payers.repository";
import { PayerPhoneProofsRepository } from "./payer-phone-proofs.repository";
import { NameTokenService } from "../admin/candidate-index/name-token.service";
import { PayerOrgsRepository } from "./payer-orgs.repository";
import { PayerTenantScopeService } from "./payer-tenant-scope.service";
import { PayerSessionService } from "./payer-session.service";
import { PayerPasswordStateService } from "./payer-password-state.service";
import {
  EmailPayerSecurityNoticeMailer,
  PAYER_SECURITY_NOTICE_MAILER,
} from "./payer-security-notice.mailer";
import { PayerSecurityNoticeService } from "./payer-security-notice.service";
import { PayerAuthGuard } from "./payer-auth.guard";
import { PayerRoleGuard } from "./payer-role.guard";
import { PayerOrgRoleGuard } from "./payer-org-role.guard";
import { PayerAccountService } from "./payer-account.service";
import { PayerAccountDeletionService } from "./payer-account-deletion.service";
import { PayerCompanyProfileGuard } from "./payer-company-profile.guard";
import { PayerCompanyProfileRepository } from "./payer-company-profile.repository";
import { PayerCompanyProfileService } from "./payer-company-profile.service";
import { PayerLogoRepository } from "./payer-logo.repository";
import { PayerLogoService } from "./payer-logo.service";
import { PayerAccountController } from "./payer-account.controller";
import { CampusDriveContactErasureRepository } from "../campus-drives/campus-drive-contact-erasure.repository";
import { FeatureRolloutModule } from "../feature-rollout/feature-rollout.module";

/**
 * Payer portal — IDENTITY + TENANCY FOUNDATION (ADR-0019 Phase 1, mock/staging-only).
 *
 * Provides the `payers` data access (PII at rest), the payer session mechanism, and
 * `PayerAuthGuard`. Slice 1 (ADR-0019 LC-1) adds the FIRST payer-authenticated route
 * group — `PayerAccountController` (`GET /payer/me`) under `PayerAuthGuard` — so the
 * `apps/payer-web` portals can swap their mock session onto a real authed endpoint.
 * This module is now imported into `AppModule`. `PiiCryptoService` (CryptoModule) and
 * `SERVER_CONFIG` are @Global. The tenant-isolation chokepoint lives in
 * `payer-scope.ts` (pure helpers, no DI).
 *
 * ADR-0022 (Agency Supply Portal): exports `PayerRoleGuard` — the VERTICAL-authz primitive
 * the upcoming agency controllers pair with `PayerAuthGuard` to gate agent-only routes
 * (`@UseGuards(PayerAuthGuard, PayerRoleGuard)` + `@PayerRoles("agent")`). It is NOT applied
 * to any existing route here (additive, no regression). `Reflector` is provided by Nest core.
 *
 * ADR-0053 (PAY-DB-01): provides AND exports `PayerTenantScopeService`, the payer tenant
 * resolver. Exported because `PayerAuthGuard` and `PayerOrgRoleGuard` inject it, and a guard is
 * instantiated in the module of the controller that mounts it — every such module imports this
 * one, and resolves the guard's dependencies from its exports (`payers.module.boot.test.ts`).
 */
@Module({
  imports: [
    DatabaseModule,
    FeatureRolloutModule,
    // #3115 — the company logo mints and reads signed links (StorageModule is not global).
    StorageModule,
    // Reuse BullMQ's Redis connection for the payer session store (client only).
    BullModule.registerQueue({ name: RESUME_RENDER_QUEUE }),
    JwtModule.registerAsync({
      inject: [SERVER_CONFIG],
      useFactory: (config: ServerConfig) => ({
        secret: config.JWT_SECRET,
        signOptions: { algorithm: "HS256" },
      }),
    }),
  ],
  controllers: [PayerAccountController],
  providers: [
    PayersRepository,
    // #2564 — the company-name search tokens `PayersRepository` writes beside `org_name_enc`.
    // Stateless (it reads only SERVER_CONFIG), so this instance and AdminModule's are equivalent.
    NameTokenService,
    PayerOrgsRepository,
    PayerSessionService,
    PayerPasswordStateService,
    EmailPayerSecurityNoticeMailer,
    {
      provide: PAYER_SECURITY_NOTICE_MAILER,
      useExisting: EmailPayerSecurityNoticeMailer,
    },
    PayerSecurityNoticeService,
    PayerAuthGuard,
    PayerRoleGuard,
    PayerOrgRoleGuard,
    PayerAccountService,
    PayerAccountDeletionService,
    PayerCompanyProfileGuard,
    PayerCompanyProfileRepository,
    PayerCompanyProfileService,
    // #3115 — the company's logo (private COMPANY_LOGOS_BUCKET).
    PayerLogoRepository,
    PayerLogoService,
    // #2746 PR 6 — the account deletion erases the campus-drive contacts the login entered.
    // Provided here, not imported: CampusDrivesModule imports this module.
    CampusDriveContactErasureRepository,
    PayerTenantScopeService,
    // #2754 item 3 — which company proved which phone (the SMS sign-in rule and the proof routes).
    PayerPhoneProofsRepository,
  ],
  exports: [
    // #2991 - the admin erasure of one campus-drive contact (AdminModule) erases through it.
    CampusDriveContactErasureRepository,
    // #3115 - the Campus logo route (CampusJobsModule) reads the company logo through this.
    PayerLogoService,
    PayersRepository,
    PayerAccountDeletionService,
    PayerPhoneProofsRepository,
    PayerOrgsRepository,
    PayerSessionService,
    PayerPasswordStateService,
    PayerSecurityNoticeService,
    PayerAuthGuard,
    PayerRoleGuard,
    PayerOrgRoleGuard,
    PayerCompanyProfileGuard,
    PayerTenantScopeService,
    // The gate guard is instantiated in EVERY module that mounts a payer controller, so its
    // own dependencies must resolve there: the tenant resolver (above), the profile store it
    // reads, and the switch service. Re-exporting the module republishes
    // `FeatureRolloutService` to every importer, the same way `MatchModule` republishes its
    // poll surface — without it the app fails to boot with a payer controller mounted.
    PayerCompanyProfileRepository,
    FeatureRolloutModule,
  ],
})
export class PayersModule {}
