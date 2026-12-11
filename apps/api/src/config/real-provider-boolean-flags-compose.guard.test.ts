import { describe, expect, it } from "vitest";
import { STAGING_COMPOSE_PATH, environmentOfFile } from "../common/testing/compose-env";

/**
 * 12 REAL-PROVIDER/FEATURE BOOLEAN GATES, MADE REACHABLE FROM THE BOX (BL-22).
 *
 * THE SAME FAILURE CLASS AS `resume-render-compose.guard.test.ts` / `real-call-posture-compose.
 * guard.test.ts` / `email-compose.guard.test.ts` — generalized into one guard covering every
 * remaining `booleanFromString` flag a forensic audit (docs/audit/22_REMEDIATION_BACKLOG.md
 * BL-22) found undeclared in this file: `PAYMENTS_ENABLE_REAL`, `MESSAGING_ENABLE_REAL`,
 * `PUSH_ENABLE_REAL`, `AGENCY_PAYOUTS_ENABLED`, `MATCH_V1_ENABLED`,
 * `CAPACITY_ENFORCEMENT_ENABLED`, `PACE_ENABLED`, `TEST_LOGIN_ENABLED`,
 * `PAYER_TEST_LOGIN_ENABLED`, `AUTH_ROLLING_TIERS_ENABLED`, `AI_JOBS_RETENTION_DELETE_ENABLED`,
 * and the api-side `AI_ENABLE_REAL_CALLS` (the `GET /health` `ai_posture` observability copy —
 * see the compose file's own comment for how it differs from the ai-service flag the OTHER
 * guard file already covers). None of these were a live incident (all correctly read
 * `false` before this file existed, same as after), but an undeclared name has no path from the
 * box into the container regardless: exporting one on staging and re-deploying would have
 * silently changed nothing, exactly as #793/#794/#798/#813 each did before their own line
 * landed.
 *
 * WHY ONE GUARD, NOT 12. Every name here shares the identical shape (`booleanFromString`,
 * schema default `false`, no owner-ratified reason to commit a `true` default) and the identical
 * risk (a literal beating the box, an undeclared name having no path in) — the per-flag guards
 * this file's siblings use exist because THOSE flags each carry a flag-specific direction
 * decision (R30 for AI_ENABLE_REAL_CALLS's ai-service copy, storage-dependency for
 * RESUME_RENDER_ENABLED) worth its own describe block. These 12 don't; one parameterized
 * assertion covers the actual regression risk without 12 near-identical files.
 *
 * MEMBER_INVITES_ENABLE_REAL WAS HERE ORIGINALLY (13, not 12) AND WAS CUT BACK OUT BY #872. It
 * is `booleanFromString`-typed same as the rest, so "undeclared is always safe to wire" held for
 * every OTHER box — but the Lightsail staging box already carried a stale
 * `MEMBER_INVITES_ENABLE_REAL=true` in its persistent shell/.env (ADR-0027 B5.4 manual-testing
 * leftover), silently inert until this line gave it a path in. The moment it did,
 * `assertMemberInvitesConfig` correctly fail-closed the boot on the missing
 * `MEMBER_INVITE_ACCEPT_URL` companion, and every deploy crash-looped from 6896cde5 (#859)
 * onward. It moved to `DEFERRED_UNTIL_COMPANION_ENV` below, undeclared, same as pre-#859 — see
 * `docker-compose.staging.yml`'s own #872 comment for the full incident and the two ways to
 * re-wire it safely.
 *
 * WHAT THIS DELIBERATELY DOES NOT COVER. 14 STRING-SECRET SIBLINGS the same audit found
 * (`PAYMENTS_PROVIDER_KEY`/`SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `WHATSAPP_API_KEY`/
 * `PHONE_NUMBER_ID`, `FCM_SERVICE_ACCOUNT_B64`/`PROJECT_ID`, `MEMBER_INVITE_ACCEPT_URL`,
 * `TEST_LOGIN_TOKEN`, `PAYER_TEST_LOGIN_TOKEN`, `SKILLS_INTERNAL_TOKEN`, `GEMINI_FLASH_API_KEY`,
 * `ANTHROPIC_API_KEY`, `LITELLM_API_KEY`) are EVERY ONE a bare `.optional()` /
 * `.min(1).optional()` in the schema, not the `optionalSecret()` helper that treats an empty
 * string as unset — so a `${VAR:-}` pass-through for any of them would declare-empty it the
 * moment this file merged, which `.optional()` REJECTS (only `undefined` passes, not `""`),
 * crashing every boot on this box. This guard asserts they STAY absent, so nobody "generalizes"
 * this pattern onto them by copying a line from below without reading this comment (#858 tracks
 * wiring them properly, schema-first).
 *
 * FOUR HAVE GRADUATED, each schema-first: SKILLS_INTERNAL_TOKEN (#858) and, in #2749 part 5b, the
 * three Razorpay values (PAYMENTS_PROVIDER_KEY, PAYMENTS_PROVIDER_SECRET, RAZORPAY_WEBHOOK_SECRET),
 * now `optionalSecret()` and declared `${NAME:-}` on the api — and ONLY the api. #3178 graduated a
 * fifth, MEMBER_INVITE_ACCEPT_URL, together with MEMBER_INVITES_ENABLE_REAL (see
 * WIRED_WITH_COMPANION). The other 9 stay deferred.
 */

