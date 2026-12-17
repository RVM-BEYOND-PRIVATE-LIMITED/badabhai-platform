/**
 * The production deploy job ships CODE. It must never ship a SCHEMA CHANGE, a TAXONOMY SEED, or
 * a flipped feature flag as a side effect.
 *
 * WHY THIS IS A TEST AND NOT A CONVENTION. `ci.yml` is 1,800 lines and was rewritten by 596
 * insertions in #996 alone. Nothing in review reliably catches a `db:seed:domains --apply` that
 * drifts from the ephemeral-postgres `e2e` job into the `deploy-lightsail` job — the two look
 * identical at a glance, and only one of them has production's DATABASE_URL in scope. The
 * Phase-9 posture (both taxonomy gates OFF, no seed, no migration from CD) is currently held by
 * comments and by whoever last read them.
 *
 * The four flags below are the owner's standing configuration, recorded so a change to any of
 * them has to be deliberate:
 *
 *   DOMAIN_MATCH_ENABLED       false   Path A's ANN fallback stays dark
 *   SKILL_CANONICALIZE_ENABLED false   /skills/canonicalize stays dark
 *   AI_ENABLE_REAL_CALLS       true    deliberate — profiling chat runs against a real provider
 *   AI_REAL_CALL_TASKS         profiling_chat_turn (compose default; NOT bridged from GitHub)
 *
 * The last one is the subtle one and the reason this file asserts an ABSENCE. Arming
 * `AI_ENABLE_REAL_CALLS` does not arm embeddings: `skill_embedding` has to be in
 * `AI_REAL_CALL_TASKS` as well, and that variable is deliberately not in the deploy job's
 * `envs:` bridge, so no GitHub secret can reach it: the container gets
 * docker-compose.staging.yml's default unless the box's own environment sets the variable
 * (the production box does — #1843). Adding it to the bridge would silently make a GitHub
 * secret able to widen the real-call surface.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { serverEnvSchema } from "@badabhai/config";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..", "..", "..");
const CI = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
const STAGING_COMPOSE = readFileSync(join(ROOT, "docker-compose.staging.yml"), "utf8");

/**
 * The text of one top-level job, from its `  name:` line to the next one.
 *
 * Slicing by job matters: `db:seed:domains --apply` is CORRECT in `e2e` (ephemeral postgres
 * service) and catastrophic in `deploy-lightsail` (production DATABASE_URL). A whole-file grep
 * cannot tell those apart, so it would have to be either permanently red or permanently
 * useless.
 */
