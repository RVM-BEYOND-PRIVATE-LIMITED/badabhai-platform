import "reflect-metadata";
import { describe, expect, it } from "vitest";
import { PayerPortalModule } from "./payer-portal.module";
import { PayerAuthController } from "./payer-auth.controller";
import { PayerUnlocksController } from "./payer-unlocks.controller";
import { PayerReachController } from "./payer-reach.controller";
import { PayerApplicantInboxController } from "./payer-applicant-inbox.controller";
import { PayerApplicantStageController } from "./payer-applicant-stage.controller";
import { PayerApplicantStagesEnabledGuard } from "./payer-applicant-stages.flag";
import { EventsModule } from "../events/events.module";
import { EventsService } from "../events/events.service";
import { PayerDisclosureController } from "./payer-disclosure.controller";
import { PayerJobPostingsController } from "./payer-job-postings.controller";
import { PayerPricingController } from "./payer-pricing.controller";
import { PayersModule } from "../payers/payers.module";
import { UnlocksModule } from "../unlocks/unlocks.module";
import { ReachModule } from "../reach/reach.module";
import { ResumeDisclosureModule } from "../disclosures/resume-disclosure.module";
import { JobPostingsModule } from "../job-postings/job-postings.module";
import { PricingModule } from "../pricing/pricing.module";
import { PayerAuthGuard } from "../payers/payer-auth.guard";
import { PayerCompanyProfileGuard } from "../payers/payer-company-profile.guard";
import {
  PAYER_LOGIN_CHANNEL,
  WhatsAppLoginChannel,
  SupabaseLoginChannel,
  type PayerLoginChannel,
} from "../payers/payer-login-channel";
import { ZeptoMailEmailLoginChannel } from "../payers/zeptomail-email-login-channel";
import { WHATSAPP_PROVIDER } from "../messaging/whatsapp.provider";
import { ReachService } from "../reach/reach.service";
import { JobPostingsService } from "../job-postings/job-postings.service";
import { MatchModule } from "../match/match.module";
import { MatchCandidatesService } from "../match/match-candidates.service";
import type { ServerConfig } from "@badabhai/config";

/**
 * DI WIRING REGRESSION GUARD (ADR-0019 Phase 1) — mirrors UnlocksModule's boot guard.
 * Asserts the Nest module/route METADATA (defined eagerly by @Module/@UseGuards) rather
 * than building the container (the repo's vitest setup does not emit design:paramtypes).
 * Catches a dropped import/provider/guard that typecheck cannot see.
 */
const getMeta = (key: string, target: unknown): unknown[] =>
  (Reflect.getMetadata(key, target as object) as unknown[] | undefined) ?? [];

const providerTokens = (): unknown[] =>
  getMeta("providers", PayerPortalModule).map((p) =>
    typeof p === "function" ? p.name : (p as { provide?: unknown }).provide,
  );

/** Resolve the PAYER_LOGIN_CHANNEL factory provider declared on the module. */
type FactoryProvider = {
  provide?: unknown;
  inject?: unknown[];
  useFactory?: (...args: unknown[]) => PayerLoginChannel;
};
const loginChannelProvider = (): FactoryProvider =>
  getMeta("providers", PayerPortalModule).find(
    (p) => (p as FactoryProvider).provide === PAYER_LOGIN_CHANNEL,
  ) as FactoryProvider;

// Lightweight channel stubs the factory selects between (only .mock is asserted). The mock
// email channel was DELETED — email_otp is REAL-ONLY (ZeptoMail), so the factory now injects
// [SERVER_CONFIG, ZeptoMailEmailLoginChannel, WhatsAppLoginChannel, SupabaseLoginChannel].
const realEmail = { method: "email_otp", mock: false } as unknown as ZeptoMailEmailLoginChannel;
const whatsapp = { method: "whatsapp", mock: true } as unknown as WhatsAppLoginChannel;
const supabase = { method: "supabase", mock: false } as unknown as SupabaseLoginChannel;

/** Run the real PAYER_LOGIN_CHANNEL useFactory with a given config (other args stubbed). */
const resolveChannel = (config: Partial<ServerConfig>): PayerLoginChannel => {
  const provider = loginChannelProvider();
  return provider.useFactory!(config as ServerConfig, realEmail, whatsapp, supabase);
};