/** The `${VAR:-default}` form: a committed default the BOX can still override, both ways. */
function overridableDefault(name: string, value: string): string {
  return `\${${name}:-${value}}`;
}

const BOOLEAN_FLAGS = [
  "PAYMENTS_ENABLE_REAL",
  "MESSAGING_ENABLE_REAL",
  "PUSH_ENABLE_REAL",
  "AGENCY_PAYOUTS_ENABLED",
  "MATCH_V1_ENABLED",
  "CAPACITY_ENFORCEMENT_ENABLED",
  "PACE_ENABLED",
  "TEST_LOGIN_ENABLED",
  "PAYER_TEST_LOGIN_ENABLED",
  "AUTH_ROLLING_TIERS_ENABLED",
  "AI_JOBS_RETENTION_DELETE_ENABLED",
  "AI_ENABLE_REAL_CALLS",
] as const;

/**
 * MEMBER_INVITES_ENABLE_REAL specifically — booleanFromString same as BOOLEAN_FLAGS above, but
 * NOT safe to wire ALONE. See #872 / the file header note / docker-compose.staging.yml's own
 * comment: the Lightsail box carried a stale `=true` for this name, and wiring it without its
 * MEMBER_INVITE_ACCEPT_URL companion crash-looped every deploy.
 *
 * #3178 WIRED THE PAIR, in the order this file enforces: MEMBER_INVITE_ACCEPT_URL became
 * `optionalSecret()` first (GRADUATED_SECRETS below), then both were declared together AND bridged
 * from the production variables (ci.yml `env:` + `envs:`), so the deploy exports "" for an unset
 * variable and the box's stale value no longer survives a deploy; armed without the URL,
 * staging-deploy.sh refuses before a container moves (member-invites-preflight.guard.test.ts).
 */
const WIRED_WITH_COMPANION = [
  { name: "MEMBER_INVITES_ENABLE_REAL", companion: "MEMBER_INVITE_ACCEPT_URL" },
] as const;