export function jobBlock(yaml: string, job: string): string {
  const lines = yaml.split("\n");
  const start = lines.findIndex((l) => l === `  ${job}:`);
  if (start < 0) throw new Error(`job '${job}' not found in ci.yml — it was renamed or removed`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^ {2}[A-Za-z0-9_-]+:$/.test(lines[i] as string)) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

/**
 * The same text with `#` comment lines dropped.
 *
 * This workflow carries more explanation than configuration, and several variables are
 * discussed in comments precisely BECAUSE they must not be set. An assertion that cannot tell
 * a comment from a bridge would forbid documenting the invariant it protects.
 */
export function uncommented(block: string): string {
  return block
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
}

/**
 * THE DEPLOY IS NOW TWO FILES, AND THIS GUARD MUST SEE BOTH (#994).
 *
 * The job block no longer contains the deploy's commands: they live in
 * scripts/deploy/staging-deploy.sh, because the inline `script:` had reached ~97% of GitHub's
 * ~21 KB step-input ceiling — past which the whole workflow silently stops parsing and every
 * PR touching ci.yml is blocked with no stated reason.
 *
 * Concatenating is not a convenience here, it is the correctness fix. The four `not.toMatch`
 * assertions below — never migrate, never seed, never embed, never promote — would ALL have
 * started passing vacuously the moment the commands moved out of the job block, and this guard
 * would have gone quietly decorative while still reporting green. A guard that stops covering
 * the thing it names is worse than no guard.
 *
 * The `envs:`/`env:` bridge assertions still resolve against the YAML half, and the command
 * assertions against the script half; searching the concatenation satisfies both without
 * caring which file a given line ended up in.
 */
const DEPLOY = [
  jobBlock(CI, "deploy-lightsail"),
  readFileSync(join(ROOT, "scripts", "deploy", "staging-deploy.sh"), "utf8"),
].join("\n");

describe("deploy-lightsail — what it is allowed to do to production", () => {
  it("runs in the production GitHub Environment", () => {
    // Not cosmetic: the environment scope is what selects production's secrets AND what
    // interposes the required-reviewer approval before anything touches the box.
    expect(DEPLOY).toMatch(/^\s*environment:\s*production\s*$/m);
  });

  it.each([
    ["a migration", /db:migrate|drizzle-kit\s+migrate/],
    ["a seed", /db:seed[:\w-]*/],
    ["an embedding run", /db:embed[:\w-]*/],
    ["a taxonomy promotion", /db:promote|db:retag|db:normalize/],
  ])("never runs %s", (_what, pattern) => {
    // Schema and taxonomy changes are deliberate, reviewed, human-run operations. A deploy
    // that also migrates turns every merge into a production data change.
    //
    // Comments stripped for the same reason as the AI_REAL_CALL_TASKS absence below: a note
    // explaining that CD deliberately does not seed must not be what turns this red.
    expect(uncommented(DEPLOY)).not.toMatch(pattern);
  });

  it("the e2e job DOES seed — proving the assertions above discriminate by job", () => {
    // Without this, the four `not.toMatch` above would still pass if `jobBlock` silently
    // returned an empty string, and the guard would be decorative.
    const e2e = jobBlock(CI, "e2e");
    expect(e2e).toMatch(/db:seed:domains --apply/);
    expect(e2e).toMatch(/db:migrate/);
  });
});

describe("the four Phase-9 flags, as they reach the box", () => {
  // Regexes are literals rather than built from the flag name. Partly because semgrep's
  // detect-non-literal-regexp rule is right in general, and partly because a table of three
  // hardcoded patterns is easier to check by eye than one template that has to be mentally
  // expanded three times.
  it.each([
    [
      "DOMAIN_MATCH_ENABLED",
      /DOMAIN_MATCH_ENABLED:\s*\$\{\{\s*vars\.DOMAIN_MATCH_ENABLED\s*\}\}/,
      /envs:[^\n]*\bDOMAIN_MATCH_ENABLED\b/,
    ],
    [
      "SKILL_CANONICALIZE_ENABLED",
      /SKILL_CANONICALIZE_ENABLED:\s*\$\{\{\s*vars\.SKILL_CANONICALIZE_ENABLED\s*\}\}/,
      /envs:[^\n]*\bSKILL_CANONICALIZE_ENABLED\b/,
    ],
    [
      "AI_ENABLE_REAL_CALLS",
      /AI_ENABLE_REAL_CALLS:\s*\$\{\{\s*vars\.AI_ENABLE_REAL_CALLS\s*\}\}/,
      /envs:[^\n]*\bAI_ENABLE_REAL_CALLS\b/,
    ],
    // #1350 — the section-8 override switch. Bridged like the three above because it is a
    // plain boolean feature flag; contrast AI_REAL_CALL_TASKS below, which is a SCOPE
    // decision and is deliberately not bridged at all.
    [
      "WORK_HISTORY_POLISH_ENABLED",
      /WORK_HISTORY_POLISH_ENABLED:\s*\$\{\{\s*vars\.WORK_HISTORY_POLISH_ENABLED\s*\}\}/,
      /envs:[^\n]*\bWORK_HISTORY_POLISH_ENABLED\b/,
    ],
    // RI-autofill kill switch (owner override B, 2026-09-20, of ruling D2). Bridged like
    // the plain boolean flags above because that is what it is: the D2-override write
    // half. Contrast AI_REAL_CALL_TASKS below, which stays a box-side scope decision.
    [
      "RESUME_AUTOFILL_ENABLED",
      /RESUME_AUTOFILL_ENABLED:\s*\$\{\{\s*vars\.RESUME_AUTOFILL_ENABLED\s*\}\}/,
      /envs:[^\n]*\bRESUME_AUTOFILL_ENABLED\b/,
    ],
    // Token-audit fix Q10 — a typed tenure answer resolves the form's experience gates. A plain
    // boolean; the environment secret is its one arming path, and absent it is today's form.
    [
      "FORM_TYPED_TENURE_DERIVE_ENABLED",
      /FORM_TYPED_TENURE_DERIVE_ENABLED:\s*\$\{\{\s*vars\.FORM_TYPED_TENURE_DERIVE_ENABLED\s*\}\}/,
      /envs:[^\n]*\bFORM_TYPED_TENURE_DERIVE_ENABLED\b/,
    ],
    // Audit fix F4 — a plain boolean that stops a model call whose output nothing uses. The
    // environment secret is its one arming path; absent, today's behaviour holds.
    [
      "RESUME_OPTION_MAP_REQUIRES_AUTOFILL",
      /RESUME_OPTION_MAP_REQUIRES_AUTOFILL:\s*\$\{\{\s*vars\.RESUME_OPTION_MAP_REQUIRES_AUTOFILL\s*\}\}/,
      /envs:[^\n]*\bRESUME_OPTION_MAP_REQUIRES_AUTOFILL\b/,
    ],
    // ADR-0045 — the general road. A plain boolean flag, and the ONLY way it turns on in
    // production is the environment secret, so the bridge is the switch.
    [
      "CHAT_GENERAL_ROAD_ENABLED",
      /CHAT_GENERAL_ROAD_ENABLED:\s*\$\{\{\s*vars\.CHAT_GENERAL_ROAD_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCHAT_GENERAL_ROAD_ENABLED\b/,
    ],
    // Token-audit fix Q2 — off-topic chat kept out of the extraction, and no city from it. Plain
    // booleans; the environment secrets are their one arming path, and absent they are today.
    [
      "PROFILE_EXTRACT_SKIP_CHAT_TURNS_ENABLED",
      /PROFILE_EXTRACT_SKIP_CHAT_TURNS_ENABLED:\s*\$\{\{\s*vars\.PROFILE_EXTRACT_SKIP_CHAT_TURNS_ENABLED\s*\}\}/,
      /envs:[^\n]*\bPROFILE_EXTRACT_SKIP_CHAT_TURNS_ENABLED\b/,
    ],
    [
      "CHAT_SIDE_MESSAGE_CITY_GUARD_ENABLED",
      /CHAT_SIDE_MESSAGE_CITY_GUARD_ENABLED:\s*\$\{\{\s*vars\.CHAT_SIDE_MESSAGE_CITY_GUARD_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCHAT_SIDE_MESSAGE_CITY_GUARD_ENABLED\b/,
    ],
    // ADR-0057 (#2311) — the profiling turn, understood. A plain boolean flag, turned on in
    // production ONLY by the environment secret, after the eval PASS and the box arming.
    [
      "CHAT_TURN_UNDERSTANDING_ENABLED",
      /CHAT_TURN_UNDERSTANDING_ENABLED:\s*\$\{\{\s*vars\.CHAT_TURN_UNDERSTANDING_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCHAT_TURN_UNDERSTANDING_ENABLED\b/,
    ],
    // Token-audit fix F3 — the form offer before the model on a tapped Haan. A plain boolean;
    // the environment secret is its one arming path, and absent it is today's interview.
    [
      "CHAT_TRADE_OFFER_BEFORE_MODEL_ENABLED",
      /CHAT_TRADE_OFFER_BEFORE_MODEL_ENABLED:\s*\$\{\{\s*vars\.CHAT_TRADE_OFFER_BEFORE_MODEL_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCHAT_TRADE_OFFER_BEFORE_MODEL_ENABLED\b/,
    ],
    // ADR-0048 (#1858) — the identity intake. A plain boolean flag, turned on in production ONLY
    // by the environment secret, in the same release that unroutes the app's /name screen.
    [
      "CHAT_IDENTITY_INTAKE_ENABLED",
      /CHAT_IDENTITY_INTAKE_ENABLED:\s*\$\{\{\s*vars\.CHAT_IDENTITY_INTAKE_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCHAT_IDENTITY_INTAKE_ENABLED\b/,
    ],
    // ADR-0051 (#2027) — the free chat's KILL SWITCH. The feature is live on merge; the
    // environment secret is the ONLY way to turn it off in production, so the bridge is the lever.
    [
      "CHAT_FREE_CHAT_DISABLED",
      /CHAT_FREE_CHAT_DISABLED:\s*\$\{\{\s*vars\.CHAT_FREE_CHAT_DISABLED\s*\}\}/,
      /envs:[^\n]*\bCHAT_FREE_CHAT_DISABLED\b/,
    ],
    // #1801 — résumé skins. A plain boolean flag, turned on in production ONLY by the
    // environment secret, after migration 0128 is applied — so the bridge is the switch.
    [
      "RESUME_SKINS_ENABLED",
      /RESUME_SKINS_ENABLED:\s*\$\{\{\s*vars\.RESUME_SKINS_ENABLED\s*\}\}/,
      /envs:[^\n]*\bRESUME_SKINS_ENABLED\b/,
    ],
    // #1800 — the résumé QR scan. A plain boolean flag, turned on in production ONLY by the
    // environment secret, after migration 0129 and the badabhai.ai /r/* redirect.
    [
      "RESUME_QR_SCAN_ENABLED",
      /RESUME_QR_SCAN_ENABLED:\s*\$\{\{\s*vars\.RESUME_QR_SCAN_ENABLED\s*\}\}/,
      /envs:[^\n]*\bRESUME_QR_SCAN_ENABLED\b/,
    ],
    // ADR-0046 — the companion v2 phase gates. Plain boolean flags; production ON additionally
    // requires the ADR's signature with companion v1 live, and real calls need the box to widen
    // the ai-service's AI_REAL_CALL_TASKS allowlist (an env action, not this bridge).
    [
      "CHAT_COMPANION_V2_ENABLED",
      /CHAT_COMPANION_V2_ENABLED:\s*\$\{\{\s*vars\.CHAT_COMPANION_V2_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCHAT_COMPANION_V2_ENABLED\b/,
    ],
    [
      "CHAT_COMPANION_V2_EDIT_ENABLED",
      /CHAT_COMPANION_V2_EDIT_ENABLED:\s*\$\{\{\s*vars\.CHAT_COMPANION_V2_EDIT_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCHAT_COMPANION_V2_EDIT_ENABLED\b/,
    ],
    [
      "CHAT_COMPANION_V2_NEW_RESUME_ENABLED",
      /CHAT_COMPANION_V2_NEW_RESUME_ENABLED:\s*\$\{\{\s*vars\.CHAT_COMPANION_V2_NEW_RESUME_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCHAT_COMPANION_V2_NEW_RESUME_ENABLED\b/,
    ],
    [
      "CHAT_COMPANION_V2_FALTU_ENABLED",
      /CHAT_COMPANION_V2_FALTU_ENABLED:\s*\$\{\{\s*vars\.CHAT_COMPANION_V2_FALTU_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCHAT_COMPANION_V2_FALTU_ENABLED\b/,
    ],
    [
      "CHAT_COMPANION_V2_CAREER_ENABLED",
      /CHAT_COMPANION_V2_CAREER_ENABLED:\s*\$\{\{\s*vars\.CHAT_COMPANION_V2_CAREER_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCHAT_COMPANION_V2_CAREER_ENABLED\b/,
    ],
    // TD146 (WP6) — route precedence. A plain boolean flag; default false, so the bridge
    // holds it off until the environment secret exists and the owner turns it on.
    [
      "CHAT_COMPANION_V2_ROUTE_PRECEDENCE_ENABLED",
      /CHAT_COMPANION_V2_ROUTE_PRECEDENCE_ENABLED:\s*\$\{\{\s*vars\.CHAT_COMPANION_V2_ROUTE_PRECEDENCE_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCHAT_COMPANION_V2_ROUTE_PRECEDENCE_ENABLED\b/,
    ],
    // ADR-0047 (owner decision 2026-09-30) — raw text to the model. A plain boolean read by
    // BOTH services, and the owner chose the environment secret as its one arming path, so the
    // bridge is the switch: `gh variable set AI_RAW_PII_ENABLED --env production` plus a redeploy.
    [
      "AI_RAW_PII_ENABLED",
      /AI_RAW_PII_ENABLED:\s*\$\{\{\s*vars\.AI_RAW_PII_ENABLED\s*\}\}/,
      /envs:[^\n]*\bAI_RAW_PII_ENABLED\b/,
    ],
    // ADR-0036 §8 (#1904) — the Matching V1 cutover gate. A plain boolean on the api only, and
    // the environment secret is its one arming path. No secret exists, so the bridge holds it off.
    [
      "MATCH_V1_ENABLED",
      /MATCH_V1_ENABLED:\s*\$\{\{\s*vars\.MATCH_V1_ENABLED\s*\}\}/,
      /envs:[^\n]*\bMATCH_V1_ENABLED\b/,
    ],
    // #1823 / ADR-0049 — company postings on the legacy feed (the interim union). A plain
    // boolean, armed in production ONLY by the environment secret plus a redeploy, after the
    // ADR-0049 pre-arm checklist — so the bridge is the switch.
    [
      "FEED_POSTINGS_UNION_ENABLED",
      /FEED_POSTINGS_UNION_ENABLED:\s*\$\{\{\s*vars\.FEED_POSTINGS_UNION_ENABLED\s*\}\}/,
      /envs:[^\n]*\bFEED_POSTINGS_UNION_ENABLED\b/,
    ],
    // ADR-0050 (#1957) — the agency twin sync's kill switch. A plain boolean on the api only;
    // the environment secret is its one arming path, so absent it holds the sync disarmed.
    [
      "AGENCY_TWIN_SYNC_ENABLED",
      /AGENCY_TWIN_SYNC_ENABLED:\s*\$\{\{\s*vars\.AGENCY_TWIN_SYNC_ENABLED\s*\}\}/,
      /envs:[^\n]*\bAGENCY_TWIN_SYNC_ENABLED\b/,
    ],
    // Owner ruling 2026-10-07 — the payer applicant pipeline board. A plain boolean on the api
    // only, turned on in production ONLY by the environment secret, after migration 0134.
    [
      "PAYER_APPLICANT_STAGES_ENABLED",
      /PAYER_APPLICANT_STAGES_ENABLED:\s*\$\{\{\s*vars\.PAYER_APPLICANT_STAGES_ENABLED\s*\}\}/,
      /envs:[^\n]*\bPAYER_APPLICANT_STAGES_ENABLED\b/,
    ],
    // Engine v1.1 (ADR-0061, #2613) — the "Level needed" applicant sort. A plain boolean on the
    // api only, turned on in production ONLY by the environment secret.
    [
      "LEVEL_NEEDED_SORT_ENABLED",
      /LEVEL_NEEDED_SORT_ENABLED:\s*\$\{\{\s*vars\.LEVEL_NEEDED_SORT_ENABLED\s*\}\}/,
      /envs:[^\n]*\bLEVEL_NEEDED_SORT_ENABLED\b/,
    ],
    // #2753 item 12 — the helper's name before sign-in (GET /referrals/helper). A plain boolean on
    // the api only, turned on in production ONLY by the environment secret, after the owner's OK.
    [
      "REFERRAL_HELPER_NAME_ENABLED",
      /REFERRAL_HELPER_NAME_ENABLED:\s*\$\{\{\s*vars\.REFERRAL_HELPER_NAME_ENABLED\s*\}\}/,
      /envs:[^\n]*\bREFERRAL_HELPER_NAME_ENABLED\b/,
    ],
    // #2753 item 3 — the brief's four availability answers on the options route. A plain boolean
    // on the api only, turned on in production ONLY by the environment secret.
    [
      "AVAILABILITY_ANSWERS_V2_ENABLED",
      /AVAILABILITY_ANSWERS_V2_ENABLED:\s*\$\{\{\s*vars\.AVAILABILITY_ANSWERS_V2_ENABLED\s*\}\}/,
      /envs:[^\n]*\bAVAILABILITY_ANSWERS_V2_ENABLED\b/,
    ],
    // #2753 — last active, one definition (worker_activity, migration 0168). A plain boolean on
    // the api only, turned on in production ONLY by the environment secret, after 0168.
    [
      "WORKER_ACTIVITY_ENABLED",
      /WORKER_ACTIVITY_ENABLED:\s*\$\{\{\s*vars\.WORKER_ACTIVITY_ENABLED\s*\}\}/,
      /envs:[^\n]*\bWORKER_ACTIVITY_ENABLED\b/,
    ],
    // #2753 item 6 — leave company search. A plain boolean on the api only, turned on in
    // production ONLY by the environment secret, after migration 0169.
    [
      "SEARCH_EXIT_ENABLED",
      /SEARCH_EXIT_ENABLED:\s*\$\{\{\s*vars\.SEARCH_EXIT_ENABLED\s*\}\}/,
      /envs:[^\n]*\bSEARCH_EXIT_ENABLED\b/,
    ],
    // #2753 item 2 — a trade form's experience band fills `worker_skill.months_bucketed`. A plain
    // boolean on the api only (the backfill reads the same name from its operator's shell), turned
    // on in production ONLY by the environment secret, after the `engine_version` ruling.
    [
      "FORM_TENURE_MONTHS_ENABLED",
      /FORM_TENURE_MONTHS_ENABLED:\s*\$\{\{\s*vars\.FORM_TENURE_MONTHS_ENABLED\s*\}\}/,
      /envs:[^\n]*\bFORM_TENURE_MONTHS_ENABLED\b/,
    ],
    // #2753 item 9 — hire records. A plain boolean on the api only, turned on in production ONLY
    // by the environment secret, after the `hires` migration is applied.
    [
      "HIRE_RECORDS_ENABLED",
      /HIRE_RECORDS_ENABLED:\s*\$\{\{\s*vars\.HIRE_RECORDS_ENABLED\s*\}\}/,
      /envs:[^\n]*\bHIRE_RECORDS_ENABLED\b/,
    ],
    // #2753 item 11 — the pay-on-joining pilot's hire record. A plain boolean on the api only,
    // turned on in production ONLY by the environment secret, after migration 0171.
    [
      "PAY_ON_JOINING_RECORDS_ENABLED",
      /PAY_ON_JOINING_RECORDS_ENABLED:\s*\$\{\{\s*vars\.PAY_ON_JOINING_RECORDS_ENABLED\s*\}\}/,
      /envs:[^\n]*\bPAY_ON_JOINING_RECORDS_ENABLED\b/,
    ],
    // #2753 item 11 — the partner's share (whole percent). A plain tuning number, bridged like
    // CAMPUS_DRIVE_MAX_OPEN_REQUESTS: absent, compose's `:-70` holds it at the pilot's terms.
    [
      "POJ_PARTNER_SHARE_PERCENT",
      /POJ_PARTNER_SHARE_PERCENT:\s*\$\{\{\s*secrets\.POJ_PARTNER_SHARE_PERCENT\s*\}\}/,
      /envs:[^\n]*\bPOJ_PARTNER_SHARE_PERCENT\b/,
    ],
    // #2753 item 10 — the company follow-up. A plain boolean on the api only, turned on in production
    // ONLY by the environment secret, after the `unlock_outcomes` migration is applied.
    [
      "UNLOCK_FOLLOWUP_ENABLED",
      /UNLOCK_FOLLOWUP_ENABLED:\s*\$\{\{\s*vars\.UNLOCK_FOLLOWUP_ENABLED\s*\}\}/,
      /envs:[^\n]*\bUNLOCK_FOLLOWUP_ENABLED\b/,
    ],
    // #2753 item 10 — the follow-up wait in days, a tuning number like the drive-request cap below;
    // absent, compose holds it at the owner's 7.
    [
      "UNLOCK_FOLLOWUP_AFTER_DAYS",
      /UNLOCK_FOLLOWUP_AFTER_DAYS:\s*\$\{\{\s*secrets\.UNLOCK_FOLLOWUP_AFTER_DAYS\s*\}\}/,
      /envs:[^\n]*\bUNLOCK_FOLLOWUP_AFTER_DAYS\b/,
    ],
    // #2753 item 5 — the monthly "still looking?" check and its push. Plain booleans on the api
    // only, each turned on in production ONLY by its environment secret: the check after the
    // `still_looking_checks` migration is applied, the push after the owner widens ADR-0034.
    [
      "STILL_LOOKING_CHECK_ENABLED",
      /STILL_LOOKING_CHECK_ENABLED:\s*\$\{\{\s*vars\.STILL_LOOKING_CHECK_ENABLED\s*\}\}/,
      /envs:[^\n]*\bSTILL_LOOKING_CHECK_ENABLED\b/,
    ],
    [
      "STILL_LOOKING_PUSH_ENABLED",
      /STILL_LOOKING_PUSH_ENABLED:\s*\$\{\{\s*vars\.STILL_LOOKING_PUSH_ENABLED\s*\}\}/,
      /envs:[^\n]*\bSTILL_LOOKING_PUSH_ENABLED\b/,
    ],
    // #2753 item 5 — how often the check asks, a tuning number like the follow-up wait above;
    // absent, compose holds it at the owner's 30.
    [
      "STILL_LOOKING_EVERY_DAYS",
      /STILL_LOOKING_EVERY_DAYS:\s*\$\{\{\s*secrets\.STILL_LOOKING_EVERY_DAYS\s*\}\}/,
      /envs:[^\n]*\bSTILL_LOOKING_EVERY_DAYS\b/,
    ],
    // #2755 — the numbers screen (/admin/numbers/*). A plain boolean on the api only, turned on in
    // production ONLY by the environment secret, once the weekly figures ship.
    [
      "ADMIN_NUMBERS_ENABLED",
      /ADMIN_NUMBERS_ENABLED:\s*\$\{\{\s*vars\.ADMIN_NUMBERS_ENABLED\s*\}\}/,
      /envs:[^\n]*\bADMIN_NUMBERS_ENABLED\b/,
    ],
    // #2956 — an admin decides where each job shows (/admin/postings/audience). A plain boolean on
    // the api only, turned on in production ONLY by the environment secret, after 0190 is applied.
    [
      "ADMIN_JOB_AUDIENCE_ENABLED",
      /ADMIN_JOB_AUDIENCE_ENABLED:\s*\$\{\{\s*vars\.ADMIN_JOB_AUDIENCE_ENABLED\s*\}\}/,
      /envs:[^\n]*\bADMIN_JOB_AUDIENCE_ENABLED\b/,
    ],
    // #2774 — the nightly credit balance audit. A plain read-only boolean on the api, turned on in
    // production only by its environment secret.
    [
      "CREDIT_BALANCE_AUDIT_ENABLED",
      /CREDIT_BALANCE_AUDIT_ENABLED:\s*\$\{\{\s*secrets\.CREDIT_BALANCE_AUDIT_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCREDIT_BALANCE_AUDIT_ENABLED\b/,
    ],
    // #2773 — the nightly Razorpay reconciliation. A plain read-only boolean on the api, turned on in
    // production only by its environment secret.
    [
      "RAZORPAY_RECONCILE_ENABLED",
      /RAZORPAY_RECONCILE_ENABLED:\s*\$\{\{\s*vars\.RAZORPAY_RECONCILE_ENABLED\s*\}\}/,
      /envs:[^\n]*\bRAZORPAY_RECONCILE_ENABLED\b/,
    ],
    // #2890 — the daily flow check. A plain read-only boolean on the api, turned on in production
    // only by its environment secret; its thresholds ride beside it as one key=value string.
    [
      "FLOW_CHECK_ENABLED",
      /FLOW_CHECK_ENABLED:\s*\$\{\{\s*vars\.FLOW_CHECK_ENABLED\s*\}\}/,
      /envs:[^\n]*\bFLOW_CHECK_ENABLED\b/,
    ],
    [
      "FLOW_CHECK_THRESHOLDS",
      /FLOW_CHECK_THRESHOLDS:\s*\$\{\{\s*secrets\.FLOW_CHECK_THRESHOLDS\s*\}\}/,
      /envs:[^\n]*\bFLOW_CHECK_THRESHOLDS\b/,
    ],
    // #2778 — end dates on the placement team's waivers. A plain boolean on the api only, turned
    // on in production ONLY by the environment secret, after the `rvm_waiver_end_dates` migration.
    [
      "RVM_WAIVER_END_DATES_ENABLED",
      /RVM_WAIVER_END_DATES_ENABLED:\s*\$\{\{\s*vars\.RVM_WAIVER_END_DATES_ENABLED\s*\}\}/,
      /envs:[^\n]*\bRVM_WAIVER_END_DATES_ENABLED\b/,
    ],
    // #2967 — the daily synthetic run. A plain boolean on the api, on in production only by its
    // environment secret.
    [
      "FLOW_SYNTHETIC_RUN_ENABLED",
      /FLOW_SYNTHETIC_RUN_ENABLED:\s*\$\{\{\s*vars\.FLOW_SYNTHETIC_RUN_ENABLED\s*\}\}/,
      /envs:[^\n]*\bFLOW_SYNTHETIC_RUN_ENABLED\b/,
    ],
    // #2887 — the bulk student move. A plain boolean on the api only, turned on in production
    // ONLY by the environment secret, after the `student_move` migration is applied.
    [
      "STUDENT_MOVE_ENABLED",
      /STUDENT_MOVE_ENABLED:\s*\$\{\{\s*vars\.STUDENT_MOVE_ENABLED\s*\}\}/,
      /envs:[^\n]*\bSTUDENT_MOVE_ENABLED\b/,
    ],
    // #3125 — the student's own move consent. A plain boolean on the api only, turned on in
    // production ONLY by the environment secret, after the `student_move_consents` migration.
    [
      "STUDENT_MOVE_CONSENT_ENABLED",
      /STUDENT_MOVE_CONSENT_ENABLED:\s*\$\{\{\s*vars\.STUDENT_MOVE_CONSENT_ENABLED\s*\}\}/,
      /envs:[^\n]*\bSTUDENT_MOVE_CONSENT_ENABLED\b/,
    ],
    // #3127 — outside Campus candidates move. A plain boolean on the api only, a production
    // Variable (#3147); needs STUDENT_MOVE_CONSENT_ENABLED on too. No migration.
    [
      "CAMPUS_CANDIDATE_MOVE_ENABLED",
      /CAMPUS_CANDIDATE_MOVE_ENABLED:\s*\$\{\{\s*vars\.CAMPUS_CANDIDATE_MOVE_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCAMPUS_CANDIDATE_MOVE_ENABLED\b/,
    ],
    // #3125 item 4 — a moved student's own Campus résumé. A plain boolean on the api only, a
    // production Variable (#3147); needs migration 0204 applied first.
    [
      "STUDENT_RESUME_IMPORT_ENABLED",
      /STUDENT_RESUME_IMPORT_ENABLED:\s*\$\{\{\s*vars\.STUDENT_RESUME_IMPORT_ENABLED\s*\}\}/,
      /envs:[^\n]*\bSTUDENT_RESUME_IMPORT_ENABLED\b/,
    ],
    // #3119 item 5 — the student's own résumé on a Campus-only job. A plain boolean on the api
    // only, a production Variable (#3147); needs CAMPUS_OUTBOUND_SERVICE_TOKEN. No migration.
    [
      "CAMPUS_RESUME_LINK_ENABLED",
      /CAMPUS_RESUME_LINK_ENABLED:\s*\$\{\{\s*vars\.CAMPUS_RESUME_LINK_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCAMPUS_RESUME_LINK_ENABLED\b/,
    ],
    // #3240 / ADR-0074 — Campus admin single sign-on. A plain boolean on the api only, a production
    // Variable (#3147); needs migration 0208 applied and CAMPUS_SSO_CLIENT_SECRET set first.
    [
      "CAMPUS_ADMIN_SSO_ENABLED",
      /CAMPUS_ADMIN_SSO_ENABLED:\s*\$\{\{\s*vars\.CAMPUS_ADMIN_SSO_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCAMPUS_ADMIN_SSO_ENABLED\b/,
    ],
    // #3285 — company approval gates its jobs. A plain boolean on the api only, a production
    // Variable (#3147); the one-time approval step runs before it is turned on.
    [
      "COMPANY_APPROVAL_GATE_ENABLED",
      /COMPANY_APPROVAL_GATE_ENABLED:\s*\$\{\{\s*vars\.COMPANY_APPROVAL_GATE_ENABLED\s*\}\}/,
      /envs:[^\n]*\bCOMPANY_APPROVAL_GATE_ENABLED\b/,
    ],
    // #2739 — the admin AI-calls tab (/admin/ai-traces). A plain boolean on the api only, turned on
    // in production ONLY by the environment secret, with the owner's sign-off.
    [
      "ADMIN_AI_TRACE_READ_ENABLED",
      /ADMIN_AI_TRACE_READ_ENABLED:\s*\$\{\{\s*vars\.ADMIN_AI_TRACE_READ_ENABLED\s*\}\}/,
      /envs:[^\n]*\bADMIN_AI_TRACE_READ_ENABLED\b/,
    ],
    // DV-06 — the writer of our own encrypted AI trace store. A plain boolean on the ai-service
    // only, a production Variable (#3147). No migration.
    [
      "AI_CALL_TRACE_TEXT_ENABLED",
      /AI_CALL_TRACE_TEXT_ENABLED:\s*\$\{\{\s*vars\.AI_CALL_TRACE_TEXT_ENABLED\s*\}\}/,
      /envs:[^\n]*\bAI_CALL_TRACE_TEXT_ENABLED\b/,
    ],
    // #2770 — the outbound signals' dead-letter view and replay. A plain boolean on the api only,
    // a production Variable (#3147). No migration.
    [
      "ADMIN_OUTBOUND_SIGNALS_ENABLED",
      /ADMIN_OUTBOUND_SIGNALS_ENABLED:\s*\$\{\{\s*vars\.ADMIN_OUTBOUND_SIGNALS_ENABLED\s*\}\}/,
      /envs:[^\n]*\bADMIN_OUTBOUND_SIGNALS_ENABLED\b/,
    ],
    // #2755 part B — how many days after a week ends the numbers sweep freezes it, a tuning number
    // like the follow-up wait above; absent, compose holds it at 3.
    [
      "NUMBERS_FREEZE_AFTER_DAYS",
      /NUMBERS_FREEZE_AFTER_DAYS:\s*\$\{\{\s*secrets\.NUMBERS_FREEZE_AFTER_DAYS\s*\}\}/,
      /envs:[^\n]*\bNUMBERS_FREEZE_AFTER_DAYS\b/,
    ],
    // ADR-0053 (PAY-DB-01) — payer org tenancy (off | shadow | on), api only. The environment
    // secret is its one arming path (owner decision O-8); absent, the bridge holds it off.
    [
      "PAYER_ORG_TENANCY_MODE",
      /PAYER_ORG_TENANCY_MODE:\s*\$\{\{\s*secrets\.PAYER_ORG_TENANCY_MODE\s*\}\}/,
      /envs:[^\n]*\bPAYER_ORG_TENANCY_MODE\b/,
    ],
    // #2746 — the rollout switches (off | pilot | on), api only. The environment secret is each
    // one's arming path; absent, the bridge holds it off.
    [
      "JOB_AUDIENCE_ROLLOUT",
      /JOB_AUDIENCE_ROLLOUT:\s*\$\{\{\s*vars\.JOB_AUDIENCE_ROLLOUT\s*\}\}/,
      /envs:[^\n]*\bJOB_AUDIENCE_ROLLOUT\b/,
    ],
    [
      "CAMPUS_DRIVE_REQUESTS_ROLLOUT",
      /CAMPUS_DRIVE_REQUESTS_ROLLOUT:\s*\$\{\{\s*vars\.CAMPUS_DRIVE_REQUESTS_ROLLOUT\s*\}\}/,
      /envs:[^\n]*\bCAMPUS_DRIVE_REQUESTS_ROLLOUT\b/,
    ],
    // #2747 — the pre-pay facts on the company's applicant and search cards.
    [
      "APPLICANT_FACTS_ROLLOUT",
      /APPLICANT_FACTS_ROLLOUT:\s*\$\{\{\s*vars\.APPLICANT_FACTS_ROLLOUT\s*\}\}/,
      /envs:[^\n]*\bAPPLICANT_FACTS_ROLLOUT\b/,
    ],
    // #2747 — what a credit opens: open for good, the contact read, the full name on the résumé.
    [
      "CONTACT_RULES_ROLLOUT",
      /CONTACT_RULES_ROLLOUT:\s*\$\{\{\s*vars\.CONTACT_RULES_ROLLOUT\s*\}\}/,
      /envs:[^\n]*\bCONTACT_RULES_ROLLOUT\b/,
    ],
    // #2768 — open campus-drive requests per company. A tuning number like the one below;
    // absent, compose holds it at the owner's 3.
    [
      "CAMPUS_DRIVE_MAX_OPEN_REQUESTS",
      /CAMPUS_DRIVE_MAX_OPEN_REQUESTS:\s*\$\{\{\s*secrets\.CAMPUS_DRIVE_MAX_OPEN_REQUESTS\s*\}\}/,
      /envs:[^\n]*\bCAMPUS_DRIVE_MAX_OPEN_REQUESTS\b/,
    ],
    // #2820 — the theme switch: the same grammar and the same arming path.
    [
      "THEME_ROLLOUT",
      /THEME_ROLLOUT:\s*\$\{\{\s*vars\.THEME_ROLLOUT\s*\}\}/,
      /envs:[^\n]*\bTHEME_ROLLOUT\b/,
    ],
    // #2747 — the outcome stages (`selected` / `hired`) on the applicant board.
    [
      "OUTCOME_STAGES_ROLLOUT",
      /OUTCOME_STAGES_ROLLOUT:\s*\$\{\{\s*vars\.OUTCOME_STAGES_ROLLOUT\s*\}\}/,
      /envs:[^\n]*\bOUTCOME_STAGES_ROLLOUT\b/,
    ],
    // #2747 — the outbound signal: a selected or hired mark on an RVM student, sent to RVM once.
    [
      "OUTBOUND_SIGNALS_ROLLOUT",
      /OUTBOUND_SIGNALS_ROLLOUT:\s*\$\{\{\s*vars\.OUTBOUND_SIGNALS_ROLLOUT\s*\}\}/,
      /envs:[^\n]*\bOUTBOUND_SIGNALS_ROLLOUT\b/,
    ],
    // #2749 item 10 — the new money rules, company by company (real checkout in, free packs and
    // the ops grant out). The environment secret is its one arming path; absent, it is off.
    [
      "CREDIT_CHECKOUT_ROLLOUT",
      /CREDIT_CHECKOUT_ROLLOUT:\s*\$\{\{\s*vars\.CREDIT_CHECKOUT_ROLLOUT\s*\}\}/,
      /envs:[^\n]*\bCREDIT_CHECKOUT_ROLLOUT\b/,
    ],
    // #2749 item 11 — the dropped products off sale. A plain boolean on the api only, turned on in
    // production ONLY by the environment secret, no later than PAYMENTS_ENABLE_REAL.
    [
      "RETIRED_PRODUCTS_OFF_SALE",
      /RETIRED_PRODUCTS_OFF_SALE:\s*\$\{\{\s*vars\.RETIRED_PRODUCTS_OFF_SALE\s*\}\}/,
      /envs:[^\n]*\bRETIRED_PRODUCTS_OFF_SALE\b/,
    ],
    // PL-K24 (P-01) — the free credit packs, closed in production unless the variable says false.
    [
      "FREE_CREDIT_PACKS_OFF",
      /FREE_CREDIT_PACKS_OFF:\s*\$\{\{\s*vars\.FREE_CREDIT_PACKS_OFF\s*\}\}/,
      /envs:[^\n]*\bFREE_CREDIT_PACKS_OFF\b/,
    ],
    // DV-04 — the sign-up credits of a company that signs itself up, closed in production unless
    // the variable says false.
    [
      "SIGNUP_FREE_CREDITS_OFF",
      /SIGNUP_FREE_CREDITS_OFF:\s*\$\{\{\s*vars\.SIGNUP_FREE_CREDITS_OFF\s*\}\}/,
      /envs:[^\n]*\bSIGNUP_FREE_CREDITS_OFF\b/,
    ],
    // #3223 — whether BadaBhai, the seller, charges GST (registered | unregistered). A production
    // Variable; compose resolves an empty value to `registered`.
    [
      "SELLER_GST_MODE",
      /SELLER_GST_MODE:\s*\$\{\{\s*vars\.SELLER_GST_MODE\s*\}\}/,
      /envs:[^\n]*\bSELLER_GST_MODE\b/,
    ],
    // #2749 part 5b — real payments' master gate. Before this it reached the container only from
    // the box shell; now the environment secret is its one arming path (api AND payer-web), and
    // the deploy preflight refuses it true without the three Razorpay secrets below.
    [
      "PAYMENTS_ENABLE_REAL",
      /PAYMENTS_ENABLE_REAL:\s*\$\{\{\s*vars\.PAYMENTS_ENABLE_REAL\s*\}\}/,
      /envs:[^\n]*\bPAYMENTS_ENABLE_REAL\b/,
    ],
    // #3178 — real team-invite email: the switch and its accept-page URL, both production
    // Variables. Before this the switch had no path in at all (#872); the deploy preflight refuses
    // it armed without the URL.
    [
      "MEMBER_INVITES_ENABLE_REAL",
      /MEMBER_INVITES_ENABLE_REAL:\s*\$\{\{\s*vars\.MEMBER_INVITES_ENABLE_REAL\s*\}\}/,
      /envs:[^\n]*\bMEMBER_INVITES_ENABLE_REAL\b/,
    ],
    [
      "MEMBER_INVITE_ACCEPT_URL",
      /MEMBER_INVITE_ACCEPT_URL:\s*\$\{\{\s*vars\.MEMBER_INVITE_ACCEPT_URL\s*\}\}/,
      /envs:[^\n]*\bMEMBER_INVITE_ACCEPT_URL\b/,
    ],
    // #2750 — the brief's credit rules: the settings table, and later the cost, limits and grants.
    [
      "CREDIT_RULES_ROLLOUT",
      /CREDIT_RULES_ROLLOUT:\s*\$\{\{\s*vars\.CREDIT_RULES_ROLLOUT\s*\}\}/,
      /envs:[^\n]*\bCREDIT_RULES_ROLLOUT\b/,
    ],
    // Compulsory company registration (job-portal parity): off = optional, on = a company
    // without a record is held at the registration step. Same grammar and arming path.
    [
      "COMPANY_PROFILE_GATE_ROLLOUT",
      /COMPANY_PROFILE_GATE_ROLLOUT:\s*\$\{\{\s*vars\.COMPANY_PROFILE_GATE_ROLLOUT\s*\}\}/,
      /envs:[^\n]*\bCOMPANY_PROFILE_GATE_ROLLOUT\b/,
    ],
    // #2751 items 1-3 — the posting choice record (its bridge was missing until #2751 items 4-13).
    [
      "POSTING_CHOICE_ROLLOUT",
      /POSTING_CHOICE_ROLLOUT:\s*\$\{\{\s*vars\.POSTING_CHOICE_ROLLOUT\s*\}\}/,
      /envs:[^\n]*\bPOSTING_CHOICE_ROLLOUT\b/,
    ],
    // #3227 — online interviews (Google Meet) with Campus students: the switch and the Campus
    // Google service account (three Secrets), the Meet access type and the calendar switch.
    [
      "ONLINE_INTERVIEWS_ROLLOUT",
      /ONLINE_INTERVIEWS_ROLLOUT:\s*\$\{\{\s*vars\.ONLINE_INTERVIEWS_ROLLOUT\s*\}\}/,
      /envs:[^\n]*\bONLINE_INTERVIEWS_ROLLOUT\b/,
    ],
    [
      "GOOGLE_CLIENT_EMAIL",
      /GOOGLE_CLIENT_EMAIL:\s*\$\{\{\s*secrets\.GOOGLE_CLIENT_EMAIL\s*\}\}/,
      /envs:[^\n]*\bGOOGLE_CLIENT_EMAIL\b/,
    ],
    [
      "GOOGLE_PRIVATE_KEY",
      /GOOGLE_PRIVATE_KEY:\s*\$\{\{\s*secrets\.GOOGLE_PRIVATE_KEY\s*\}\}/,
      /envs:[^\n]*\bGOOGLE_PRIVATE_KEY\b/,
    ],
    [
      "GOOGLE_WORKSPACE_ORGANIZER_EMAIL",
      /GOOGLE_WORKSPACE_ORGANIZER_EMAIL:\s*\$\{\{\s*secrets\.GOOGLE_WORKSPACE_ORGANIZER_EMAIL\s*\}\}/,
      /envs:[^\n]*\bGOOGLE_WORKSPACE_ORGANIZER_EMAIL\b/,
    ],
    [
      "GOOGLE_MEET_ACCESS_TYPE",
      /GOOGLE_MEET_ACCESS_TYPE:\s*\$\{\{\s*vars\.GOOGLE_MEET_ACCESS_TYPE\s*\}\}/,
      /envs:[^\n]*\bGOOGLE_MEET_ACCESS_TYPE\b/,
    ],
    [
      "ONLINE_INTERVIEW_CALENDAR_SYNC",
      /ONLINE_INTERVIEW_CALENDAR_SYNC:\s*\$\{\{\s*vars\.ONLINE_INTERVIEW_CALENDAR_SYNC\s*\}\}/,
      /envs:[^\n]*\bONLINE_INTERVIEW_CALENDAR_SYNC\b/,
    ],
    // #2751 items 4-13 — Managed Hiring, company by company.
    [
      "MANAGED_HIRING_ROLLOUT",
      /MANAGED_HIRING_ROLLOUT:\s*\$\{\{\s*vars\.MANAGED_HIRING_ROLLOUT\s*\}\}/,
      /envs:[^\n]*\bMANAGED_HIRING_ROLLOUT\b/,
    ],
    // #2509 — the per-IP hourly cap on public payer auth. A plain tuning number, not a
    // secret in the confidentiality sense, but bridged through `secrets.*` like the other
    // numbers so a deploy does not depend on the box's shell state; absent, compose holds
    // it at the zod default (20) — byte-identical to today.
    [
      "PAYER_AUTH_MAX_PER_IP_PER_HOUR",
      /PAYER_AUTH_MAX_PER_IP_PER_HOUR:\s*\$\{\{\s*secrets\.PAYER_AUTH_MAX_PER_IP_PER_HOUR\s*\}\}/,
      /envs:[^\n]*\bPAYER_AUTH_MAX_PER_IP_PER_HOUR\b/,
    ],
  ])("%s is bridged from the environment's secrets", (_name, fromSecrets, inEnvs) => {
    expect(DEPLOY).toMatch(fromSecrets);
    // …and reaches the container: drone-ssh only exports what `envs:` lists, so a job-level
    // `env:` entry alone is invisible on the box. This is the exact defect #798 was.
    expect(DEPLOY).toMatch(inEnvs);
  });

  it("REFERRAL_SHORT_LINK_BASE is NOT bridged — a redirect destination is topology, not a secret", () => {
    // #1800. The BACKEND_API_URL rule: bridging it would let one repository setting re-point every
    // `/r/` redirect at an arbitrary host. It changes in a reviewed diff to the compose file.
    const bridged = uncommented(DEPLOY);
    expect(bridged).not.toMatch(/REFERRAL_SHORT_LINK_BASE:\s*\$\{\{/);
    expect(bridged).not.toMatch(/envs:[^\n]*\bREFERRAL_SHORT_LINK_BASE\b/);
  });

  it("AI_REAL_CALL_TASKS is NOT bridged — no GitHub secret can widen the real-call surface", () => {
    // The load-bearing absence. `AI_ENABLE_REAL_CALLS=true` arms only the tasks named in this
    // list; bridging it would let a GitHub secret add `skill_embedding` with no code review.
    //
    // Asserted against the two BRIDGE mechanisms rather than the bare name, because the job's
    // own comments discuss this variable at length — and a guard that forbids mentioning the
    // thing it protects would be deleted the first time someone documented it properly.
    const bridged = uncommented(DEPLOY);
    expect(bridged).not.toMatch(/AI_REAL_CALL_TASKS:\s*\$\{\{/);
    expect(bridged).not.toMatch(/envs:[^\n]*\bAI_REAL_CALL_TASKS\b/);
  });

  it("AI_REAL_CALL_TASKS_DENY is NOT bridged either — real-call scope stays a box decision", () => {
    // Audit fix F1. The deny list can only narrow the surface, so bridging it would be less
    // dangerous than bridging the allowlist — but it is the same scope decision, and splitting
    // one decision across two arming paths is how a half-flip happens.
    const bridged = uncommented(DEPLOY);
    expect(bridged).not.toMatch(/AI_REAL_CALL_TASKS_DENY:\s*\$\{\{/);
    expect(bridged).not.toMatch(/envs:[^\n]*\bAI_REAL_CALL_TASKS_DENY\b/);
  });

  it.each([
    ["DOMAIN_MATCH_ENABLED", "false"],
    ["SKILL_CANONICALIZE_ENABLED", "false"],
    ["AI_REAL_CALL_TASKS", "profiling_chat_turn"],
    ["WORK_HISTORY_POLISH_ENABLED", "false"],
    ["RESUME_AUTOFILL_ENABLED", "false"],
    // Fix Q10 — false is today's form: a typed tenure resolves no experience gate.
    ["FORM_TYPED_TENURE_DERIVE_ENABLED", "false"],
    // Audit fix F4 — false is today's behaviour: the option-map call runs as before.
    ["RESUME_OPTION_MAP_REQUIRES_AUTOFILL", "false"],
    ["CHAT_GENERAL_ROAD_ENABLED", "false"],
    // Fix Q2 — false is today's interview and extraction: nothing flagged, skipped or guarded.
    ["PROFILE_EXTRACT_SKIP_CHAT_TURNS_ENABLED", "false"],
    ["CHAT_SIDE_MESSAGE_CITY_GUARD_ENABLED", "false"],
    ["CHAT_TURN_UNDERSTANDING_ENABLED", "false"],
    // Fix A-14 — box-side only (no bridge), like its deletion neighbours; false is today: delete,
    // then emit.
    ["ACCOUNT_DELETION_EVENT_IN_TX", "false"],
    // Fix F3 — false is today's interview: the Haan turn calls the model.
    ["CHAT_TRADE_OFFER_BEFORE_MODEL_ENABLED", "false"],
    ["CHAT_IDENTITY_INTAKE_ENABLED", "false"],
    // ADR-0051 — the kill switch's absent value is false, which keeps the free chat ON.
    ["CHAT_FREE_CHAT_DISABLED", "false"],
    ["RESUME_SKINS_ENABLED", "false"],
    ["RESUME_QR_SCAN_ENABLED", "false"],
    // ADR-0046 — the companion v2 phase gates, all five off by default; TD146 (WP6) adds the
    // route-precedence switch, also off by default (v1 byte-for-byte).
    ["CHAT_COMPANION_V2_ENABLED", "false"],
    ["CHAT_COMPANION_V2_EDIT_ENABLED", "false"],
    ["CHAT_COMPANION_V2_NEW_RESUME_ENABLED", "false"],
    ["CHAT_COMPANION_V2_FALTU_ENABLED", "false"],
    ["CHAT_COMPANION_V2_CAREER_ENABLED", "false"],
    ["CHAT_COMPANION_V2_ROUTE_PRECEDENCE_ENABLED", "false"],
    // ADR-0047 — off is the masked prompt path exactly. Declared on BOTH services; the
    // per-service assertion is ai-raw-pii-flag-compose.guard.test.ts.
    ["AI_RAW_PII_ENABLED", "false"],
    // ADR-0036 §8 (#1904) — off is the legacy feed / apply / candidate source exactly.
    ["MATCH_V1_ENABLED", "false"],
    // #1823 / ADR-0049 — off is today's legacy feed and apply/skip, byte for byte.
    ["FEED_POSTINGS_UNION_ENABLED", "false"],
    // ADR-0050 — off is the kill switch (twins paused); none exist until it is armed.
    ["AGENCY_TWIN_SYNC_ENABLED", "false"],
    // Owner ruling 2026-10-07; ON by default since #2737 — the saved board writes and filters
    // without a client opt-in. The secret still kills it (`false`) with no code change.
    ["PAYER_APPLICANT_STAGES_ENABLED", "true"],
    // ADR-0061 — off is today's applicant list: the v1.0 ORDER BY, no level read, levelFit null.
    ["LEVEL_NEEDED_SORT_ENABLED", "false"],
    // #2753 item 12 — off is a 404 on GET /referrals/helper that reads nothing.
    ["REFERRAL_HELPER_NAME_ENABLED", "false"],
    // #2753 item 3 — off is today's availability options; writes accept both sets either way.
    ["AVAILABILITY_ANSWERS_V2_ENABLED", "false"],
    // #2753 — off is today: nothing reads or writes worker_activity, no `notRecentlyActive`.
    ["WORKER_ACTIVITY_ENABLED", "false"],
    // #2753 item 6 — off is today: the worker routes 404 and nothing reads worker_search_exits.
    ["SEARCH_EXIT_ENABLED", "false"],
    // #2753 item 2 — off is today's derivation: a form worker's skills read 0 months, no extra read.
    ["FORM_TENURE_MONTHS_ENABLED", "false"],
    // #2753 item 9 — off is today's API: nothing reads or writes `hires`; GET /admin/hires 404s.
    ["HIRE_RECORDS_ENABLED", "false"],
    // #2753 item 11 — off is no pay-on-joining route at all (a 404 before any query); 70 is the
    // pilot's partner share, copied onto each hire when it is recorded.
    ["PAY_ON_JOINING_RECORDS_ENABLED", "false"],
    ["POJ_PARTNER_SHARE_PERCENT", "70"],
    // #2753 item 10 — off is today's API: both follow-up routes 404; nothing names unlock_outcomes.
    ["UNLOCK_FOLLOWUP_ENABLED", "false"],
    // #2753 item 10 — the zod default: the follow-up is due 7 days after the grant.
    ["UNLOCK_FOLLOWUP_AFTER_DAYS", "7"],
    // #2753 item 5 — off is today's API: both still-looking routes 404, the sweep reads nothing,
    // and the prompt never pushes; 30 is "check every 30 days".
    ["STILL_LOOKING_CHECK_ENABLED", "false"],
    ["STILL_LOOKING_PUSH_ENABLED", "false"],
    ["STILL_LOOKING_EVERY_DAYS", "30"],
    // #2755 — off is no numbers route at all: a neutral 404 before any query.
    ["ADMIN_NUMBERS_ENABLED", "false"],
    // #2956 — off is no admin audience route at all: a neutral 404 before any query.
    ["ADMIN_JOB_AUDIENCE_ENABLED", "false"],
    // #2774 — off is today: the nightly balance audit's tick returns at once without a query.
    ["CREDIT_BALANCE_AUDIT_ENABLED", "false"],
    // #2773 — off is today: the nightly reconciliation's tick returns at once without a call.
    ["RAZORPAY_RECONCILE_ENABLED", "false"],
    // #2890 — off is today: the flow check's tick returns at once and both routes 404. Empty
    // thresholds are every default (the api reads "" as no override).
    ["FLOW_CHECK_ENABLED", "false"],
    ["FLOW_CHECK_THRESHOLDS", ""],
    // #2778 — off is today: nothing names rvm_waiver_end_dates, every waiver runs until cleared.
    ["RVM_WAIVER_END_DATES_ENABLED", "false"],
    // #2967 — off is today: the synthetic run's tick returns at once and its route 404s.
    ["FLOW_SYNTHETIC_RUN_ENABLED", "false"],
    // #2755 part B — the zod default: a week freezes 3 days after it ends.
    ["NUMBERS_FREEZE_AFTER_DAYS", "3"],
    // #2887 — off is today: nothing names the student-move tables, /admin/students/* is a 404.
    ["STUDENT_MOVE_ENABLED", "false"],
    // #3125 — off is today: the /student-move/consent routes are a 404, nothing names the table.
    ["STUDENT_MOVE_CONSENT_ENABLED", "false"],
    // #3127 — off is today: the outside-candidate consent text is a 404, external lines are held.
    ["CAMPUS_CANDIDATE_MOVE_ENABLED", "false"],
    // #3125 item 4 — off is today: the student-résumé sweep queues nothing.
    ["STUDENT_RESUME_IMPORT_ENABLED", "false"],
    // #3119 item 5 — off is today: every disclosure is the BadaBhai résumé, Campus is never called.
    ["CAMPUS_RESUME_LINK_ENABLED", "false"],
    // #3240 — off is today: every Campus SSO route 404s and no admin session is Campus-born.
    ["CAMPUS_ADMIN_SSO_ENABLED", "false"],
    // #3285 — off is today: no publish reads the company approval and no read hides a job.
    ["COMPANY_APPROVAL_GATE_ENABLED", "false"],
    // #2739 — off is today: both /admin/ai-traces routes are a neutral 404 for every role.
    ["ADMIN_AI_TRACE_READ_ENABLED", "false"],
    // #2770 — off is today: the dead-letter list and the replay are a neutral 404 for every role.
    ["ADMIN_OUTBOUND_SIGNALS_ENABLED", "false"],
    // #2752 — off is no Campus route at all: a neutral 404 before any token, address or audit.
    ["CAMPUS_LINK_ENABLED", "false"],
    // ADR-0053 — off keys every payer read to the login: the pre-ADR behaviour, byte for byte.
    ["PAYER_ORG_TENANCY_MODE", "off"],
    // #2746 — off accepts no new field and mounts no new route; stored audience and review state
    // are honoured whatever the switch says (a switch gates capabilities, never restrictions).
    ["JOB_AUDIENCE_ROLLOUT", "off"],
    ["CAMPUS_DRIVE_REQUESTS_ROLLOUT", "off"],
    // #2768 — the zod default: 3 open drive requests per company until the secret says otherwise.
    ["CAMPUS_DRIVE_MAX_OPEN_REQUESTS", "3"],
    // #2820 — off is today's apps: every display preference answers `light` and nothing is saved.
    ["THEME_ROLLOUT", "off"],
    // #2749 item 10 — off is today's credit routes: free mock packs and the ops grant open, the
    // real checkout closed (it also needs PAYMENTS_ENABLE_REAL); no extra read on any of them.
    ["CREDIT_CHECKOUT_ROLLOUT", "off"],
    // #2749 item 11 — false keeps plans, boosts, capacity, top-ups, offers and coupons on sale.
    ["RETIRED_PRODUCTS_OFF_SALE", "false"],
    // PL-K24 (P-01) and DV-04 — CLOSED when the variable is absent: no free packs, no sign-up
    // credits. Only an explicit false opens them.
    ["FREE_CREDIT_PACKS_OFF", "true"],
    ["SIGNUP_FREE_CREDITS_OFF", "true"],
    // #2749 part 5b — false is today's mock credits: the real checkout 404s, the free packs open.
    ["PAYMENTS_ENABLE_REAL", "false"],
    // #3178 — false is today's mock mailer: no invite email leaves, and the inviter is told so.
    ["MEMBER_INVITES_ENABLE_REAL", "false"],
    // #2509 — the zod default: 20/hour/IP until the secret (or a box export) says otherwise.
    ["PAYER_AUTH_MAX_PER_IP_PER_HOUR", "20"],
    // #1800 — not a flag but the resolver's redirect destination: the origin serving payer-web's
    // `/i/<code>`. Undeclared, the stale config default (app.badabhai.in, no `/i/`) won.
    ["REFERRAL_SHORT_LINK_BASE", "https://payer.52-66-102-53.sslip.io"],
  ])(
    "docker-compose.staging.yml defaults %s to %s when the secret is absent or empty",
    (name, fallback) => {
      // `${VAR:-default}` (colon-dash) falls back on empty AS WELL AS unset. `${VAR-default}`
      // would let a secret that exists but is blank through as an empty string — which for a
      // boolean flag is a different value than "false" in some parsers, and is exactly the kind
      // of difference nobody notices until a gate is open in production.
      expect(STAGING_COMPOSE).toContain(`${name}: \${${name}:-${fallback}}`);
    },
  );
});

/**
 * The `environment:` keys one compose service declares, comment-free.
 *
 * Bounded to the NEXT top-level service on purpose: an unbounded slice runs to end-of-file and
 * silently collects every LATER service's keys, which is how the first draft of this file came
 * to assert a five-key ai-service block that does not exist.
 */
function envKeysOf(service: string): string[] {
  const start = STAGING_COMPOSE.indexOf(`\n  ${service}:`);
  const rest = STAGING_COMPOSE.slice(start + 3);
  const next = rest.search(/\n {2}[a-z0-9_-]+:\n/);
  const block = next === -1 ? rest : rest.slice(0, next);
  return [...uncommented(block).matchAll(/^ {6}([A-Z_]+):/gm)].map((m) => m[1]!);
}

describe("the FORK-B-1 skill seam — bridged, and inert until a secret exists", () => {
  // INVERTED 2026-08-27, and the inversion is the point. Yesterday this block asserted these
  // two were NOT bridged, and recorded WHY: SKILLS_INTERNAL_TOKEN was one of 14 string secrets
  // that could not be bridged because a `${VAR:-}` pass-through sets the variable to the EMPTY
  // STRING, and a bare `.optional()` REJECTS "" — crashing every api boot on the box.
  //
  // #858 removed the blocker rather than routing around it: both tokens are `optionalSecret()`
  // in packages/config/src/server.ts, and the ai-service applies the same rule in
  // `_empty_secret_means_unset`. So "" now reads as UNSET on both sides and the bridge is safe.
  //
  // WHAT THIS DOES NOT DO. Bridging the seam does not enable canonicalization. That is
  // SKILL_CANONICALIZE_ENABLED, asserted false-by-default above and unchanged here. Wiring the
  // store makes canonicalization POSSIBLE, not ACTIVE — and the two must stay independent,
  // which is exactly what the ai-service's own matrix test pins.
  const aiServiceEnvKeys = (): string[] => envKeysOf("ai-service");
  const apiEnvKeys = (): string[] => envKeysOf("api");

  it.each([
    [
      "SKILLS_INTERNAL_TOKEN",
      /SKILLS_INTERNAL_TOKEN:\s*\$\{\{\s*secrets\.SKILLS_INTERNAL_TOKEN\s*\}\}/,
      /envs:[^\n]*\bSKILLS_INTERNAL_TOKEN\b/,
    ],
    [
      "AI_INTERNAL_TOKEN",
      /AI_INTERNAL_TOKEN:\s*\$\{\{\s*secrets\.AI_INTERNAL_TOKEN\s*\}\}/,
      /envs:[^\n]*\bAI_INTERNAL_TOKEN\b/,
    ],
  ])("%s is bridged through BOTH hops", (_name, fromSecrets, inEnvs) => {
    // Both, because either alone is inert: a job-level `env:` entry that drone-ssh does not
    // export is invisible on the box. That is precisely what #798 was.
    expect(DEPLOY).toMatch(fromSecrets);
    expect(DEPLOY).toMatch(inEnvs);
  });

  it("BACKEND_API_URL is NOT bridged from a secret — it is topology, not a credential", () => {
    // The compose default names the api over the compose network. Bridging it from a GitHub
    // secret would let one repository setting silently re-point the seam at an arbitrary host,
    // which is a bigger permission than the value deserves.
    const bridged = uncommented(DEPLOY);
    expect(bridged).not.toMatch(/BACKEND_API_URL:\s*\$\{\{/);
    expect(bridged).not.toMatch(/envs:[^\n]*\bBACKEND_API_URL\b/);
  });

  it("the ai-service receives all three, so the store can be configured at all", () => {
    const keys = aiServiceEnvKeys();
    expect(keys).toContain("BACKEND_API_URL");
    expect(keys).toContain("SKILLS_INTERNAL_TOKEN");
    expect(keys).toContain("AI_INTERNAL_TOKEN");
  });

  it("the api receives BOTH ends of the two service-to-service tokens", () => {
    // The seam has two directions and they are different secrets:
    //   api  --x-skills-internal-token-->  api's own SkillsInternalGuard  (ai-service calls in)
    //   api  --x-ai-internal-token------>  ai-service's TD67 middleware   (api calls out)
    // Wiring one without the other yields a half-open topology where one direction 401s.
    const keys = apiEnvKeys();
    expect(keys).toContain("SKILLS_INTERNAL_TOKEN");
    expect(keys).toContain("AI_INTERNAL_TOKEN");
  });

  it.each([["SKILLS_INTERNAL_TOKEN"], ["AI_INTERNAL_TOKEN"], ["BACKEND_API_URL"]])(
    "%s uses the empty-tolerant `${VAR:-...}` form, never `${VAR:?}`",
    (name) => {
      // `:-` substitutes on empty AS WELL AS unset, which is the whole reason an absent secret
      // is survivable. `:?` would make an unset secret a hard compose failure and turn "the seam
      // is not armed yet" into "the box will not start".
      const pattern = `\${${name}:-`;
      expect(STAGING_COMPOSE).toContain(pattern);
      expect(STAGING_COMPOSE).not.toContain(`\${${name}:?`);
    },
  );

  it("an ABSENT secret must not become a REQUIRED empty string — the #858 property itself", () => {
    // The assertion that would have caught the original blocker. A `${VAR:-}` pass-through
    // hands the schema "", so every bridged secret here has to be empty-tolerant. A bare
    // `.optional()` is not: it accepts `undefined` and rejects "".
    const SERVER = readFileSync(join(ROOT, "packages", "config", "src", "server.ts"), "utf8");
    expect(SERVER).toMatch(/SKILLS_INTERNAL_TOKEN:\s*optionalSecret\(/);
    expect(SERVER).toMatch(/AI_INTERNAL_TOKEN:\s*optionalSecret\(/);
    // ...and the helper still only reclassifies the empty string, so a malformed non-empty
    // value is rejected exactly as before.
    expect(SERVER).toContain('z.preprocess((v) => (v === "" ? undefined : v), schema.optional())');
  });

  it("the flag is STILL present and STILL false-by-default — wiring the store armed nothing", () => {
    expect(aiServiceEnvKeys()).toContain("SKILL_CANONICALIZE_ENABLED");
    expect(STAGING_COMPOSE).toContain(
      "SKILL_CANONICALIZE_ENABLED: ${SKILL_CANONICALIZE_ENABLED:-false}",
    );
  });

  it("the api-side guard still fails CLOSED when the token is unset", () => {
    const guard = readFileSync(
      join(ROOT, "apps", "api", "src", "skills", "skills-internal.guard.ts"),
      "utf8",
    );
    // No fallback to INTERNAL_SERVICE_TOKEN and no "allow when unconfigured" branch: absent
    // configuration must DENY, never degrade to open. Bridging the variable did not touch this.
    expect(guard).toMatch(/if \(!expected\) \{/);
    expect(guard).toMatch(
      /throw new UnauthorizedException\("skills internal auth is not configured"\)/,
    );
    expect(guard).not.toMatch(/config\.INTERNAL_SERVICE_TOKEN/);
  });
});

describe("#2749 part 5b — the Razorpay secrets: bridged, and inert until real payments are armed", () => {
  // The same #858 recipe as the FORK-B-1 seam above, applied to money: the schema became
  // `optionalSecret()` FIRST, so the `${VAR:-}` pass-through of an unset secret reads as unset
  // instead of failing the parse, and only then were the secrets bridged. PAYMENTS_ENABLE_REAL
  // (in the flag table above) stays the master gate; these three are inert while it is false.
  const SERVER = readFileSync(join(ROOT, "packages", "config", "src", "server.ts"), "utf8");

  it.each([
    [
      "PAYMENTS_PROVIDER_KEY",
      /PAYMENTS_PROVIDER_KEY:\s*\$\{\{\s*secrets\.PAYMENTS_PROVIDER_KEY\s*\}\}/,
      /envs:[^\n]*\bPAYMENTS_PROVIDER_KEY\b/,
      /PAYMENTS_PROVIDER_KEY:\s*optionalSecret\(/,
    ],
    [
      "PAYMENTS_PROVIDER_SECRET",
      /PAYMENTS_PROVIDER_SECRET:\s*\$\{\{\s*secrets\.PAYMENTS_PROVIDER_SECRET\s*\}\}/,
      /envs:[^\n]*\bPAYMENTS_PROVIDER_SECRET\b/,
      /PAYMENTS_PROVIDER_SECRET:\s*optionalSecret\(/,
    ],
    [
      "RAZORPAY_WEBHOOK_SECRET",
      /RAZORPAY_WEBHOOK_SECRET:\s*\$\{\{\s*secrets\.RAZORPAY_WEBHOOK_SECRET\s*\}\}/,
      /envs:[^\n]*\bRAZORPAY_WEBHOOK_SECRET\b/,
      /RAZORPAY_WEBHOOK_SECRET:\s*optionalSecret\(/,
    ],
  ])(
    "%s is bridged through BOTH hops, to the api only, empty-tolerant",
    (name, fromSecrets, inEnvs, schema) => {
      // Both hops: a job-level `env:` entry drone-ssh does not export never reaches the box (#798).
      const bridged = uncommented(DEPLOY);
      expect(bridged).toMatch(fromSecrets);
      expect(bridged).toMatch(inEnvs);
      // Declared on the api, falling back to EMPTY (never a committed credential, never `:?`).
      expect(envKeysOf("api")).toContain(name);
      expect(STAGING_COMPOSE).toContain(`${name}: \${${name}:-}`);
      expect(STAGING_COMPOSE).not.toContain(`\${${name}:?`);
      // ...which only boots because the schema reads "" as unset.
      expect(SERVER).toMatch(schema);
      // The api's alone: payer-web takes the key id from the order response.
      for (const service of ["ai-service", "payer-web", "admin-web"]) {
        expect(envKeysOf(service), `${name} on ${service}`).not.toContain(name);
      }
    },
  );

  it("the deploy preflights the set before anything moves", () => {
    // Pinned in detail (and executed) by real-payments-preflight.guard.test.ts; here only that the
    // deploy half of this guard can see it.
    const script = uncommented(DEPLOY);
    expect(script).toContain('case "${PAYMENTS_ENABLE_REAL-}" in');
    expect(script).toMatch(
      /for _name in PAYMENTS_PROVIDER_KEY PAYMENTS_PROVIDER_SECRET RAZORPAY_WEBHOOK_SECRET; do/,
    );
  });
});

describe("#3178 — real team-invite email: the switch and its URL reach the api together", () => {
  // The #858 recipe once more: MEMBER_INVITE_ACCEPT_URL became `optionalSecret()` FIRST, so the
  // `${VAR:-}` pass-through of an unset variable reads as unset, and only then were the pair
  // declared and bridged — together, never the switch alone (#872).
  const SERVER = readFileSync(join(ROOT, "packages", "config", "src", "server.ts"), "utf8");

  it("the URL is empty-tolerant in the schema, declared on the api only, falling back to EMPTY", () => {
    expect(SERVER).toMatch(/MEMBER_INVITE_ACCEPT_URL:\s*optionalSecret\(/);
    expect(STAGING_COMPOSE).toContain("MEMBER_INVITE_ACCEPT_URL: ${MEMBER_INVITE_ACCEPT_URL:-}");
    for (const service of ["ai-service", "payer-web", "admin-web"]) {
      expect(envKeysOf(service), `MEMBER_INVITE_ACCEPT_URL on ${service}`).not.toContain(
        "MEMBER_INVITE_ACCEPT_URL",
      );
    }
  });

  it("the deploy preflights the pair before anything moves", () => {
    // Pinned in detail (and executed) by member-invites-preflight.guard.test.ts.
    expect(uncommented(DEPLOY)).toContain('case "${MEMBER_INVITES_ENABLE_REAL-}" in');
  });
});

describe("R38 — why the compose loopback fix cannot reach the running containers", () => {
  it("the deploy starts the api with --no-deps, so adminer/postgres never start from CD", () => {
    // This is the whole reason R38 has a residual. CD runs `up ... --no-deps api`, so the
    // compose-internal postgres and adminer are never created BY A DEPLOY — which also means
    // a deploy will never RE-create them with the corrected loopback binds. The containers
    // running on the box came from a bare `up -d` and will keep their 0.0.0.0 binds until
    // someone removes them by hand. The base-file fix is a guard against the next bare `up`,
    // not a remedy for the current exposure.
    expect(DEPLOY).toMatch(/--no-deps\s+api/);
  });

  it("the compose overlay still records that a bare `up -d` would start them", () => {
    expect(STAGING_COMPOSE).toMatch(/NEVER run this overlay with a bare `up -d`/);
  });
});

describe("#2542 / TD25 — TRUST_PROXY_HOP_COUNT reaches the api, dormant until the secret exists", () => {
  // The hop count keys EVERY per-IP cap: 0 is the socket peer (one shared bucket behind the host
  // nginx), 1 is the visitor nginx appended. It reaches the container only through all five links
  // the deploy step's own comment lists, and the preflight is the only thing that stops a value
  // the schema WOULD accept (2, 3, ...) from making a client-written X-Forwarded-For entry trusted.
  const BASE_COMPOSE = readFileSync(join(ROOT, "docker-compose.yml"), "utf8");
  const SCRIPT = uncommented(
    readFileSync(join(ROOT, "scripts", "deploy", "staging-deploy.sh"), "utf8"),
  );
  const PASS_THROUGH = "TRUST_PROXY_HOP_COUNT: ${TRUST_PROXY_HOP_COUNT:-0}";
  const field = serverEnvSchema.shape.TRUST_PROXY_HOP_COUNT;

  const preflight =
    /case "\$\{TRUST_PROXY_HOP_COUNT-\}" in\n\s*([^\n)]*)\)\s*;;\n\s*\*\)([\s\S]*?)\n\s*;;\nesac/.exec(
      SCRIPT,
    );

  it("is bridged through BOTH hops — the env: line and the envs: allowlist", () => {
    // Either alone is inert: an `env:` entry drone-ssh does not export never reaches the box.
    const bridged = uncommented(DEPLOY);
    expect(bridged).toMatch(
      /TRUST_PROXY_HOP_COUNT:\s*\$\{\{\s*secrets\.TRUST_PROXY_HOP_COUNT\s*\}\}/,
    );
    expect(bridged).toMatch(/envs:[^\n]*\bTRUST_PROXY_HOP_COUNT\b/);
  });

  it("the PRODUCTION overlay declares it on the api, defaulting to 0, never fail-loud", () => {
    // Declared in the overlay itself rather than inherited from the base file's dev
    // proxy-harness line, so tidying that line away cannot silently disarm production.
    expect(envKeysOf("api")).toContain("TRUST_PROXY_HOP_COUNT");
    expect(STAGING_COMPOSE).toContain(PASS_THROUGH);
    expect(STAGING_COMPOSE).not.toContain("${TRUST_PROXY_HOP_COUNT:?");
  });

  it("the overlay and the base file use the same expression, so the merge changes nothing", () => {
    expect(BASE_COMPOSE).toContain(PASS_THROUGH);
  });

  it("the deploy accepts exactly empty, 0 and 1 — and refuses with an exit", () => {
    expect(preflight, "the TRUST_PROXY_HOP_COUNT case block is missing or reshaped").not.toBeNull();
    const accepted = (preflight?.[1] ?? "")
      .split("|")
      .map((alternative) => alternative.trim().replace(/^"(.*)"$/, "$1"));
    expect([...accepted].sort()).toEqual(["", "0", "1"]);
    const refusal = preflight?.[2] ?? "";
    expect(refusal).toMatch(/echo "::error::TRUST_PROXY_HOP_COUNT must be exactly/);
    expect(refusal).toMatch(/\n\s*exit 1$/);
  });

  it("never echoes the value, only the name", () => {
    expect(preflight?.[2] ?? "").not.toMatch(/\$\{?TRUST_PROXY_HOP_COUNT/);
  });

  it("runs before the first prune, pull or recreate", () => {
    const at = SCRIPT.indexOf('case "${TRUST_PROXY_HOP_COUNT-}" in');
    expect(at).toBeGreaterThan(-1);
    for (const command of ["docker image prune", "$COMPOSE pull", "$COMPOSE up"]) {
      expect(SCRIPT.indexOf(command), `${command} runs before the preflight`).toBeGreaterThan(at);
    }
  });

  it("everything the preflight accepts, the api boots on — and unset is dormant", () => {
    expect(field.parse(undefined)).toBe(0);
    expect(field.parse("")).toBe(0);
    expect(field.parse("0")).toBe(0);
    expect(field.parse("1")).toBe(1);
  });

  it("the schema alone would accept a spoofable 2, which is why the preflight exists", () => {
    // A guard tested only for what it refuses can drift into refusing nothing. This pins the
    // gap the preflight closes: the api would boot on 2 and trust a client-written entry.
    expect(field.safeParse("2").success).toBe(true);
    expect(field.safeParse("abc").success).toBe(false);
  });
});
