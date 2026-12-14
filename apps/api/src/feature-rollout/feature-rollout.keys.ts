import type { ServerConfig } from "@badabhai/config";

/**
 * Every feature behind an off/pilot/on switch (#2746 item 1). The key is what
 * `feature_pilot_payers.feature` (and, for a worker or an admin, `feature_pilot_subjects.feature`)
 * stores; #2747–#2750 add theirs here, with a config field, and need no migration. Keep each key
 * in the tables' shape (`fpp_feature_chk` / `fps_feature_chk`: `^[a-z][a-z0-9_]{1,63}$`).
 *
 * `theme` (#2820): may this login use a theme other than the app's default? Asked only through
 * `FeatureRolloutService.isThemeOpenFor`, for a worker, a company or an admin.
 *
 * `credit_checkout` (#2749 item 10): do the new money rules apply to this company? Asked only by
 * `UnlockService`'s credit-purchase gates, through `FeatureRolloutService.stateForPayer`.
 *
 * `managed_hiring` (#2751 items 4 to 13): may this company see, buy and follow a Managed Hiring
 * order, and does the tracker make its contacts free? Asked by `ManagedHiringService` (per company,
 * and for the sweep and the admin routes, `isLiveForServiceCaller`) and by `UnlockService`'s
 * contact-cost read.
 *
 * `company_profile_gate` (self-serve company registration): is this company past the compulsory
 * registration step? Asked by `PayerCompanyProfileGuard` (per login, through
 * `FeatureRolloutService.stateForPayer`), on every portal route but the registration path.
 */
export const FEATURE_ROLLOUT_KEYS = [
  "job_audience",
  "campus_drive_requests",
  "applicant_facts",
  "contact_rules",
  "theme",
  "outcome_stages",
  "outbound_signals",
  "credit_checkout",
  "credit_rules",
  "posting_choice",
  "managed_hiring",
  "company_profile_gate",
  "online_interviews",
] as const;
export type FeatureRolloutKey = (typeof FEATURE_ROLLOUT_KEYS)[number];

/**
 * The config field holding each feature's switch. Only `FeatureRolloutService` reads these, and its
 * `mode()` return type fails to compile if a field here is not a `FeatureRolloutMode`.
 */
export const FEATURE_ROLLOUT_CONFIG = {
  job_audience: "JOB_AUDIENCE_ROLLOUT",
  campus_drive_requests: "CAMPUS_DRIVE_REQUESTS_ROLLOUT",
  applicant_facts: "APPLICANT_FACTS_ROLLOUT",
  contact_rules: "CONTACT_RULES_ROLLOUT",
  theme: "THEME_ROLLOUT",
  outcome_stages: "OUTCOME_STAGES_ROLLOUT",
  outbound_signals: "OUTBOUND_SIGNALS_ROLLOUT",
  credit_checkout: "CREDIT_CHECKOUT_ROLLOUT",
  credit_rules: "CREDIT_RULES_ROLLOUT",
  posting_choice: "POSTING_CHOICE_ROLLOUT",
  managed_hiring: "MANAGED_HIRING_ROLLOUT",
  company_profile_gate: "COMPANY_PROFILE_GATE_ROLLOUT",
  online_interviews: "ONLINE_INTERVIEWS_ROLLOUT",
} as const satisfies Record<FeatureRolloutKey, keyof ServerConfig>;

/**
 * #3227 — is a feature live (`pilot` or `on`) in a RAW environment, for a CLI that runs without
 * the parsed config or Nest (the student import)? Empty or anything else is off. Lives here so the
 * switch map keeps its one reader outside the service.
 */
export function isFeatureLiveInEnv(
  feature: FeatureRolloutKey,
  env: Record<string, string | undefined>,
): boolean {
  const mode = (env[FEATURE_ROLLOUT_CONFIG[feature]] ?? "").trim();
  return mode === "pilot" || mode === "on";
}