/** Deliberately NOT wired here — see the file header's "WHAT THIS DELIBERATELY DOES NOT COVER". */
const DEFERRED_STRING_SECRETS = [
  // PAYMENTS_PROVIDER_KEY, PAYMENTS_PROVIDER_SECRET and RAZORPAY_WEBHOOK_SECRET GRADUATED in
  // #2749 part 5b (`optionalSecret()` first, then the pass-through) — see GRADUATED_SECRETS.
  "WHATSAPP_API_KEY",
  "WHATSAPP_PHONE_NUMBER_ID",
  "FCM_SERVICE_ACCOUNT_B64",
  "FCM_PROJECT_ID",
  // MEMBER_INVITE_ACCEPT_URL GRADUATED in #3178 (`optionalSecret()` first, then the pass-through
  // beside MEMBER_INVITES_ENABLE_REAL) — see GRADUATED_SECRETS.
  "TEST_LOGIN_TOKEN",
  "PAYER_TEST_LOGIN_TOKEN",
  // SKILLS_INTERNAL_TOKEN GRADUATED FROM THIS LIST on 2026-08-27 (#858) — it is the one entry
  // that has been converted to `optionalSecret()`, so its `${VAR:-}` pass-through is now safe
  // and it is declared in the api block. See `THE ONE THAT GRADUATED` below. The remaining 13
  // are unchanged and still deferred: each needs the same schema change first, not a
  // mechanical batch.
  "GEMINI_FLASH_API_KEY",
  "ANTHROPIC_API_KEY",
  "LITELLM_API_KEY",
] as const;

/**
 * The string secrets that have been converted to `optionalSecret()` and THEN declared as `${VAR:-}`
 * pass-throughs on the api — in that order, which is the rule this file enforces.
 */
const GRADUATED_SECRETS = [
  "SKILLS_INTERNAL_TOKEN",
  "AI_INTERNAL_TOKEN",
  // #2749 part 5b — the Razorpay credential set, bridged from the `production` environment.
  "PAYMENTS_PROVIDER_KEY",
  "PAYMENTS_PROVIDER_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
  // #3178 — the team-invite accept page's URL, wired beside its switch (WIRED_WITH_COMPANION).
  "MEMBER_INVITE_ACCEPT_URL",
] as const;

/** The three Razorpay secrets: the api's alone, never declared on any other service. */
const RAZORPAY_SECRETS = [
  "PAYMENTS_PROVIDER_KEY",
  "PAYMENTS_PROVIDER_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
] as const;