describe("PayerPortalModule wiring (cross-module DI regression guard)", () => {
  it("imports PayersModule + UnlocksModule + ReachModule + ResumeDisclosureModule (the reused chokepoints)", () => {
    const imports = getMeta("imports", PayerPortalModule);
    expect(imports).toContain(PayersModule);
    expect(imports).toContain(UnlocksModule);
    expect(imports).toContain(ReachModule); // R22 reach-view reuse
    expect(imports).toContain(ResumeDisclosureModule); // payer masked-resume view reuse
    expect(imports).toContain(JobPostingsModule); // payer self-serve posting reuse
    expect(imports).toContain(PricingModule); // D-6 live-catalog read reuses PricingService
  });

  it("declares the auth + unlocks + reach + disclosure + job-postings payer controllers", () => {
    const controllers = getMeta("controllers", PayerPortalModule);
    expect(controllers).toContain(PayerAuthController);
    expect(controllers).toContain(PayerUnlocksController);
    expect(controllers).toContain(PayerReachController);
    expect(controllers).toContain(PayerDisclosureController);
    expect(controllers).toContain(PayerJobPostingsController);
    expect(controllers).toContain(PayerPricingController); // D-6 live catalog read
  });

  it("provides the auth service, OTP store, XB-G cap, and the (real-only) login channels", () => {
    const tokens = providerTokens();
    expect(tokens).toContain("PayerAuthService");
    expect(tokens).toContain("PayerOtpService");
    expect(tokens).toContain("PayerDisclosureRateLimit");
    // The mock email channel was DELETED (email_otp is real-only) — only the real channels remain.
    expect(tokens).not.toContain("MockEmailLoginChannel");
    expect(tokens).toContain("ZeptoMailEmailLoginChannel");
    expect(tokens).toContain("WhatsAppLoginChannel");
    expect(tokens).toContain("SupabaseLoginChannel");
  });

  it("provides PayerApplicantsService, and every cross-module dep it injects is EXPORTED (#1823)", () => {
    // PayerReachController now injects only this service; the service reaches across three
    // module boundaries. A provider that is provided but not exported resolves to null at
    // boot (the PushModule incident) — unit suites construct with fakes and never see it.
    expect(providerTokens()).toContain("PayerApplicantsService");
    expect(getMeta("exports", ReachModule)).toContain(ReachService);
    expect(getMeta("exports", JobPostingsModule)).toContain(JobPostingsService);
    // MatchModule is @Global, so no import edge is needed — but it must still export it.
    expect(Reflect.getMetadata("__module:global__", MatchModule)).toBe(true);
    expect(getMeta("exports", MatchModule)).toContain(MatchCandidatesService);
  });

  it("declares the cross-posting inbox (GET /payer/reach/applicants) with its service + repository", () => {
    // The inbox injects ReachService (exported by ReachModule, asserted above) and
    // MatchCandidatesService (the @Global MatchModule), plus its own repository on DATABASE.
    expect(getMeta("controllers", PayerPortalModule)).toContain(PayerApplicantInboxController);
    expect(providerTokens()).toContain("PayerApplicantInboxService");
    expect(providerTokens()).toContain("PayerApplicantInboxRepository");
    expect(getMeta("__guards__", PayerApplicantInboxController)).toContain(PayerAuthGuard);
  });

  it("declares the pipeline-board stage route with its guard chain, service, repository and query pipe", () => {
    // Owner ruling 2026-10-07. The service injects EventsService (the @Global EventsModule) and
    // its own repository on DATABASE; the guard and the inbox query pipe read SERVER_CONFIG.
    expect(getMeta("controllers", PayerPortalModule)).toContain(PayerApplicantStageController);
    for (const token of [
      "PayerApplicantStagesService",
      "PayerApplicantStagesRepository",
      "PayerApplicantStagesEnabledGuard",
      "PayerApplicantInboxQueryPipe",
      "PayerApplicantFeedQueryPipe",
    ]) {
      expect(providerTokens()).toContain(token);
    }
    expect(getMeta("__guards__", PayerApplicantStageController)).toEqual([
      PayerAuthGuard,
      PayerApplicantStagesEnabledGuard,
      PayerCompanyProfileGuard,
    ]);
    expect(Reflect.getMetadata("__module:global__", EventsModule)).toBe(true);
    expect(getMeta("exports", EventsModule)).toContain(EventsService);
  });

  it("provides the config-selected channel + WhatsApp provider tokens (the factory seams)", () => {
    const tokens = providerTokens();
    expect(tokens).toContain(PAYER_LOGIN_CHANNEL);
    expect(tokens).toContain(WHATSAPP_PROVIDER);
  });

  it("the unlocks + reach + disclosure controllers are class-guarded by PayerAuthGuard; auth is PUBLIC", () => {
    // PayerUnlocksController + PayerReachController + PayerDisclosureController: every route
    // requires a payer session.
    expect(getMeta("__guards__", PayerUnlocksController)).toContain(PayerAuthGuard);
    expect(getMeta("__guards__", PayerReachController)).toContain(PayerAuthGuard);
    expect(getMeta("__guards__", PayerDisclosureController)).toContain(PayerAuthGuard);
    expect(getMeta("__guards__", PayerJobPostingsController)).toContain(PayerAuthGuard);
    expect(getMeta("__guards__", PayerPricingController)).toContain(PayerAuthGuard);
    // PayerAuthController: NO class-level guard (signup/login are public; refresh/logout
    // are guarded per-method, so the class metadata must be empty).
    expect(getMeta("__guards__", PayerAuthController)).toHaveLength(0);
  });
});

describe("PayerPortalModule PAYER_LOGIN_CHANNEL factory selection (OTP-2 — email_otp is real-only)", () => {
  it("email_otp ALWAYS resolves the REAL ZeptoMail channel (mock=false) — no mock email arm", () => {
    // email_otp is real-only now: every EMAIL_PROVIDER value (zeptomail/smtp/auto) selects the
    // single ZeptoMail/SMTP channel; there is no EMAIL_PROVIDER=none mock branch to fall back to.
    for (const EMAIL_PROVIDER of ["zeptomail", "smtp", "auto"] as const) {
      const channel = resolveChannel({ PAYER_LOGIN_METHOD: "email_otp", EMAIL_PROVIDER });
      expect(channel).toBe(realEmail);
      expect(channel.mock).toBe(false);
    }
  });

  it("whatsapp / supabase arms are unchanged by the EMAIL_PROVIDER switch", () => {
    expect(resolveChannel({ PAYER_LOGIN_METHOD: "whatsapp", EMAIL_PROVIDER: "zeptomail" })).toBe(
      whatsapp,
    );
    expect(resolveChannel({ PAYER_LOGIN_METHOD: "supabase", EMAIL_PROVIDER: "zeptomail" })).toBe(
      supabase,
    );
  });
});