describe("docker-compose.staging.yml — the 12 real-provider/feature boolean gates (BL-22)", () => {
  const api = environmentOfFile(STAGING_COMPOSE_PATH, "api");

  it("parses the api environment (guards the parser itself, not the rule)", () => {
    // Without this, a parser that silently found nothing would make every assertion below pass
    // vacuously and this guard would report green while asserting nothing at all.
    expect(api.get("NODE_ENV")).toBe("production");
    expect(api.get("AI_SERVICE_URL")).toBe("http://ai-service:8000");
  });

  it.each(BOOLEAN_FLAGS)("%s is declared, a substitution, defaulting OFF", (name) => {
    // Declared: an undeclared name has no path into the container regardless of the box's
    // shell/.env (the #794/#798/#813 failure class).
    expect(api.has(name), `${name} missing from the api service — the box cannot set it`).toBe(
      true,
    );
    // A substitution, never a literal: a literal `"false"` OR `"true"` beats the box in both
    // directions — it would re-break arming AND remove the emergency off switch.
    expect(api.get(name), `${name} must stay overridable from the box`).toBe(
      overridableDefault(name, "false"),
    );
    // `:-`, not `-`: the deploy's secrets bridge exports an unset GitHub secret as `""`, and
    // `booleanFromString` needs the fallback to fire on that, not hand the app an empty string.
    expect(api.get(name)).toContain(":-");
  });

  it("TEST_LOGIN_ENABLED reachable does NOT arm the seam without its token", () => {
    // apps/api/src/auth/test-login.guard.ts checks the flag first but then requires
    // TEST_LOGIN_TOKEN >= 32 chars before accepting anything (TD67 — never arm vacuously).
    // The token is one of the 14 deferred secrets: staying undeclared here means a box that
    // exports only TEST_LOGIN_ENABLED=true still gets the same neutral 404 as today.
    expect(api.has("TEST_LOGIN_TOKEN")).toBe(false);
  });

  it("PAYER_TEST_LOGIN_ENABLED reachable does NOT arm the seam without its token", () => {
    // Same shape, apps/api/src/payers/payer-test-login.guard.ts.
    expect(api.has("PAYER_TEST_LOGIN_TOKEN")).toBe(false);
  });

  it.each(WIRED_WITH_COMPANION)(
    "$name is declared only TOGETHER with $companion, defaulting OFF (#872, #3178)",
    ({ name, companion }) => {
      // The pair, never the flag alone: the flag without its companion crash-looped boot (#872).
      expect(api.has(name), `${name} must be declared on the api`).toBe(true);
      expect(
        api.has(companion),
        `${name} is declared without ${companion} — the #872 crash-loop`,
      ).toBe(true);
      expect(api.get(name)).toBe(overridableDefault(name, "false"));
      expect(api.get(companion)).toBe(`\${${companion}:-}`);
    },
  );

  it.each(GRADUATED_SECRETS)(
    "THE ONES THAT GRADUATED: %s is declared, because its schema was converted first",
    (name) => {
      // The ORDER is the rule this file enforces, and it was followed: the schema became
      // `optionalSecret()` in packages/config/src/server.ts, and only then was the
      // pass-through added here. Declaring it first is what would have crashed the box.
      expect(
        api.has(name),
        `${name} must be declared now that its schema uses optionalSecret() — see #858`,
      ).toBe(true);
      // `:-`, not `-`: the deploy bridges an unset GitHub secret as "", and the fallback has
      // to fire on empty as well as unset or the field receives a declared empty string.
      expect(api.get(name)).toContain(":-");
      // ...and the fallback is EMPTY, i.e. "unset", never a baked-in credential.
      expect(api.get(name)).toBe(`\${${name}:-}`);
    },
  );

  it("declaring the two tokens did NOT arm anything", () => {
    // The whole point of the empty fallback. With no GitHub secret created, both resolve to
    // "" -> undefined, which means: `SkillsInternalGuard` denies every caller, and TD67 keeps
    // the historical open posture. Reachable is not the same as armed.
    // The fallback must be EMPTY — `${VAR:-}` and nothing between `:-` and the brace. A
    // non-empty default here would be a credential baked into a committed file.
    for (const name of ["SKILLS_INTERNAL_TOKEN", "AI_INTERNAL_TOKEN"]) {
      expect(api.get(name)!.endsWith(":-}"), `${name} must fall back to EMPTY`).toBe(true);
    }
  });

  it("declaring the three Razorpay secrets did NOT arm real payments", () => {
    // Same property, money edition (#2749 part 5b). With no GitHub secret created, each resolves
    // to "" -> undefined, and PAYMENTS_ENABLE_REAL still falls back to false, so
    // `getRazorpayCredentials` answers null and the mock path runs exactly as before.
    for (const name of RAZORPAY_SECRETS) {
      expect(api.get(name), `${name} must fall back to EMPTY`).toBe(`\${${name}:-}`);
    }
    expect(api.get("PAYMENTS_ENABLE_REAL")).toBe(
      overridableDefault("PAYMENTS_ENABLE_REAL", "false"),
    );
  });

  it.each(["ai-service", "payer-web", "admin-web"])(
    "%s never receives a Razorpay secret — they are the api's alone",
    (service) => {
      // payer-web gets the rzp_ key id on the order RESPONSE (server-config.ts); nothing else
      // needs any of the three. A declaration elsewhere would copy a money credential into a
      // container with no reason to hold it.
      const env = environmentOfFile(STAGING_COMPOSE_PATH, service);
      expect(env.size, `${service}'s environment did not parse`).toBeGreaterThan(0);
      for (const name of RAZORPAY_SECRETS)
        expect(env.has(name), `${name} on ${service}`).toBe(false);
    },
  );

  it.each(DEFERRED_STRING_SECRETS)(
    "%s stays undeclared — a bare `.optional()` schema, not optionalSecret()",
    (name) => {
      // A `${VAR:-}` pass-through here would declare-empty this field the moment it merged.
      // `.optional()` accepts only `undefined`, not `""`, so that would crash every boot on
      // this box — the exact trap BL-21/`optionalSecret()` exists to prevent. See #858.
      expect(
        api.has(name),
        `${name} must stay undeclared until its schema uses optionalSecret() — see #858`,
      ).toBe(false);
    },
  );
});
