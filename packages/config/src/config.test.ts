import { describe, it, expect } from "vitest";
import {
  FLOW_CHECK_THRESHOLD_DEFAULTS,
  FLOW_CHECK_THRESHOLD_KEYS,
  parseFlowCheckThresholds,
} from "./flow-check";
import {
  loadServerConfig,
  realAiCallsBlockedReason,
  areRealAiCallsEnabled,
  realPaymentsBlockedReason,
  areRealPaymentsEnabled,
  assertPaymentsConfig,
  getRazorpayCredentials,
  type ServerConfig,
  realMessagingBlockedReason,
  areRealMessagesEnabled,
  assertMessagingConfig,
  realMemberInvitesBlockedReason,
  areRealMemberInvitesEnabled,
  assertMemberInvitesConfig,
  isCapacityEnforcementEnabled,
  isAgencyTwinSyncEnabled,
  isFeedPostingsUnionEnabled,
  isRealOtpSmsActive,
  isRealPayerEmailActive,
  resolveCorsOrigins,
} from "./server";
import { loadPublicConfig } from "./public";

describe("CORS origin resolution (no `*`; fail-closed outside dev)", () => {
  it("reflects the request origin (true) in an explicit dev/test env", () => {
    const config = loadServerConfig({ CORS_ALLOWED_ORIGINS: "" });
    expect(resolveCorsOrigins(config, "development")).toBe(true);
    expect(resolveCorsOrigins(config, "test")).toBe(true);
  });

  it("uses the explicit allow-list outside dev (trimmed, empties dropped)", () => {
    const config = loadServerConfig({
      CORS_ALLOWED_ORIGINS: "https://ops.badabhai.in, https://app.badabhai.in ,",
    });
    expect(resolveCorsOrigins(config, "production")).toEqual([
      "https://ops.badabhai.in",
      "https://app.badabhai.in",
    ]);
  });

  it("DENIES all cross-origin (false) when the list is empty outside dev — fail closed, never `*`", () => {
    const config = loadServerConfig({ CORS_ALLOWED_ORIGINS: "" });
    expect(resolveCorsOrigins(config, "production")).toBe(false);
    expect(resolveCorsOrigins(config, "staging")).toBe(false);
  });

  it("treats UNSET NODE_ENV as non-dev → fail closed (no arg → default reads process.env)", () => {
    const prev = process.env.NODE_ENV;
    delete process.env.NODE_ENV; // passing `undefined` would re-trigger the default param
    try {
      const config = loadServerConfig({ CORS_ALLOWED_ORIGINS: "" });
      expect(resolveCorsOrigins(config)).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prev;
    }
  });

  it("never returns the literal '*' wildcard", () => {
    const config = loadServerConfig({ CORS_ALLOWED_ORIGINS: "*" });
    // A literal "*" in the list is treated as an (unusual) exact origin entry, not
    // a wildcard expansion — the resolver itself never emits "*" as the mode.
    const out = resolveCorsOrigins(config, "production");
    expect(out).not.toBe(true);
    expect(typeof out === "boolean" || Array.isArray(out)).toBe(true);
  });
});

describe("ai_jobs retention knobs (PERF-3 — 90-day owner decision, dry-run by default)", () => {
  it("AI_JOBS_RETENTION_DAYS defaults to 90 (the recorded owner decision) and must be positive", () => {
    expect(loadServerConfig({}).AI_JOBS_RETENTION_DAYS).toBe(90);
    expect(loadServerConfig({ AI_JOBS_RETENTION_DAYS: "30" }).AI_JOBS_RETENTION_DAYS).toBe(30);
    // 0 would mean "prune everything terminal immediately" — must be a code change, not env.
    expect(() => loadServerConfig({ AI_JOBS_RETENTION_DAYS: "0" })).toThrow();
    expect(() => loadServerConfig({ AI_JOBS_RETENTION_DAYS: "-1" })).toThrow();
  });

  it("AI_JOBS_RETENTION_SWEEP_INTERVAL_HOURS defaults to 24, allows fractional, rejects 0", () => {
    expect(loadServerConfig({}).AI_JOBS_RETENTION_SWEEP_INTERVAL_HOURS).toBe(24);
    expect(
      loadServerConfig({ AI_JOBS_RETENTION_SWEEP_INTERVAL_HOURS: "0.5" })
        .AI_JOBS_RETENTION_SWEEP_INTERVAL_HOURS,
    ).toBe(0.5);
    expect(() => loadServerConfig({ AI_JOBS_RETENTION_SWEEP_INTERVAL_HOURS: "0" })).toThrow();
  });

  it("AI_JOBS_RETENTION_DELETE_ENABLED defaults OFF (dry-run) and falsey strings stay OFF", () => {
    expect(loadServerConfig({}).AI_JOBS_RETENTION_DELETE_ENABLED).toBe(false);
    expect(
      loadServerConfig({ AI_JOBS_RETENTION_DELETE_ENABLED: "false" })
        .AI_JOBS_RETENTION_DELETE_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ AI_JOBS_RETENTION_DELETE_ENABLED: "0" }).AI_JOBS_RETENTION_DELETE_ENABLED,
    ).toBe(false);
  });

  it("arming real deletion requires the explicit 'true'/'1' flag", () => {
    expect(
      loadServerConfig({ AI_JOBS_RETENTION_DELETE_ENABLED: "true" })
        .AI_JOBS_RETENTION_DELETE_ENABLED,
    ).toBe(true);
    expect(
      loadServerConfig({ AI_JOBS_RETENTION_DELETE_ENABLED: "1" }).AI_JOBS_RETENTION_DELETE_ENABLED,
    ).toBe(true);
  });
});

describe("payments config (ADR-0010 §D5 / F-6 — mock credits in alpha)", () => {
  it("defaults to mock: PAYMENTS_ENABLE_REAL false and real payments blocked", () => {
    const config = loadServerConfig({});
    expect(config.PAYMENTS_ENABLE_REAL).toBe(false);
    expect(areRealPaymentsEnabled(config)).toBe(false);
    expect(realPaymentsBlockedReason(config)).toBe("PAYMENTS_ENABLE_REAL is false");
  });

  it("#2749 item 11: RETIRED_PRODUCTS_OFF_SALE defaults to false (the dropped products stay on sale)", () => {
    expect(loadServerConfig({}).RETIRED_PRODUCTS_OFF_SALE).toBe(false);
    expect(loadServerConfig({ RETIRED_PRODUCTS_OFF_SALE: "" }).RETIRED_PRODUCTS_OFF_SALE).toBe(
      false,
    );
    expect(loadServerConfig({ RETIRED_PRODUCTS_OFF_SALE: "false" }).RETIRED_PRODUCTS_OFF_SALE).toBe(
      false,
    );
    expect(loadServerConfig({ RETIRED_PRODUCTS_OFF_SALE: "true" }).RETIRED_PRODUCTS_OFF_SALE).toBe(
      true,
    );
    expect(loadServerConfig({ RETIRED_PRODUCTS_OFF_SALE: "1" }).RETIRED_PRODUCTS_OFF_SALE).toBe(
      true,
    );
    // A typo must not boot (the deploy preflight refuses it before a container moves).
    expect(() => loadServerConfig({ RETIRED_PRODUCTS_OFF_SALE: "yes" })).toThrow();
  });

  it("DV-04: SIGNUP_FREE_CREDITS_OFF defaults to false in code (production's compose defaults it to true)", () => {
    expect(loadServerConfig({}).SIGNUP_FREE_CREDITS_OFF).toBe(false);
    expect(loadServerConfig({ SIGNUP_FREE_CREDITS_OFF: "" }).SIGNUP_FREE_CREDITS_OFF).toBe(false);
    expect(loadServerConfig({ SIGNUP_FREE_CREDITS_OFF: "true" }).SIGNUP_FREE_CREDITS_OFF).toBe(true);
    expect(() => loadServerConfig({ SIGNUP_FREE_CREDITS_OFF: "yes" })).toThrow();
  });

  it("#3223: SELLER_GST_MODE defaults to registered (today's GST pricing); only the two values boot", () => {
    expect(loadServerConfig({}).SELLER_GST_MODE).toBe("registered");
    expect(loadServerConfig({ SELLER_GST_MODE: "" }).SELLER_GST_MODE).toBe("registered");
    expect(loadServerConfig({ SELLER_GST_MODE: "registered" }).SELLER_GST_MODE).toBe("registered");
    expect(loadServerConfig({ SELLER_GST_MODE: "unregistered" }).SELLER_GST_MODE).toBe("unregistered");
    expect(() => loadServerConfig({ SELLER_GST_MODE: "Unregistered" })).toThrow();
    expect(() => loadServerConfig({ SELLER_GST_MODE: "false" })).toThrow();
  });

  it("#3227: online interviews default off, TRUSTED and no calendar; the Google values are optional", () => {
    const config = loadServerConfig({});
    expect(config.ONLINE_INTERVIEWS_ROLLOUT).toBe("off");
    expect(config.GOOGLE_MEET_ACCESS_TYPE).toBe("TRUSTED");
    expect(config.ONLINE_INTERVIEW_CALENDAR_SYNC).toBe(false);
    expect(config.GOOGLE_CLIENT_EMAIL).toBeUndefined();
    expect(loadServerConfig({ GOOGLE_CLIENT_EMAIL: "" }).GOOGLE_CLIENT_EMAIL).toBeUndefined();
    expect(loadServerConfig({ GOOGLE_MEET_ACCESS_TYPE: "" }).GOOGLE_MEET_ACCESS_TYPE).toBe("TRUSTED");
    expect(loadServerConfig({ ONLINE_INTERVIEWS_ROLLOUT: "pilot" }).ONLINE_INTERVIEWS_ROLLOUT).toBe("pilot");
    expect(() => loadServerConfig({ GOOGLE_MEET_ACCESS_TYPE: "trusted" })).toThrow();
    expect(() => loadServerConfig({ GOOGLE_CLIENT_EMAIL: "not-an-email" })).toThrow();
  });

  it("DV-04: PAYER_DAILY_OPEN_MAX defaults to 40 and must be a positive whole number", () => {
    expect(loadServerConfig({}).PAYER_DAILY_OPEN_MAX).toBe(40);
    expect(loadServerConfig({ PAYER_DAILY_OPEN_MAX: "25" }).PAYER_DAILY_OPEN_MAX).toBe(25);
    expect(() => loadServerConfig({ PAYER_DAILY_OPEN_MAX: "0" })).toThrow();
    expect(() => loadServerConfig({ PAYER_DAILY_OPEN_MAX: "2.5" })).toThrow();
  });

  it("exposes config-driven cap defaults (not hard-coded)", () => {
    const config = loadServerConfig({});
    expect(config.UNLOCK_MAX_REVEALS_PER_WORKER_PER_DAY).toBe(5);
    expect(config.UNLOCK_MAX_PAYERS_PER_WORKER_PER_WEEK).toBe(10);
    expect(config.UNLOCK_MAX_ATTEMPTS_PER_UNLOCK).toBe(3);
    const tuned = loadServerConfig({ UNLOCK_MAX_REVEALS_PER_WORKER_PER_DAY: "2" });
    expect(tuned.UNLOCK_MAX_REVEALS_PER_WORKER_PER_DAY).toBe(2);
  });

  it("exposes the per-payer capacity default (ADR-0016 — config-driven, tunable)", () => {
    const config = loadServerConfig({});
    expect(config.CAPACITY_DEFAULT_MAX_ACTIVE_VACANCIES).toBe(1);
    const tuned = loadServerConfig({ CAPACITY_DEFAULT_MAX_ACTIVE_VACANCIES: "3" });
    expect(tuned.CAPACITY_DEFAULT_MAX_ACTIVE_VACANCIES).toBe(3);
    // 0 is a valid allowance (a fresh payer holds zero active plans until they buy).
    expect(
      loadServerConfig({ CAPACITY_DEFAULT_MAX_ACTIVE_VACANCIES: "0" })
        .CAPACITY_DEFAULT_MAX_ACTIVE_VACANCIES,
    ).toBe(0);
  });

  it("capacity enforcement defaults OFF (shadow/inert; fail-safe default)", () => {
    const config = loadServerConfig({});
    expect(config.CAPACITY_ENFORCEMENT_ENABLED).toBe(false);
    expect(isCapacityEnforcementEnabled(config)).toBe(false);
  });

  it("capacity enforcement is tunable to ON (coerced from 'true'/'1')", () => {
    expect(
      isCapacityEnforcementEnabled(loadServerConfig({ CAPACITY_ENFORCEMENT_ENABLED: "true" })),
    ).toBe(true);
    expect(
      isCapacityEnforcementEnabled(loadServerConfig({ CAPACITY_ENFORCEMENT_ENABLED: "1" })),
    ).toBe(true);
    // and stays OFF for the falsey forms
    expect(
      isCapacityEnforcementEnabled(loadServerConfig({ CAPACITY_ENFORCEMENT_ENABLED: "false" })),
    ).toBe(false);
    expect(
      isCapacityEnforcementEnabled(loadServerConfig({ CAPACITY_ENFORCEMENT_ENABLED: "0" })),
    ).toBe(false);
  });

  it("ADMIN-3b PII-reveal defaults OFF (the route is inert until its security review; Control 1)", () => {
    const config = loadServerConfig({});
    expect(config.ADMIN_PII_REVEAL_ENABLED).toBe(false);
  });

  it("ADMIN-3b PII-reveal flag is tunable to ON (coerced from 'true'/'1'; stays OFF on falsey forms)", () => {
    expect(loadServerConfig({ ADMIN_PII_REVEAL_ENABLED: "true" }).ADMIN_PII_REVEAL_ENABLED).toBe(
      true,
    );
    expect(loadServerConfig({ ADMIN_PII_REVEAL_ENABLED: "1" }).ADMIN_PII_REVEAL_ENABLED).toBe(true);
    expect(loadServerConfig({ ADMIN_PII_REVEAL_ENABLED: "false" }).ADMIN_PII_REVEAL_ENABLED).toBe(
      false,
    );
    expect(loadServerConfig({ ADMIN_PII_REVEAL_ENABLED: "0" }).ADMIN_PII_REVEAL_ENABLED).toBe(
      false,
    );
    expect(loadServerConfig({ ADMIN_PII_REVEAL_ENABLED: "" }).ADMIN_PII_REVEAL_ENABLED).toBe(false);
  });

  it("ADMIN-3b per-admin reveal caps expose sane positive defaults (config-driven, tunable)", () => {
    const config = loadServerConfig({});
    expect(config.ADMIN_PII_REVEAL_MAX_PER_HOUR).toBe(10);
    expect(config.ADMIN_PII_REVEAL_MAX_PER_DAY).toBe(30);
    expect(
      loadServerConfig({ ADMIN_PII_REVEAL_MAX_PER_HOUR: "3" }).ADMIN_PII_REVEAL_MAX_PER_HOUR,
    ).toBe(3);
    expect(
      loadServerConfig({ ADMIN_PII_REVEAL_MAX_PER_DAY: "5" }).ADMIN_PII_REVEAL_MAX_PER_DAY,
    ).toBe(5);
    // positive-only: a non-positive cap is rejected (an unbounded/zero reveal cap is unsafe).
    expect(() => loadServerConfig({ ADMIN_PII_REVEAL_MAX_PER_HOUR: "0" })).toThrow();
  });

  it("the NAME-egress caps are a SEPARATE, larger budget (300/hour, 1000/day) and positive-only", () => {
    // A second budget, not a share of the reveal's: these count NAMES disclosed by a list read,
    // where one page can be fifty, while the reveal's 10/hour counts single-subject phone
    // reveals. Sharing either number would either strangle the console or gut the reveal cap.
    const config = loadServerConfig({});
    expect(config.ADMIN_IDENTITY_MAX_PER_HOUR).toBe(300);
    expect(config.ADMIN_IDENTITY_MAX_PER_DAY).toBe(1000);
    // ...and they are genuinely independent of the reveal's, not aliases of it.
    expect(config.ADMIN_IDENTITY_MAX_PER_HOUR).not.toBe(config.ADMIN_PII_REVEAL_MAX_PER_HOUR);
    expect(loadServerConfig({ ADMIN_IDENTITY_MAX_PER_HOUR: "7" }).ADMIN_IDENTITY_MAX_PER_HOUR).toBe(
      7,
    );
    expect(loadServerConfig({ ADMIN_IDENTITY_MAX_PER_DAY: "9" }).ADMIN_IDENTITY_MAX_PER_DAY).toBe(
      9,
    );
    // Zero would mean "names are off", which must be a capability decision, not an env typo.
    expect(() => loadServerConfig({ ADMIN_IDENTITY_MAX_PER_HOUR: "0" })).toThrow();
    expect(() => loadServerConfig({ ADMIN_IDENTITY_MAX_PER_DAY: "-1" })).toThrow();
  });

  it("the CANDIDATES name budget is a THIRD, larger budget (2000/hour, 10000/day) and positive-only", () => {
    // ADR-0062 §3.7 (#2559/B5): the data-bank screen spends from its own budget — a
    // 100-row Candidates page would burn a third of the whole hourly entity budget in
    // one request, so sharing would either strangle Candidates or gut the entity cap.
    const config = loadServerConfig({});
    expect(config.ADMIN_CANDIDATES_IDENTITY_MAX_PER_HOUR).toBe(2000);
    expect(config.ADMIN_CANDIDATES_IDENTITY_MAX_PER_DAY).toBe(10000);
    // ...genuinely independent of both older budgets, not an alias of either.
    expect(config.ADMIN_CANDIDATES_IDENTITY_MAX_PER_HOUR).not.toBe(
      config.ADMIN_IDENTITY_MAX_PER_HOUR,
    );
    expect(config.ADMIN_CANDIDATES_IDENTITY_MAX_PER_DAY).not.toBe(
      config.ADMIN_PII_REVEAL_MAX_PER_HOUR,
    );
    expect(
      loadServerConfig({ ADMIN_CANDIDATES_IDENTITY_MAX_PER_HOUR: "7" })
        .ADMIN_CANDIDATES_IDENTITY_MAX_PER_HOUR,
    ).toBe(7);
    expect(() => loadServerConfig({ ADMIN_CANDIDATES_IDENTITY_MAX_PER_DAY: "0" })).toThrow();
  });

  it("the CANDIDATES search caps count SEARCHES (300/hour, 2000/day) and are positive-only", () => {
    // ADR-0062 §3.6 (#2559/B5): a lookup costs one whether it matches nothing or a
    // hundred rows — sized in searches, not matches, unlike the name budgets above.
    const config = loadServerConfig({});
    expect(config.ADMIN_CANDIDATES_SEARCH_MAX_PER_HOUR).toBe(300);
    expect(config.ADMIN_CANDIDATES_SEARCH_MAX_PER_DAY).toBe(2000);
    expect(() => loadServerConfig({ ADMIN_CANDIDATES_SEARCH_MAX_PER_HOUR: "0" })).toThrow();
    expect(() => loadServerConfig({ ADMIN_CANDIDATES_SEARCH_MAX_PER_DAY: "-1" })).toThrow();
  });

  it("the AI-TRACE read flag is OFF by default and stays off for every falsey string", () => {
    // Migration 0083. This one gates a WHOLE SURFACE (list and decrypt), not just a field on a
    // response — with it off, `AdminAiTraceFlagGuard` answers a neutral 404 to every admin role.
    // Same `booleanFromString` posture as ADMIN_PII_REVEAL_ENABLED above, and the `""` case is
    // the one that matters on the box: a compose `${VAR:-false}` pass-through with an unset
    // GitHub secret arrives as an empty string, and that must read as OFF, not throw.
    expect(loadServerConfig({}).ADMIN_AI_TRACE_READ_ENABLED).toBe(false);
    expect(
      loadServerConfig({ ADMIN_AI_TRACE_READ_ENABLED: "true" }).ADMIN_AI_TRACE_READ_ENABLED,
    ).toBe(true);
    expect(loadServerConfig({ ADMIN_AI_TRACE_READ_ENABLED: "1" }).ADMIN_AI_TRACE_READ_ENABLED).toBe(
      true,
    );
    expect(
      loadServerConfig({ ADMIN_AI_TRACE_READ_ENABLED: "false" }).ADMIN_AI_TRACE_READ_ENABLED,
    ).toBe(false);
    expect(loadServerConfig({ ADMIN_AI_TRACE_READ_ENABLED: "0" }).ADMIN_AI_TRACE_READ_ENABLED).toBe(
      false,
    );
    expect(loadServerConfig({ ADMIN_AI_TRACE_READ_ENABLED: "" }).ADMIN_AI_TRACE_READ_ENABLED).toBe(
      false,
    );
  });

  it("ADMIN_OUTBOUND_SIGNALS_ENABLED (#2770) is OFF by default and for the empty string", () => {
    // Off: the dead-letter list and the replay are a neutral 404 for every admin role.
    const key = "ADMIN_OUTBOUND_SIGNALS_ENABLED";
    expect(loadServerConfig({})[key]).toBe(false);
    expect(loadServerConfig({ [key]: "" })[key]).toBe(false);
    expect(loadServerConfig({ [key]: "false" })[key]).toBe(false);
    expect(loadServerConfig({ [key]: "true" })[key]).toBe(true);
    expect(loadServerConfig({ [key]: "1" })[key]).toBe(true);
    expect(() => loadServerConfig({ [key]: "yes" })).toThrow();
  });

  it("ADMIN_ENGINE_VIEW_ALLOW_PHONES: empty by default (demo block only), a list of E.164, malformed fails boot", () => {
    // Owner ruling 2026-10-06: the Engine view shows demo workers only. An unset or empty
    // compose pass-through must read as "no extra handsets", never throw.
    expect(loadServerConfig({}).ADMIN_ENGINE_VIEW_ALLOW_PHONES).toEqual([]);
    expect(
      loadServerConfig({ ADMIN_ENGINE_VIEW_ALLOW_PHONES: "" }).ADMIN_ENGINE_VIEW_ALLOW_PHONES,
    ).toEqual([]);
    expect(
      loadServerConfig({ ADMIN_ENGINE_VIEW_ALLOW_PHONES: " +919812345678 ,+919812345679," })
        .ADMIN_ENGINE_VIEW_ALLOW_PHONES,
    ).toEqual(["+919812345678", "+919812345679"]);
    // A typo must not silently drop the owner's handset — it fails closed at boot.
    expect(() => loadServerConfig({ ADMIN_ENGINE_VIEW_ALLOW_PHONES: "9812345678" })).toThrow();
    expect(() => loadServerConfig({ ADMIN_ENGINE_VIEW_ALLOW_PHONES: "+1 555 0100" })).toThrow();
  });

  it("the admin sign-in IP cap defaults to 20/hour after the visitor-IP turn-on (R73/#2542)", () => {
    // The one-hop topology is armed: direct `/admin/*` hits get per-visitor buckets and
    // admin-web's tunnel-only calls share only the admins' own bucket. 20 covers 1–3 calls per
    // admin; the per-account lockouts (ADR-0060) carry brute force.
    expect(loadServerConfig({}).ADMIN_AUTH_MAX_PER_IP_PER_HOUR).toBe(20);
    expect(
      loadServerConfig({ ADMIN_AUTH_MAX_PER_IP_PER_HOUR: "40" }).ADMIN_AUTH_MAX_PER_IP_PER_HOUR,
    ).toBe(40);
    expect(() => loadServerConfig({ ADMIN_AUTH_MAX_PER_IP_PER_HOUR: "0" })).toThrow();
  });

  it("the AI-TRACE decrypt caps are a THIRD budget (20/hour, 60/day) and REJECT an empty string", () => {
    // Sized in DISCLOSURES and deliberately small — a debugging session, not a corpus — and
    // genuinely independent of the other two budgets rather than an alias of either.
    const config = loadServerConfig({});
    expect(config.ADMIN_AI_TRACE_MAX_PER_HOUR).toBe(20);
    expect(config.ADMIN_AI_TRACE_MAX_PER_DAY).toBe(60);
    expect(config.ADMIN_AI_TRACE_MAX_PER_HOUR).not.toBe(config.ADMIN_IDENTITY_MAX_PER_HOUR);
    expect(config.ADMIN_AI_TRACE_MAX_PER_HOUR).not.toBe(config.ADMIN_PII_REVEAL_MAX_PER_HOUR);
    expect(loadServerConfig({ ADMIN_AI_TRACE_MAX_PER_HOUR: "7" }).ADMIN_AI_TRACE_MAX_PER_HOUR).toBe(
      7,
    );
    expect(loadServerConfig({ ADMIN_AI_TRACE_MAX_PER_DAY: "9" }).ADMIN_AI_TRACE_MAX_PER_DAY).toBe(
      9,
    );
    // Zero/negative would mean "the read is off", which must be the FLAG's decision, not a typo.
    expect(() => loadServerConfig({ ADMIN_AI_TRACE_MAX_PER_HOUR: "0" })).toThrow();
    expect(() => loadServerConfig({ ADMIN_AI_TRACE_MAX_PER_DAY: "-1" })).toThrow();
    // ⚠ THE BOOT-CRASH TRAP, PINNED. Unlike the flag above, these are `z.coerce.number()`:
    // `""` coerces to 0, `.positive()` rejects it, and the WHOLE config parse throws — so a
    // `${ADMIN_AI_TRACE_MAX_PER_HOUR:-}` pass-through in compose would kill every boot on that
    // box (BL-21 / #858). This assertion is what makes that a known refusal rather than an
    // outage somebody debugs at 2am, and it must fail if the schema is ever softened to
    // `optionalSecret()`-style empty tolerance without the compose line being written first.
    expect(() => loadServerConfig({ ADMIN_AI_TRACE_MAX_PER_HOUR: "" })).toThrow();
    expect(() => loadServerConfig({ ADMIN_AI_TRACE_MAX_PER_DAY: "" })).toThrow();
  });

  // ── #858: the two service-to-service tokens, now empty-tolerant ────────────────────
  //
  // Both are declared in docker-compose as `${VAR:-}` pass-throughs so the box can arm them
  // with no code change. That form sets the variable to the EMPTY STRING when unconfigured,
  // and a bare `.optional()` REJECTS "" — which is why neither could be bridged at all, and
  // why the FORK-B-1 seam sat unwired and the ai-service ran unauthenticated on the box.
  //
  // The contrast with ADMIN_AI_TRACE_MAX_PER_HOUR above is the whole point: that one is still
  // deliberately empty-INtolerant, because no compose line declares it. Empty tolerance is
  // earned per-variable by the pass-through existing, never applied as a blanket.
  it("SKILLS_INTERNAL_TOKEN treats an ABSENT secret and an EMPTY pass-through identically", () => {
    expect(loadServerConfig({}).SKILLS_INTERNAL_TOKEN).toBeUndefined();
    expect(loadServerConfig({ SKILLS_INTERNAL_TOKEN: "" }).SKILLS_INTERNAL_TOKEN).toBeUndefined();
    // A real value still arrives intact — the seam is armed by presence, never by shape.
    expect(loadServerConfig({ SKILLS_INTERNAL_TOKEN: "s3cr3t" }).SKILLS_INTERNAL_TOKEN).toBe(
      "s3cr3t",
    );
  });

  it("AI_INTERNAL_TOKEN does the same, and STILL rejects a short non-empty value", () => {
    expect(loadServerConfig({}).AI_INTERNAL_TOKEN).toBeUndefined();
    expect(loadServerConfig({ AI_INTERNAL_TOKEN: "" }).AI_INTERNAL_TOKEN).toBeUndefined();
    const valid = "x".repeat(20);
    expect(loadServerConfig({ AI_INTERNAL_TOKEN: valid }).AI_INTERNAL_TOKEN).toBe(valid);
    // THE HALF THAT MUST NOT MOVE. `.min(16)` still applies to every non-empty value: a short
    // token is a REAL value that would arm a weak gate, and it is still a boot failure. Only
    // "" was reclassified, and only to the meaning it already had everywhere else.
    expect(() => loadServerConfig({ AI_INTERNAL_TOKEN: "short" })).toThrow();
    expect(() => loadServerConfig({ AI_INTERNAL_TOKEN: "x".repeat(15) })).toThrow();
  });

  it("neither token is REQUIRED — an unarmed deployment still boots", () => {
    // The regression this exists to prevent: making a secret mandatory would take down every
    // box that has not created it yet, which is precisely the failure mode #858 describes.
    expect(() => loadServerConfig({})).not.toThrow();
    expect(() =>
      loadServerConfig({ SKILLS_INTERNAL_TOKEN: "", AI_INTERNAL_TOKEN: "" }),
    ).not.toThrow();
  });

  it("empty tolerance did not leak into UNRELATED secrets", () => {
    // `optionalSecret()` was applied to exactly two fields. A blanket application would have
    // silently reclassified every credential in the schema, so this pins the blast radius.
    expect(() => loadServerConfig({ ADMIN_AI_TRACE_MAX_PER_HOUR: "" })).toThrow();
    expect(() => loadServerConfig({ DATABASE_URL: "not-a-url" })).toThrow();
    expect(() => loadServerConfig({ AI_SERVICE_URL: "not-a-url" })).toThrow();
  });

  it("assertPaymentsConfig is a no-op in the alpha mock default", () => {
    expect(() => assertPaymentsConfig(loadServerConfig({}))).not.toThrow();
  });

  it("assertPaymentsConfig THROWS when real is enabled without a provider key (fail closed)", () => {
    const config = loadServerConfig({ PAYMENTS_ENABLE_REAL: "true" });
    expect(() => assertPaymentsConfig(config)).toThrow(/PAYMENTS_PROVIDER_KEY/);
  });

  it("real payments require the flag AND the FULL Razorpay credential set", () => {
    const config = loadServerConfig({
      PAYMENTS_ENABLE_REAL: "true",
      PAYMENTS_PROVIDER_KEY: "rzp_test_xxx",
      PAYMENTS_PROVIDER_SECRET: "sec_xxx",
      RAZORPAY_WEBHOOK_SECRET: "whsec_xxx",
    });
    expect(realPaymentsBlockedReason(config)).toBeNull();
    expect(areRealPaymentsEnabled(config)).toBe(true);
    expect(() => assertPaymentsConfig(config)).not.toThrow();
  });
});

/**
 * REAL RAZORPAY BOOT GATE — money code, so the fail-closed posture is asserted per-secret
 * and per-failure-mode rather than once. Three secrets are required and each is load-bearing:
 * without the webhook secret every webhook verification fails, so a captured payment would
 * only ever be credited through the browser fallback — a payer on a dropped mobile connection
 * would pay and never receive credits. "Flag + key id" is therefore NOT live.
 */
describe("real Razorpay payments — fail-closed boot gate (all three secrets)", () => {
  const FULL = {
    PAYMENTS_ENABLE_REAL: "true",
    PAYMENTS_PROVIDER_KEY: "rzp_test_keyid",
    PAYMENTS_PROVIDER_SECRET: "rzp_key_secret",
    RAZORPAY_WEBHOOK_SECRET: "rzp_webhook_secret",
  };
  const SECRET_NAMES = [
    "PAYMENTS_PROVIDER_KEY",
    "PAYMENTS_PROVIDER_SECRET",
    "RAZORPAY_WEBHOOK_SECRET",
  ] as const;

  for (const name of SECRET_NAMES) {
    it(`refuses to boot when ${name} is MISSING`, () => {
      const env = { ...FULL };
      delete (env as Record<string, string | undefined>)[name];
      const config = loadServerConfig(env);
      expect(realPaymentsBlockedReason(config)).toBe(`${name} is not set`);
      expect(areRealPaymentsEnabled(config)).toBe(false);
      expect(() => assertPaymentsConfig(config)).toThrow(new RegExp(name));
    });

    it(`refuses to boot when ${name} is an EMPTY STRING (never arms vacuously — TD67)`, () => {
      // #2749 part 5b: "" now PARSES, as unset. Compose's `${NAME:-}` pass-through hands an
      // unset production secret over as "", so a parse failure on "" would stop EVERY boot,
      // armed or not. The refusal moved one step later, not away: with the flag on, the boot
      // guard names the missing secret, and the api still never starts.
      const parsed = loadServerConfig({ ...FULL, [name]: "" });
      expect(parsed[name]).toBeUndefined();
      expect(realPaymentsBlockedReason(parsed)).toBe(`${name} is not set`);
      expect(areRealPaymentsEnabled(parsed)).toBe(false);
      expect(getRazorpayCredentials(parsed)).toBeNull();
      expect(() => assertPaymentsConfig(parsed)).toThrow(new RegExp(name));

      // Whitespace is a non-empty value to the parser, so it reaches the gate as itself, and the
      // gate treats it as NOT configured just the same.
      for (const blank of ["   ", "\t\n"]) {
        const fromEnv = loadServerConfig({ ...FULL, [name]: blank });
        expect(realPaymentsBlockedReason(fromEnv)).toBe(`${name} is not set`);
        expect(() => assertPaymentsConfig(fromEnv)).toThrow(new RegExp(name));
      }

      // …and if a ServerConfig is built by any OTHER means (fixture / partial object), the
      // gate still treats blank + whitespace-only as NOT configured (structural backstop).
      for (const blank of ["", "   ", "\t\n"]) {
        const config = { ...loadServerConfig(FULL), [name]: blank } as ServerConfig;
        expect(realPaymentsBlockedReason(config)).toBe(`${name} is not set`);
        expect(areRealPaymentsEnabled(config)).toBe(false);
        expect(getRazorpayCredentials(config)).toBeNull();
        expect(() => assertPaymentsConfig(config)).toThrow(new RegExp(name));
      }
    });
  }

  it("the boot error names the missing VARS and never echoes a secret VALUE", () => {
    const config = { ...loadServerConfig(FULL), PAYMENTS_PROVIDER_SECRET: "" } as ServerConfig;
    let message = "";
    try {
      assertPaymentsConfig(config);
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).toContain("PAYMENTS_PROVIDER_SECRET");
    // None of the configured values may appear in the message.
    expect(message).not.toContain(FULL.PAYMENTS_PROVIDER_KEY);
    expect(message).not.toContain(FULL.RAZORPAY_WEBHOOK_SECRET);
    expect(message).not.toContain("rzp_key_secret");
  });

  it("reports EVERY missing var at once (one boot, one complete fix list)", () => {
    const config = loadServerConfig({ PAYMENTS_ENABLE_REAL: "true" });
    expect(() => assertPaymentsConfig(config)).toThrow(/PAYMENTS_PROVIDER_KEY/);
    expect(() => assertPaymentsConfig(config)).toThrow(/PAYMENTS_PROVIDER_SECRET/);
    expect(() => assertPaymentsConfig(config)).toThrow(/RAZORPAY_WEBHOOK_SECRET/);
  });

  it("getRazorpayCredentials is null unless real payments are FULLY enabled", () => {
    expect(getRazorpayCredentials(loadServerConfig({}))).toBeNull(); // mock default
    expect(
      getRazorpayCredentials(
        loadServerConfig({ PAYMENTS_ENABLE_REAL: "true", PAYMENTS_PROVIDER_KEY: "rzp_test_x" }),
      ),
    ).toBeNull(); // flag + key id only — not live
    // Credentials present but the master flag OFF ⇒ still null (the flag is the master gate).
    expect(
      getRazorpayCredentials(loadServerConfig({ ...FULL, PAYMENTS_ENABLE_REAL: "false" })),
    ).toBeNull();
    expect(getRazorpayCredentials(loadServerConfig(FULL))).toEqual({
      keyId: "rzp_test_keyid",
      keySecret: "rzp_key_secret",
      webhookSecret: "rzp_webhook_secret",
    });
  });
});

/**
 * #2749 part 5b — THE FOUR PAYMENT VALUES, AS THE PRODUCTION BRIDGE DELIVERS THEM.
 *
 * docker-compose.staging.yml passes `PAYMENTS_ENABLE_REAL` as `${…:-false}` and the three Razorpay
 * values as `${…:-}`, each fed from the GitHub `production` environment secret of the same name.
 * An unset secret therefore arrives as "" (the flag as "false"). Every combination the bridge can
 * produce must either boot as today's mock or be refused, by name, before any money path exists.
 */
describe("real payments — every combination the production bridge can deliver (#2749 part 5b)", () => {
  // Obviously fake: none of these is, or looks like, a usable credential.
  const KEY = "rzp_test_FAKEKEYID000";
  const SECRET = "FAKE_KEY_SECRET_not_real";
  const WEBHOOK = "FAKE_WEBHOOK_SECRET_not_real";
  const NAMES = [
    "PAYMENTS_PROVIDER_KEY",
    "PAYMENTS_PROVIDER_SECRET",
    "RAZORPAY_WEBHOOK_SECRET",
  ] as const;
  const VALUES: Record<(typeof NAMES)[number], string> = {
    PAYMENTS_PROVIDER_KEY: KEY,
    PAYMENTS_PROVIDER_SECRET: SECRET,
    RAZORPAY_WEBHOOK_SECRET: WEBHOOK,
  };
  /** Exactly what the box hands the api: every name present, an unset secret as "". */
  const bridged = (flag: string, set: ReadonlyArray<(typeof NAMES)[number]>) => ({
    PAYMENTS_ENABLE_REAL: flag,
    PAYMENTS_PROVIDER_KEY: set.includes("PAYMENTS_PROVIDER_KEY") ? KEY : "",
    PAYMENTS_PROVIDER_SECRET: set.includes("PAYMENTS_PROVIDER_SECRET") ? SECRET : "",
    RAZORPAY_WEBHOOK_SECRET: set.includes("RAZORPAY_WEBHOOK_SECRET") ? WEBHOOK : "",
  });
  /** Every subset of the three names. */
  const SUBSETS = [0, 1, 2, 3, 4, 5, 6, 7].map((mask) => NAMES.filter((_, i) => mask & (1 << i)));

  it.each(NAMES)("%s: an ABSENT secret and an EMPTY pass-through are both unset", (name) => {
    expect(loadServerConfig({})[name]).toBeUndefined();
    expect(loadServerConfig({ [name]: "" })[name]).toBeUndefined();
    // A real value arrives intact; only "" was reclassified.
    expect(loadServerConfig({ [name]: VALUES[name] })[name]).toBe(VALUES[name]);
  });

  it("PRODUCTION TODAY: all four secrets unset boots, and real payments stay off", () => {
    // The flag's compose fallback is `:-false`; the three are `:-`.
    for (const env of [
      bridged("false", []),
      { ...bridged("false", []), PAYMENTS_ENABLE_REAL: "" },
    ]) {
      const config = loadServerConfig(env);
      expect(config.PAYMENTS_ENABLE_REAL).toBe(false);
      for (const name of NAMES) expect(config[name]).toBeUndefined();
      expect(() => assertPaymentsConfig(config)).not.toThrow();
      expect(realPaymentsBlockedReason(config)).toBe("PAYMENTS_ENABLE_REAL is false");
      expect(areRealPaymentsEnabled(config)).toBe(false);
      expect(getRazorpayCredentials(config)).toBeNull();
    }
  });

  it.each(SUBSETS.map((set) => [set.join("+") || "none", set] as const))(
    "flag false, secrets set: %s — boots, inert (the flag is the master gate)",
    (_label, set) => {
      const config = loadServerConfig(bridged("false", set));
      expect(() => assertPaymentsConfig(config)).not.toThrow();
      expect(areRealPaymentsEnabled(config)).toBe(false);
      expect(getRazorpayCredentials(config)).toBeNull();
    },
  );

  it.each(
    SUBSETS.filter((set) => set.length < NAMES.length).map(
      (set) => [set.join("+") || "none", set] as const,
    ),
  )("flag true, secrets set: %s — refuses to boot, naming every missing one", (_label, set) => {
    for (const flag of ["true", "1"]) {
      const config = loadServerConfig(bridged(flag, set));
      expect(areRealPaymentsEnabled(config)).toBe(false);
      expect(getRazorpayCredentials(config)).toBeNull();
      let message = "";
      try {
        assertPaymentsConfig(config);
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      for (const name of NAMES) {
        if (set.includes(name)) expect(message).not.toContain(name);
        else expect(message).toContain(name);
      }
      // Names only: no configured value is ever in the boot error.
      for (const value of [KEY, SECRET, WEBHOOK]) expect(message).not.toContain(value);
    }
  });

  it("flag true with all three set: live, and the credentials are exactly the secrets", () => {
    const config = loadServerConfig(bridged("true", NAMES));
    expect(() => assertPaymentsConfig(config)).not.toThrow();
    expect(areRealPaymentsEnabled(config)).toBe(true);
    expect(getRazorpayCredentials(config)).toEqual({
      keyId: KEY,
      keySecret: SECRET,
      webhookSecret: WEBHOOK,
    });
  });
});

describe("messaging config (ADR-0020 — mock WhatsApp in alpha, fail-closed boot)", () => {
  it("defaults to mock: MESSAGING_ENABLE_REAL false and real messaging blocked", () => {
    const config = loadServerConfig({});
    expect(config.MESSAGING_ENABLE_REAL).toBe(false);
    expect(areRealMessagesEnabled(config)).toBe(false);
    expect(realMessagingBlockedReason(config)).toBe("MESSAGING_ENABLE_REAL is false");
  });

  it("assertMessagingConfig is a no-op in the alpha mock default", () => {
    expect(() => assertMessagingConfig(loadServerConfig({}))).not.toThrow();
  });

  it("assertMessagingConfig THROWS when real is enabled without the Meta credentials (fail closed)", () => {
    const config = loadServerConfig({ MESSAGING_ENABLE_REAL: "true" });
    expect(() => assertMessagingConfig(config)).toThrow(/WHATSAPP_API_KEY/);
    expect(() => assertMessagingConfig(config)).toThrow(/WHATSAPP_PHONE_NUMBER_ID/);
  });

  it("assertMessagingConfig THROWS when only one credential is set (still half-configured)", () => {
    const config = loadServerConfig({
      MESSAGING_ENABLE_REAL: "true",
      WHATSAPP_API_KEY: "k",
    });
    expect(() => assertMessagingConfig(config)).toThrow(/WHATSAPP_PHONE_NUMBER_ID/);
  });

  it("real messaging is allowed only with the flag AND both credentials", () => {
    const config = loadServerConfig({
      MESSAGING_ENABLE_REAL: "true",
      WHATSAPP_API_KEY: "k",
      WHATSAPP_PHONE_NUMBER_ID: "p",
    });
    expect(realMessagingBlockedReason(config)).toBeNull();
    expect(areRealMessagesEnabled(config)).toBe(true);
    expect(() => assertMessagingConfig(config)).not.toThrow();
  });
});

describe("member-invite config (ADR-0027 B5.4 — mock mailer in alpha, fail-closed boot)", () => {
  // A fully-satisfiable real email + accept-URL set (ZeptoMail default provider).
  const REAL_ENV = {
    MEMBER_INVITES_ENABLE_REAL: "true",
    ZEPTOMAIL_API_TOKEN: "t",
    ZEPTOMAIL_MAIL_AGENT: "a",
    ZEPTOMAIL_API_URL: "https://api.zeptomail.example/send",
    EMAIL_FROM_ADDRESS: "no-reply@badabhai.example",
    MEMBER_INVITE_ACCEPT_URL: "https://app.badabhai.example/team/accept",
  };

  it("defaults to mock: MEMBER_INVITES_ENABLE_REAL false and real invites blocked", () => {
    const config = loadServerConfig({});
    expect(config.MEMBER_INVITES_ENABLE_REAL).toBe(false);
    expect(areRealMemberInvitesEnabled(config)).toBe(false);
    expect(realMemberInvitesBlockedReason(config)).toBe("MEMBER_INVITES_ENABLE_REAL is false");
    expect(config.MEMBER_INVITE_MAX_PER_ORG).toBe(25);
  });

  it("assertMemberInvitesConfig is a no-op in the alpha mock default", () => {
    expect(() => assertMemberInvitesConfig(loadServerConfig({}))).not.toThrow();
  });

  it("THROWS when real is enabled without the email provider creds (fail closed)", () => {
    const config = loadServerConfig({ MEMBER_INVITES_ENABLE_REAL: "true" });
    expect(() => assertMemberInvitesConfig(config)).toThrow(/ZEPTOMAIL_API_TOKEN/);
  });

  it("THROWS when real is enabled with email creds but no accept URL (fail closed)", () => {
    const { MEMBER_INVITE_ACCEPT_URL: _drop, ...noUrl } = REAL_ENV;
    const config = loadServerConfig(noUrl);
    expect(() => assertMemberInvitesConfig(config)).toThrow(/MEMBER_INVITE_ACCEPT_URL/);
  });

  it("real invites are allowed only with the flag AND full email creds AND the accept URL", () => {
    const config = loadServerConfig(REAL_ENV);
    expect(realMemberInvitesBlockedReason(config)).toBeNull();
    expect(areRealMemberInvitesEnabled(config)).toBe(true);
    expect(() => assertMemberInvitesConfig(config)).not.toThrow();
  });

  // #3178 — the compose pass-through hands an unset variable over as "". That must boot (as
  // unset), and with real invites on it must still fail closed on the missing URL.
  it("an EMPTY accept URL reads as unset: the mock default boots, and real still fails closed", () => {
    const empty = loadServerConfig({
      MEMBER_INVITE_ACCEPT_URL: "",
      MEMBER_INVITES_ENABLE_REAL: "",
    });
    expect(empty.MEMBER_INVITE_ACCEPT_URL).toBeUndefined();
    expect(empty.MEMBER_INVITES_ENABLE_REAL).toBe(false);
    expect(() => assertMemberInvitesConfig(empty)).not.toThrow();
    const armed = loadServerConfig({ ...REAL_ENV, MEMBER_INVITE_ACCEPT_URL: "" });
    expect(() => assertMemberInvitesConfig(armed)).toThrow(/MEMBER_INVITE_ACCEPT_URL/);
  });

  it("a non-empty accept URL that is not a URL is still refused", () => {
    expect(() => loadServerConfig({ MEMBER_INVITE_ACCEPT_URL: "not a url" })).toThrow();
  });
});

describe("OTP per-caller send/verify budgets (#1306)", () => {
  it("defaults the per-device send cap to 200 — a runaway-client breaker, not an attacker control", () => {
    // WHY THIS IS PINNED AT ALL. `X-Device-Id` is an unauthenticated, caller-chosen header
    // (`senderOf` takes any 8-256 char string, no attestation), so this cap never bound an
    // abuser — they mint a fresh uuid per request. At its old value of 20 the population it
    // reliably bound was our own QA testing many numbers from one handset, which is #1306. Its
    // remaining job is the ACCIDENT: one handset with a stuck resend button or a retry loop in
    // a bad build must not bill us at Fast2SMS line rate. Unasserted, this number could drift
    // back down and reintroduce the outage with nothing failing.
    expect(loadServerConfig({}).OTP_MAX_SENDS_PER_DEVICE_PER_HOUR).toBe(200);
  });

  it("keeps the verify budget DERIVED from the send budget (sends x OTP_MAX_ATTEMPTS)", () => {
    // NOT TWO INDEPENDENT NUMBERS. A handset inside its send budget can legitimately produce
    // OTP_MAX_SENDS_PER_DEVICE_PER_HOUR x OTP_MAX_ATTEMPTS verifies in the same hour, so moving
    // the send cap without this one makes VERIFY the binding constraint at a fraction of the
    // sends it is meant to service — trading a send-side 429 for the strictly worse verify-side
    // one, where the worker is holding a valid code they cannot spend.
    //
    // ASSERTED AS THE RATIO, not as 1000, so the next person to move either number is told
    // about the other. The controller test asserts the same relation against its fixture; this
    // is the copy that binds the REAL shipped defaults.
    const c = loadServerConfig({});
    expect(c.OTP_MAX_VERIFY_PER_DEVICE_PER_HOUR).toBe(
      c.OTP_MAX_SENDS_PER_DEVICE_PER_HOUR * c.OTP_MAX_ATTEMPTS,
    );
  });

  it("keeps the per-phone SMS budgets DISTINCT from the per-caller ones", () => {
    // The category error this file has caught before: a per-PHONE budget (how many texts one
    // NUMBER may receive — real Fast2SMS spend) passed to a per-CALLER limiter. Equal numbers
    // would let the next such swap pass unnoticed.
    const c = loadServerConfig({});
    expect(c.OTP_MAX_SENDS_PER_DEVICE_PER_HOUR).not.toBe(c.OTP_MAX_SENDS_PER_HOUR);
    expect(c.OTP_MAX_SENDS_PER_DEVICE_PER_HOUR).not.toBe(c.OTP_MAX_SENDS_PER_DAY);
    // The per-phone caps are what actually bound spend. The DAILY one was raised 10 -> 30 by
    // owner ruling 2026-09-04: 10 was reachable across a failed onboarding plus a PIN reset,
    // which share one per-phone budget. The SHARED hourly one stays at 5 — it is read by
    // admin-otp.service.ts and payer-otp.service.ts, and #1421 split the worker path off it
    // rather than raising it. All three numbers are pinned so none drifts unread.
    expect(c.OTP_MAX_SENDS_PER_HOUR).toBe(5);
    expect(c.OTP_MAX_SENDS_PER_DAY).toBe(30);
  });

  it("gives the WORKER path its own hourly cap (10), leaving admin + payer on the shared 5", () => {
    // #1421 — the withdrawn 2026-09-04 ruling, landed on the one surface it was meant for.
    // PINNED AS A PAIR AND AS AN INEQUALITY, because the whole point of the change is that the
    // two numbers are no longer the same question: if a later edit collapses them back to one
    // value, the worker cap has silently become un-raisable again without moving two
    // authenticated portals with it, and nothing else in the suite would notice.
    const c = loadServerConfig({});
    expect(c.WORKER_OTP_MAX_SENDS_PER_HOUR).toBe(10);
    expect(c.WORKER_OTP_MAX_SENDS_PER_HOUR).toBeGreaterThan(c.OTP_MAX_SENDS_PER_HOUR);
  });

  it("leaves OTP_MAX_SENDS_PER_HOUR meaning exactly what it meant before the split", () => {
    // BACKWARD COMPATIBILITY, ASSERTED (§10). A deployment that sets the old name must not have
    // its worker cap silently move — the new knob is additive and independently defaulted, so
    // setting one may never change the other in either direction.
    const onlyOld = loadServerConfig({ OTP_MAX_SENDS_PER_HOUR: "7" });
    expect(onlyOld.OTP_MAX_SENDS_PER_HOUR).toBe(7);
    expect(onlyOld.WORKER_OTP_MAX_SENDS_PER_HOUR).toBe(10);

    const onlyNew = loadServerConfig({ WORKER_OTP_MAX_SENDS_PER_HOUR: "12" });
    expect(onlyNew.WORKER_OTP_MAX_SENDS_PER_HOUR).toBe(12);
    expect(onlyNew.OTP_MAX_SENDS_PER_HOUR).toBe(5);
  });

  it("keeps BOTH per-phone HOURLY caps strictly below the DAILY one, or the hourly cap is dead", () => {
    // NOT A STYLE RULE. Both counters INCR on every accepted send (`otp.service.ts`), so if the
    // hourly limit ever equals or exceeds the daily one it can never refuse a request the daily
    // limit would not also refuse inside the same UTC day: it becomes dead configuration that
    // still reads like a live control, and the `phone_hourly_cap` refusal reason stops being
    // reachable in logs. PR #1305 proposed 50/50 and would have shipped precisely that.
    //
    // THE WORKER KNOB IS HELD TO THE SAME RULE, and that is the one #1421 could plausibly have
    // broken: 10 is under 30 today, but the knob exists precisely so someone can raise it, and
    // the first raise past 30 would ship the dead-config bug the shared knob was protected from.
    const c = loadServerConfig({});
    expect(c.OTP_MAX_SENDS_PER_HOUR).toBeLessThan(c.OTP_MAX_SENDS_PER_DAY);
    expect(c.WORKER_OTP_MAX_SENDS_PER_HOUR).toBeLessThan(c.OTP_MAX_SENDS_PER_DAY);
  });
});

describe("OTP global daily send circuit-breaker (OTP-5 — the spend ceiling + kill-switch)", () => {
  it("defaults the worker cap to 10000 (#1306) and leaves the payer cap at 2000", () => {
    // THE TWO ARE NOT ONE NUMBER, and #1306 is why they diverged. The worker breaker stopped
    // being a backstop and became THE backstop when the per-network ceiling was dropped from the
    // OTP send path and the per-device one was recognised as rotatable — and because the fuse is
    // SHARED, tripping it 429s every worker until UTC midnight rather than throttling whoever
    // burned it. At 2000 that outage cost a single actor ~2000 requests. The payer path kept its
    // per-IP ceilings and its own channel, so its number did not move; asserting both here keeps
    // the next person from "tidying" them back together.
    const config = loadServerConfig({});
    expect(config.OTP_GLOBAL_MAX_SENDS_PER_DAY).toBe(10000);
    expect(config.PAYER_OTP_GLOBAL_MAX_SENDS_PER_DAY).toBe(2000);
  });

  it("accepts 0 (paused = kill-switch) on both caps — min(0) is deliberate", () => {
    expect(
      loadServerConfig({ OTP_GLOBAL_MAX_SENDS_PER_DAY: "0" }).OTP_GLOBAL_MAX_SENDS_PER_DAY,
    ).toBe(0);
    expect(
      loadServerConfig({ PAYER_OTP_GLOBAL_MAX_SENDS_PER_DAY: "0" })
        .PAYER_OTP_GLOBAL_MAX_SENDS_PER_DAY,
    ).toBe(0);
  });

  it("is tunable (coerced from a string)", () => {
    expect(
      loadServerConfig({ OTP_GLOBAL_MAX_SENDS_PER_DAY: "500" }).OTP_GLOBAL_MAX_SENDS_PER_DAY,
    ).toBe(500);
  });

  it("rejects a negative cap (min(0) floor)", () => {
    expect(() => loadServerConfig({ OTP_GLOBAL_MAX_SENDS_PER_DAY: "-1" })).toThrow();
    expect(() => loadServerConfig({ PAYER_OTP_GLOBAL_MAX_SENDS_PER_DAY: "-1" })).toThrow();
  });

  it("isRealOtpSmsActive: ALWAYS true — worker OTP is real-only (fast2sms; no console fallback)", () => {
    // The SMS path is real-only (the literal default is fast2sms), so the spend signal —
    // and therefore the global daily send circuit-breaker — always enforces.
    expect(isRealOtpSmsActive(loadServerConfig({}))).toBe(true); // fast2sms default
    expect(isRealOtpSmsActive(loadServerConfig({ SMS_PROVIDER: "fast2sms" }))).toBe(true);
  });

  it("isRealPayerEmailActive: ALWAYS true — the payer email channel is real-only (zeptomail/smtp)", () => {
    // The email channel is real-only (no "none"/mock), so the spend signal always fires;
    // boot-time creds are gated separately (assertPayerAuthConfig / emailProviderBlockedReason).
    expect(isRealPayerEmailActive(loadServerConfig({}))).toBe(true); // zeptomail default
    expect(
      isRealPayerEmailActive(
        loadServerConfig({
          EMAIL_PROVIDER: "smtp",
          SMTP_HOST: "h",
          SMTP_USER: "u",
          SMTP_PASS: "p",
          EMAIL_FROM_ADDRESS: "otp@example.com",
        }),
      ),
    ).toBe(true);
  });
});

describe("loadServerConfig", () => {
  it("boots with safe defaults when optional secrets are absent", () => {
    const config = loadServerConfig({});
    expect(config.NODE_ENV).toBe("development");
    expect(config.AI_ENABLE_REAL_CALLS).toBe(false);
    expect(config.API_PORT).toBe(3001);
    expect(config.DATABASE_URL).toContain("postgresql://");
  });

  it("coerces AI_ENABLE_REAL_CALLS from string", () => {
    expect(loadServerConfig({ AI_ENABLE_REAL_CALLS: "true" }).AI_ENABLE_REAL_CALLS).toBe(true);
    expect(loadServerConfig({ AI_ENABLE_REAL_CALLS: "false" }).AI_ENABLE_REAL_CALLS).toBe(false);
  });

  it("rejects an invalid DATABASE_URL", () => {
    expect(() => loadServerConfig({ DATABASE_URL: "not-a-url" })).toThrow();
  });

  it("CHAT_GENERAL_ROAD_ENABLED (ADR-0045) is OFF by default and for the empty string", () => {
    // The box's `${CHAT_GENERAL_ROAD_ENABLED:-false}` passes an unset secret as "false", but a
    // shell that exports it empty must still read as OFF, never throw at boot.
    expect(loadServerConfig({}).CHAT_GENERAL_ROAD_ENABLED).toBe(false);
    expect(loadServerConfig({ CHAT_GENERAL_ROAD_ENABLED: "" }).CHAT_GENERAL_ROAD_ENABLED).toBe(
      false,
    );
    expect(loadServerConfig({ CHAT_GENERAL_ROAD_ENABLED: "true" }).CHAT_GENERAL_ROAD_ENABLED).toBe(
      true,
    );
  });

  it.each([
    "PROFILE_EXTRACT_SKIP_CHAT_TURNS_ENABLED",
    "CHAT_SIDE_MESSAGE_CITY_GUARD_ENABLED",
  ] as const)("%s (fix Q2) is OFF by default, for the empty string and for 'false'", (name) => {
    // Off is today's interview and today's extraction: nothing flagged, skipped or guarded.
    const read = (value?: string) =>
      loadServerConfig(value === undefined ? {} : { [name]: value })[name];
    expect(read()).toBe(false);
    expect(read("")).toBe(false);
    expect(read("false")).toBe(false);
    expect(read("true")).toBe(true);
  });

  it("CHAT_IDENTITY_INTAKE_ENABLED (ADR-0048) is OFF by default, for the empty string and for 'false'", () => {
    // Off is today's chat opening byte for byte; it flips only with the app release that
    // unroutes `/name`, so an unset or blank secret must never read as on.
    expect(loadServerConfig({}).CHAT_IDENTITY_INTAKE_ENABLED).toBe(false);
    expect(
      loadServerConfig({ CHAT_IDENTITY_INTAKE_ENABLED: "" }).CHAT_IDENTITY_INTAKE_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ CHAT_IDENTITY_INTAKE_ENABLED: "false" }).CHAT_IDENTITY_INTAKE_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ CHAT_IDENTITY_INTAKE_ENABLED: "true" }).CHAT_IDENTITY_INTAKE_ENABLED,
    ).toBe(true);
  });

  it("CHAT_FREE_CHAT_DISABLED (ADR-0051) is false by default — the free chat is live unless killed", () => {
    // The kill switch, not a gate: unset, blank and 'false' all leave the free chat ON (live on
    // merge, owner ruling 2026-10-06); only an explicit true restores the pre-ADR-0051 chat.
    expect(loadServerConfig({}).CHAT_FREE_CHAT_DISABLED).toBe(false);
    expect(loadServerConfig({ CHAT_FREE_CHAT_DISABLED: "" }).CHAT_FREE_CHAT_DISABLED).toBe(false);
    expect(loadServerConfig({ CHAT_FREE_CHAT_DISABLED: "false" }).CHAT_FREE_CHAT_DISABLED).toBe(
      false,
    );
    expect(loadServerConfig({ CHAT_FREE_CHAT_DISABLED: "true" }).CHAT_FREE_CHAT_DISABLED).toBe(
      true,
    );
  });

  it("CHAT_TRADE_OFFER_BEFORE_MODEL_ENABLED (fix F3) is OFF by default and for the empty string", () => {
    // Off must be today's interview: the trade-gate Haan turn calls the model.
    const read = (value?: string) =>
      loadServerConfig(value === undefined ? {} : { CHAT_TRADE_OFFER_BEFORE_MODEL_ENABLED: value })
        .CHAT_TRADE_OFFER_BEFORE_MODEL_ENABLED;
    expect(read()).toBe(false);
    expect(read("")).toBe(false);
    expect(read("false")).toBe(false);
    expect(read("true")).toBe(true);
  });
  it("FORM_TYPED_TENURE_DERIVE_ENABLED (fix Q10) is OFF by default and for the empty string", () => {
    // Off must be today's form exactly: a typed tenure answer resolves no experience gate.
    expect(loadServerConfig({}).FORM_TYPED_TENURE_DERIVE_ENABLED).toBe(false);
    expect(
      loadServerConfig({ FORM_TYPED_TENURE_DERIVE_ENABLED: "" }).FORM_TYPED_TENURE_DERIVE_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ FORM_TYPED_TENURE_DERIVE_ENABLED: "false" })
        .FORM_TYPED_TENURE_DERIVE_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ FORM_TYPED_TENURE_DERIVE_ENABLED: "true" })
        .FORM_TYPED_TENURE_DERIVE_ENABLED,
    ).toBe(true);
  });
  it("FORM_TENURE_MONTHS_ENABLED (#2753 item 2) is OFF by default and for the empty string", () => {
    // Off must be today's derivation exactly: a form worker's skills read 0 months.
    const read = (value?: string): boolean =>
      loadServerConfig(value === undefined ? {} : { FORM_TENURE_MONTHS_ENABLED: value })
        .FORM_TENURE_MONTHS_ENABLED;
    expect(read()).toBe(false);
    expect(read("")).toBe(false);
    expect(read("false")).toBe(false);
    expect(read("0")).toBe(false);
    expect(read("true")).toBe(true);
    expect(read("1")).toBe(true);
    expect(() => read("yes")).toThrow();
  });
  it.each(["RESUME_OPTION_MAP_REQUIRES_AUTOFILL"] as const)(
    "%s (audit fix F4) is OFF by default and for the empty string — today's behaviour",
    (name) => {
      // It stops a model call whose output nothing uses. Off must be the call running exactly
      // as before, for unset, blank (compose's `:-` on an absent secret) and 'false' alike.
      expect(loadServerConfig({})[name]).toBe(false);
      expect(loadServerConfig({ [name]: "" })[name]).toBe(false);
      expect(loadServerConfig({ [name]: "false" })[name]).toBe(false);
      expect(loadServerConfig({ [name]: "true" })[name]).toBe(true);
    },
  );

  it("RESUME_SKINS_ENABLED (#1801) is OFF by default and for the empty string", () => {
    // Off means nothing touches `worker_resume_skin` (migration 0128), which is what makes a
    // deploy ahead of that migration safe — so the default is load-bearing, not cosmetic.
    expect(loadServerConfig({}).RESUME_SKINS_ENABLED).toBe(false);
    expect(loadServerConfig({ RESUME_SKINS_ENABLED: "" }).RESUME_SKINS_ENABLED).toBe(false);
    expect(loadServerConfig({ RESUME_SKINS_ENABLED: "true" }).RESUME_SKINS_ENABLED).toBe(true);
  });

  it("PAYER_APPLICANT_STAGES_ENABLED is ON by default (#2737); an explicit false/blank is the kill switch", () => {
    // On since #2737: the saved board must write and filter without a client opt-in. Migration
    // 0134 is applied in production. An explicit blank (`VAR=`) reads as OFF, and the deployed
    // compose file uses `${VAR:-true}` so an absent/empty secret still resolves to ON.
    expect(loadServerConfig({}).PAYER_APPLICANT_STAGES_ENABLED).toBe(true);
    expect(
      loadServerConfig({ PAYER_APPLICANT_STAGES_ENABLED: "" }).PAYER_APPLICANT_STAGES_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ PAYER_APPLICANT_STAGES_ENABLED: "false" }).PAYER_APPLICANT_STAGES_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ PAYER_APPLICANT_STAGES_ENABLED: "true" }).PAYER_APPLICANT_STAGES_ENABLED,
    ).toBe(true);
    expect(
      loadServerConfig({ PAYER_APPLICANT_STAGES_ENABLED: "0" }).PAYER_APPLICANT_STAGES_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ PAYER_APPLICANT_STAGES_ENABLED: "1" }).PAYER_APPLICANT_STAGES_ENABLED,
    ).toBe(true);
  });

  it("LEVEL_NEEDED_SORT_ENABLED (engine v1.1, ADR-0061) is OFF by default and for the empty string", () => {
    // Off is today's applicant list exactly; the CEO turns it on (30 Oct ruling Q4).
    expect(loadServerConfig({}).LEVEL_NEEDED_SORT_ENABLED).toBe(false);
    expect(loadServerConfig({ LEVEL_NEEDED_SORT_ENABLED: "" }).LEVEL_NEEDED_SORT_ENABLED).toBe(
      false,
    );
    expect(loadServerConfig({ LEVEL_NEEDED_SORT_ENABLED: "0" }).LEVEL_NEEDED_SORT_ENABLED).toBe(
      false,
    );
    expect(loadServerConfig({ LEVEL_NEEDED_SORT_ENABLED: "true" }).LEVEL_NEEDED_SORT_ENABLED).toBe(
      true,
    );
    expect(() => loadServerConfig({ LEVEL_NEEDED_SORT_ENABLED: "yes" })).toThrow();
  });

  it("REFERRAL_HELPER_NAME_ENABLED (#2753 item 12) is OFF by default and for the empty string", () => {
    // Off is a 404 that reads nothing; the owner turns it on.
    expect(loadServerConfig({}).REFERRAL_HELPER_NAME_ENABLED).toBe(false);
    expect(
      loadServerConfig({ REFERRAL_HELPER_NAME_ENABLED: "" }).REFERRAL_HELPER_NAME_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ REFERRAL_HELPER_NAME_ENABLED: "0" }).REFERRAL_HELPER_NAME_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ REFERRAL_HELPER_NAME_ENABLED: "false" }).REFERRAL_HELPER_NAME_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ REFERRAL_HELPER_NAME_ENABLED: "1" }).REFERRAL_HELPER_NAME_ENABLED,
    ).toBe(true);
    expect(
      loadServerConfig({ REFERRAL_HELPER_NAME_ENABLED: "true" }).REFERRAL_HELPER_NAME_ENABLED,
    ).toBe(true);
    expect(() => loadServerConfig({ REFERRAL_HELPER_NAME_ENABLED: "yes" })).toThrow();
  });

  it("AVAILABILITY_ANSWERS_V2_ENABLED (#2753 item 3) is OFF by default and for the empty string", () => {
    // Off is today's availability options exactly; writes accept both sets either way.
    expect(loadServerConfig({}).AVAILABILITY_ANSWERS_V2_ENABLED).toBe(false);
    expect(
      loadServerConfig({ AVAILABILITY_ANSWERS_V2_ENABLED: "" }).AVAILABILITY_ANSWERS_V2_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ AVAILABILITY_ANSWERS_V2_ENABLED: "0" }).AVAILABILITY_ANSWERS_V2_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ AVAILABILITY_ANSWERS_V2_ENABLED: "false" })
        .AVAILABILITY_ANSWERS_V2_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ AVAILABILITY_ANSWERS_V2_ENABLED: "1" }).AVAILABILITY_ANSWERS_V2_ENABLED,
    ).toBe(true);
    expect(
      loadServerConfig({ AVAILABILITY_ANSWERS_V2_ENABLED: "true" }).AVAILABILITY_ANSWERS_V2_ENABLED,
    ).toBe(true);
    expect(() => loadServerConfig({ AVAILABILITY_ANSWERS_V2_ENABLED: "yes" })).toThrow();
  });

  it("WORKER_ACTIVITY_ENABLED (#2753) is OFF by default and for the empty string", () => {
    // Off is today exactly: nothing reads or writes worker_activity (migration 0168).
    expect(loadServerConfig({}).WORKER_ACTIVITY_ENABLED).toBe(false);
    expect(loadServerConfig({ WORKER_ACTIVITY_ENABLED: "" }).WORKER_ACTIVITY_ENABLED).toBe(false);
    expect(loadServerConfig({ WORKER_ACTIVITY_ENABLED: "0" }).WORKER_ACTIVITY_ENABLED).toBe(false);
    expect(loadServerConfig({ WORKER_ACTIVITY_ENABLED: "true" }).WORKER_ACTIVITY_ENABLED).toBe(
      true,
    );
    expect(() => loadServerConfig({ WORKER_ACTIVITY_ENABLED: "yes" })).toThrow();
  });

  it("NOT_RECENTLY_ACTIVE_DAYS (#2753) defaults to 90 and refuses anything under 1", () => {
    expect(loadServerConfig({}).NOT_RECENTLY_ACTIVE_DAYS).toBe(90);
    expect(loadServerConfig({ NOT_RECENTLY_ACTIVE_DAYS: "30" }).NOT_RECENTLY_ACTIVE_DAYS).toBe(30);
    // 0 would mark everyone not active today; a typo must fail the boot, not mark a whole list.
    expect(() => loadServerConfig({ NOT_RECENTLY_ACTIVE_DAYS: "0" })).toThrow();
    expect(() => loadServerConfig({ NOT_RECENTLY_ACTIVE_DAYS: "1.5" })).toThrow();
  });

  it("SEARCH_EXIT_ENABLED (#2753 item 6, leave company search) is OFF by default and for the empty string", () => {
    // Off is today exactly: the worker routes 404 and nothing reads `worker_search_exits`.
    expect(loadServerConfig({}).SEARCH_EXIT_ENABLED).toBe(false);
    expect(loadServerConfig({ SEARCH_EXIT_ENABLED: "" }).SEARCH_EXIT_ENABLED).toBe(false);
    expect(loadServerConfig({ SEARCH_EXIT_ENABLED: "0" }).SEARCH_EXIT_ENABLED).toBe(false);
    expect(loadServerConfig({ SEARCH_EXIT_ENABLED: "false" }).SEARCH_EXIT_ENABLED).toBe(false);
    expect(loadServerConfig({ SEARCH_EXIT_ENABLED: "1" }).SEARCH_EXIT_ENABLED).toBe(true);
    expect(loadServerConfig({ SEARCH_EXIT_ENABLED: "true" }).SEARCH_EXIT_ENABLED).toBe(true);
    expect(() => loadServerConfig({ SEARCH_EXIT_ENABLED: "yes" })).toThrow();
  });

  it("HIRE_RECORDS_ENABLED (#2753 item 9) is OFF by default and for the empty string", () => {
    // Off: nothing reads or writes `hires`, and GET /admin/hires is a 404.
    expect(loadServerConfig({}).HIRE_RECORDS_ENABLED).toBe(false);
    expect(loadServerConfig({ HIRE_RECORDS_ENABLED: "" }).HIRE_RECORDS_ENABLED).toBe(false);
    expect(loadServerConfig({ HIRE_RECORDS_ENABLED: "0" }).HIRE_RECORDS_ENABLED).toBe(false);
    expect(loadServerConfig({ HIRE_RECORDS_ENABLED: "true" }).HIRE_RECORDS_ENABLED).toBe(true);
    expect(() => loadServerConfig({ HIRE_RECORDS_ENABLED: "yes" })).toThrow();
  });

  it("ADMIN_NUMBERS_ENABLED (#2755) is OFF by default and for the empty string", () => {
    // Off: every /admin/numbers/* route is a neutral 404 before any query.
    expect(loadServerConfig({}).ADMIN_NUMBERS_ENABLED).toBe(false);
    expect(loadServerConfig({ ADMIN_NUMBERS_ENABLED: "" }).ADMIN_NUMBERS_ENABLED).toBe(false);
    expect(loadServerConfig({ ADMIN_NUMBERS_ENABLED: "0" }).ADMIN_NUMBERS_ENABLED).toBe(false);
    expect(loadServerConfig({ ADMIN_NUMBERS_ENABLED: "false" }).ADMIN_NUMBERS_ENABLED).toBe(false);
    expect(loadServerConfig({ ADMIN_NUMBERS_ENABLED: "true" }).ADMIN_NUMBERS_ENABLED).toBe(true);
    expect(loadServerConfig({ ADMIN_NUMBERS_ENABLED: "1" }).ADMIN_NUMBERS_ENABLED).toBe(true);
    expect(() => loadServerConfig({ ADMIN_NUMBERS_ENABLED: "yes" })).toThrow();
  });

  it("ADMIN_JOB_AUDIENCE_ENABLED (#2956) is OFF by default and for the empty string", () => {
    // Off: every /admin/postings/audience route is a neutral 404 before any query.
    const read = (v?: string) =>
      loadServerConfig(v === undefined ? {} : { ADMIN_JOB_AUDIENCE_ENABLED: v })
        .ADMIN_JOB_AUDIENCE_ENABLED;
    expect(read()).toBe(false);
    expect(read("")).toBe(false);
    expect(read("0")).toBe(false);
    expect(read("false")).toBe(false);
    expect(read("true")).toBe(true);
    expect(read("1")).toBe(true);
    expect(() => loadServerConfig({ ADMIN_JOB_AUDIENCE_ENABLED: "yes" })).toThrow();
  });

  it("COMPANY_APPROVAL_GATE_ENABLED (#3285) is OFF by default and for the empty string", () => {
    // Off: no publish reads the company's approval and no worker or student read hides a job.
    const read = (v?: string) =>
      loadServerConfig(v === undefined ? {} : { COMPANY_APPROVAL_GATE_ENABLED: v })
        .COMPANY_APPROVAL_GATE_ENABLED;
    expect(read()).toBe(false);
    expect(read("")).toBe(false);
    expect(read("0")).toBe(false);
    expect(read("false")).toBe(false);
    expect(read("true")).toBe(true);
    expect(read("1")).toBe(true);
    expect(() => loadServerConfig({ COMPANY_APPROVAL_GATE_ENABLED: "yes" })).toThrow();
  });

  it("STUDENT_MOVE_ENABLED (#2887) is OFF by default and for the empty string", () => {
    // Off: nothing names the student-move tables and every /admin/students/* route is a 404.
    expect(loadServerConfig({}).STUDENT_MOVE_ENABLED).toBe(false);
    expect(loadServerConfig({ STUDENT_MOVE_ENABLED: "" }).STUDENT_MOVE_ENABLED).toBe(false);
    expect(loadServerConfig({ STUDENT_MOVE_ENABLED: "false" }).STUDENT_MOVE_ENABLED).toBe(false);
    expect(loadServerConfig({ STUDENT_MOVE_ENABLED: "true" }).STUDENT_MOVE_ENABLED).toBe(true);
    expect(loadServerConfig({ STUDENT_MOVE_ENABLED: "1" }).STUDENT_MOVE_ENABLED).toBe(true);
    expect(() => loadServerConfig({ STUDENT_MOVE_ENABLED: "yes" })).toThrow();
  });

  it("STUDENT_MOVE_CONSENT_ENABLED (#3125) is OFF by default and for the empty string", () => {
    // Off: the three /student-move/consent routes are a 404 and nothing names the table.
    const key = "STUDENT_MOVE_CONSENT_ENABLED";
    expect(loadServerConfig({})[key]).toBe(false);
    expect(loadServerConfig({ [key]: "" })[key]).toBe(false);
    expect(loadServerConfig({ [key]: "false" })[key]).toBe(false);
    expect(loadServerConfig({ [key]: "true" })[key]).toBe(true);
    expect(loadServerConfig({ [key]: "1" })[key]).toBe(true);
    expect(() => loadServerConfig({ [key]: "yes" })).toThrow();
  });

  it("CAMPUS_CANDIDATE_MOVE_ENABLED (#3127) is OFF by default and for the empty string", () => {
    // Off: the outside-candidate consent text is a 404 and the import holds every external line.
    const key = "CAMPUS_CANDIDATE_MOVE_ENABLED";
    expect(loadServerConfig({})[key]).toBe(false);
    expect(loadServerConfig({ [key]: "" })[key]).toBe(false);
    expect(loadServerConfig({ [key]: "false" })[key]).toBe(false);
    expect(loadServerConfig({ [key]: "true" })[key]).toBe(true);
    expect(loadServerConfig({ [key]: "1" })[key]).toBe(true);
    expect(() => loadServerConfig({ [key]: "yes" })).toThrow();
  });

  it("STUDENT_RESUME_IMPORT_ENABLED (#3125 item 4) is OFF by default and for the empty string", () => {
    // Off: the student-résumé sweep queues no parse and the import counts resume_switch_off.
    const key = "STUDENT_RESUME_IMPORT_ENABLED";
    expect(loadServerConfig({})[key]).toBe(false);
    expect(loadServerConfig({ [key]: "" })[key]).toBe(false);
    expect(loadServerConfig({ [key]: "false" })[key]).toBe(false);
    expect(loadServerConfig({ [key]: "true" })[key]).toBe(true);
    expect(loadServerConfig({ [key]: "1" })[key]).toBe(true);
    expect(() => loadServerConfig({ [key]: "yes" })).toThrow();
  });

  it("CAMPUS_RESUME_LINK_ENABLED (#3119) is OFF by default and for the empty string", () => {
    // Off: every disclosure is today's BadaBhai résumé and Campus is never called.
    const key = "CAMPUS_RESUME_LINK_ENABLED";
    expect(loadServerConfig({})[key]).toBe(false);
    expect(loadServerConfig({ [key]: "" })[key]).toBe(false);
    expect(loadServerConfig({ [key]: "false" })[key]).toBe(false);
    expect(loadServerConfig({ [key]: "true" })[key]).toBe(true);
    expect(loadServerConfig({ [key]: "1" })[key]).toBe(true);
    expect(() => loadServerConfig({ [key]: "yes" })).toThrow();
  });

  it("CAMPUS_OUTBOUND_* (#3119): an absent or empty token is unset, a short one fails boot", () => {
    for (const env of [{}, { CAMPUS_OUTBOUND_SERVICE_TOKEN: "" }]) {
      expect(loadServerConfig(env).CAMPUS_OUTBOUND_SERVICE_TOKEN).toBeUndefined();
    }
    expect(() => loadServerConfig({ CAMPUS_OUTBOUND_SERVICE_TOKEN: "short" })).toThrow();
    expect(
      loadServerConfig({ CAMPUS_OUTBOUND_SERVICE_TOKEN: "a".repeat(32) })
        .CAMPUS_OUTBOUND_SERVICE_TOKEN,
    ).toBe("a".repeat(32));
    for (const env of [{}, { CAMPUS_OUTBOUND_TIMEOUT_MS: "" }]) {
      expect(loadServerConfig(env).CAMPUS_OUTBOUND_TIMEOUT_MS).toBe(5_000);
    }
  });

  it("NUMBERS_FREEZE_AFTER_DAYS (#2755 part B) defaults to 3 (also when empty) and is at least 1", () => {
    expect(loadServerConfig({}).NUMBERS_FREEZE_AFTER_DAYS).toBe(3);
    expect(loadServerConfig({ NUMBERS_FREEZE_AFTER_DAYS: "" }).NUMBERS_FREEZE_AFTER_DAYS).toBe(3);
    expect(loadServerConfig({ NUMBERS_FREEZE_AFTER_DAYS: "7" }).NUMBERS_FREEZE_AFTER_DAYS).toBe(7);
    expect(loadServerConfig({ NUMBERS_FREEZE_AFTER_DAYS: "1" }).NUMBERS_FREEZE_AFTER_DAYS).toBe(1);
    for (const bad of ["0", "-3", "2.5", "three"]) {
      expect(() => loadServerConfig({ NUMBERS_FREEZE_AFTER_DAYS: bad }), bad).toThrow();
    }
  });

  it("PAY_ON_JOINING_RECORDS_ENABLED (#2753 item 11) is OFF by default and for the empty string", () => {
    // Off is today exactly: every pay-on-joining route is a 404 and nothing touches the table.
    expect(loadServerConfig({}).PAY_ON_JOINING_RECORDS_ENABLED).toBe(false);
    expect(
      loadServerConfig({ PAY_ON_JOINING_RECORDS_ENABLED: "" }).PAY_ON_JOINING_RECORDS_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ PAY_ON_JOINING_RECORDS_ENABLED: "0" }).PAY_ON_JOINING_RECORDS_ENABLED,
    ).toBe(false);
    expect(
      loadServerConfig({ PAY_ON_JOINING_RECORDS_ENABLED: "true" }).PAY_ON_JOINING_RECORDS_ENABLED,
    ).toBe(true);
    expect(() => loadServerConfig({ PAY_ON_JOINING_RECORDS_ENABLED: "yes" })).toThrow();
  });

  it("POJ_PARTNER_SHARE_PERCENT (#2753 item 11) defaults to 70, also for the empty string, and takes 0..100 only", () => {
    expect(loadServerConfig({}).POJ_PARTNER_SHARE_PERCENT).toBe(70);
    expect(loadServerConfig({ POJ_PARTNER_SHARE_PERCENT: "" }).POJ_PARTNER_SHARE_PERCENT).toBe(70);
    expect(loadServerConfig({ POJ_PARTNER_SHARE_PERCENT: " " }).POJ_PARTNER_SHARE_PERCENT).toBe(70);
    // Both ends are real settings: 0 (the partner is owed nothing) and 100 (all of it).
    expect(loadServerConfig({ POJ_PARTNER_SHARE_PERCENT: "0" }).POJ_PARTNER_SHARE_PERCENT).toBe(0);
    expect(loadServerConfig({ POJ_PARTNER_SHARE_PERCENT: "100" }).POJ_PARTNER_SHARE_PERCENT).toBe(
      100,
    );
    expect(loadServerConfig({ POJ_PARTNER_SHARE_PERCENT: "65" }).POJ_PARTNER_SHARE_PERCENT).toBe(
      65,
    );
    for (const bad of ["-1", "101", "70.5", "70%", "seventy"]) {
      expect(() => loadServerConfig({ POJ_PARTNER_SHARE_PERCENT: bad }), bad).toThrow();
    }
  });

  describe("the company follow-up (#2753 item 10)", () => {
    it("UNLOCK_FOLLOWUP_ENABLED is OFF by default and for the empty string", () => {
      // Off: both routes are a 404 and nothing reads or writes `unlock_outcomes`.
      expect(loadServerConfig({}).UNLOCK_FOLLOWUP_ENABLED).toBe(false);
      expect(loadServerConfig({ UNLOCK_FOLLOWUP_ENABLED: "" }).UNLOCK_FOLLOWUP_ENABLED).toBe(false);
      expect(loadServerConfig({ UNLOCK_FOLLOWUP_ENABLED: "0" }).UNLOCK_FOLLOWUP_ENABLED).toBe(
        false,
      );
      expect(loadServerConfig({ UNLOCK_FOLLOWUP_ENABLED: "true" }).UNLOCK_FOLLOWUP_ENABLED).toBe(
        true,
      );
      expect(() => loadServerConfig({ UNLOCK_FOLLOWUP_ENABLED: "yes" })).toThrow();
    });

    it("UNLOCK_FOLLOWUP_AFTER_DAYS defaults to 7 (also when empty) and is at least 1", () => {
      expect(loadServerConfig({}).UNLOCK_FOLLOWUP_AFTER_DAYS).toBe(7);
      expect(loadServerConfig({ UNLOCK_FOLLOWUP_AFTER_DAYS: "" }).UNLOCK_FOLLOWUP_AFTER_DAYS).toBe(
        7,
      );
      expect(
        loadServerConfig({ UNLOCK_FOLLOWUP_AFTER_DAYS: "14" }).UNLOCK_FOLLOWUP_AFTER_DAYS,
      ).toBe(14);
      expect(loadServerConfig({ UNLOCK_FOLLOWUP_AFTER_DAYS: "1" }).UNLOCK_FOLLOWUP_AFTER_DAYS).toBe(
        1,
      );
      for (const bad of ["0", "-3", "2.5", "seven"]) {
        expect(() => loadServerConfig({ UNLOCK_FOLLOWUP_AFTER_DAYS: bad })).toThrow();
      }
    });

    it("PAYER_UNLOCK_OUTCOME_MAX_PER_HOUR defaults to 600 and must be positive", () => {
      expect(loadServerConfig({}).PAYER_UNLOCK_OUTCOME_MAX_PER_HOUR).toBe(600);
      expect(
        loadServerConfig({ PAYER_UNLOCK_OUTCOME_MAX_PER_HOUR: "50" })
          .PAYER_UNLOCK_OUTCOME_MAX_PER_HOUR,
      ).toBe(50);
      expect(() => loadServerConfig({ PAYER_UNLOCK_OUTCOME_MAX_PER_HOUR: "0" })).toThrow();
    });

    it("PAYER_ORDER_STATUS_MAX_PER_HOUR (#3170) defaults to 600 and must be positive", () => {
      expect(loadServerConfig({}).PAYER_ORDER_STATUS_MAX_PER_HOUR).toBe(600);
      expect(
        loadServerConfig({ PAYER_ORDER_STATUS_MAX_PER_HOUR: "50" }).PAYER_ORDER_STATUS_MAX_PER_HOUR,
      ).toBe(50);
      expect(() => loadServerConfig({ PAYER_ORDER_STATUS_MAX_PER_HOUR: "0" })).toThrow();
    });
  });

  describe("the nightly credit balance audit (#2774)", () => {
    it("CREDIT_BALANCE_AUDIT_ENABLED is OFF by default and for the empty string", () => {
      // Off: the daily tick returns at once without a query.
      expect(loadServerConfig({}).CREDIT_BALANCE_AUDIT_ENABLED).toBe(false);
      expect(loadServerConfig({ CREDIT_BALANCE_AUDIT_ENABLED: "" }).CREDIT_BALANCE_AUDIT_ENABLED).toBe(false);
      expect(loadServerConfig({ CREDIT_BALANCE_AUDIT_ENABLED: "0" }).CREDIT_BALANCE_AUDIT_ENABLED).toBe(false);
      expect(loadServerConfig({ CREDIT_BALANCE_AUDIT_ENABLED: "true" }).CREDIT_BALANCE_AUDIT_ENABLED).toBe(true);
      expect(() => loadServerConfig({ CREDIT_BALANCE_AUDIT_ENABLED: "yes" })).toThrow();
    });
  });

  describe("the nightly Razorpay reconciliation (#2773)", () => {
    it("RAZORPAY_RECONCILE_ENABLED is OFF by default and for the empty string", () => {
      // Off: the daily tick returns at once without a provider call or a query.
      expect(loadServerConfig({}).RAZORPAY_RECONCILE_ENABLED).toBe(false);
      expect(loadServerConfig({ RAZORPAY_RECONCILE_ENABLED: "" }).RAZORPAY_RECONCILE_ENABLED).toBe(false);
      expect(loadServerConfig({ RAZORPAY_RECONCILE_ENABLED: "0" }).RAZORPAY_RECONCILE_ENABLED).toBe(false);
      expect(loadServerConfig({ RAZORPAY_RECONCILE_ENABLED: "true" }).RAZORPAY_RECONCILE_ENABLED).toBe(true);
      expect(() => loadServerConfig({ RAZORPAY_RECONCILE_ENABLED: "yes" })).toThrow();
    });

    it("PAYMENT_ALERT_EMAIL_TO (PL-K21) is empty by default: no payment alert email", () => {
      expect(loadServerConfig({}).PAYMENT_ALERT_EMAIL_TO).toBe("");
      expect(loadServerConfig({ PAYMENT_ALERT_EMAIL_TO: "" }).PAYMENT_ALERT_EMAIL_TO).toBe("");
      expect(
        loadServerConfig({ PAYMENT_ALERT_EMAIL_TO: "a@example.com, b@example.com" })
          .PAYMENT_ALERT_EMAIL_TO,
      ).toBe("a@example.com, b@example.com");
    });
  });

  describe("the daily flow check (#2890)", () => {
    it("FLOW_CHECK_ENABLED is OFF by default and for the empty string", () => {
      expect(loadServerConfig({}).FLOW_CHECK_ENABLED).toBe(false);
      expect(loadServerConfig({ FLOW_CHECK_ENABLED: "" }).FLOW_CHECK_ENABLED).toBe(false);
      expect(loadServerConfig({ FLOW_CHECK_ENABLED: "true" }).FLOW_CHECK_ENABLED).toBe(true);
      expect(() => loadServerConfig({ FLOW_CHECK_ENABLED: "yes" })).toThrow();
    });

    it("FLOW_CHECK_THRESHOLDS unset or empty is every default", () => {
      expect(loadServerConfig({}).FLOW_CHECK_THRESHOLDS).toEqual(FLOW_CHECK_THRESHOLD_DEFAULTS);
      expect(loadServerConfig({ FLOW_CHECK_THRESHOLDS: "  " }).FLOW_CHECK_THRESHOLDS).toEqual(
        FLOW_CHECK_THRESHOLD_DEFAULTS,
      );
      // The two counts that only Campus can see, and the review wait, have sane defaults.
      expect(FLOW_CHECK_THRESHOLD_DEFAULTS.review_wait_hours).toBe(48);
      expect(FLOW_CHECK_THRESHOLD_DEFAULTS.untouched_max).toBeNull();
    });

    it("a pair overrides its key alone; `off` turns a maximum off", () => {
      const t = loadServerConfig({
        FLOW_CHECK_THRESHOLDS: "review_wait_hours=72, zero_reach_max=5,campus_unlinked_max=off",
      }).FLOW_CHECK_THRESHOLDS;
      expect(t.review_wait_hours).toBe(72);
      expect(t.zero_reach_max).toBe(5);
      expect(t.campus_unlinked_max).toBeNull();
      expect(t.untouched_hours).toBe(FLOW_CHECK_THRESHOLD_DEFAULTS.untouched_hours);
    });

    it.each([
      ["review_wait_hours=0", "hours"],
      ["review_wait_hours=721", "hours"],
      ["review_wait_hours=off", "hours"],
      ["zero_reach_max=100001", "0 to"],
      ["zero_reach_max=-1", "key=value"],
      ["zero_reach_max=1.5", "key=value"],
      ["zero_reach_maximum=1", "unknown key"],
      ["zero_reach_max=1,zero_reach_max=2", "twice"],
      ["zero_reach_max", "key=value"],
      ["zero_reach_max=1,", "key=value"],
    ])("refuses %s at boot", (value, why) => {
      expect(() => loadServerConfig({ FLOW_CHECK_THRESHOLDS: value })).toThrow(why);
      expect(() => parseFlowCheckThresholds(value)).toThrow(why);
    });

    it("FLOW_SYNTHETIC_RUN_ENABLED (#2967) is OFF by default and for the empty string", () => {
      expect(loadServerConfig({}).FLOW_SYNTHETIC_RUN_ENABLED).toBe(false);
      expect(loadServerConfig({ FLOW_SYNTHETIC_RUN_ENABLED: "" }).FLOW_SYNTHETIC_RUN_ENABLED).toBe(
        false,
      );
      expect(
        loadServerConfig({ FLOW_SYNTHETIC_RUN_ENABLED: "true" }).FLOW_SYNTHETIC_RUN_ENABLED,
      ).toBe(true);
      expect(() => loadServerConfig({ FLOW_SYNTHETIC_RUN_ENABLED: "yes" })).toThrow();
    });

    it("every key is either an hours key or a maximum", () => {
      for (const key of FLOW_CHECK_THRESHOLD_KEYS) {
        expect(key.endsWith("_hours") || key.endsWith("_max"), key).toBe(true);
      }
    });
  });

  describe("end dates on the placement team's waivers (#2778)", () => {
    it("RVM_WAIVER_END_DATES_ENABLED is OFF by default and for the empty string", () => {
      // Off: nothing names rvm_waiver_end_dates and every waiver runs until it is cleared.
      expect(loadServerConfig({}).RVM_WAIVER_END_DATES_ENABLED).toBe(false);
      expect(loadServerConfig({ RVM_WAIVER_END_DATES_ENABLED: "" }).RVM_WAIVER_END_DATES_ENABLED).toBe(false);
      expect(loadServerConfig({ RVM_WAIVER_END_DATES_ENABLED: "0" }).RVM_WAIVER_END_DATES_ENABLED).toBe(false);
      expect(loadServerConfig({ RVM_WAIVER_END_DATES_ENABLED: "true" }).RVM_WAIVER_END_DATES_ENABLED).toBe(true);
      expect(() => loadServerConfig({ RVM_WAIVER_END_DATES_ENABLED: "yes" })).toThrow();
    });
  });

  describe('the monthly "still looking?" check (#2753 item 5)', () => {
    it.each(["STILL_LOOKING_CHECK_ENABLED", "STILL_LOOKING_PUSH_ENABLED"] as const)(
      "%s is OFF by default and for the empty string",
      (key) => {
        // Off: the check's routes are a 404 / the prompt never pushes.
        expect(loadServerConfig({})[key]).toBe(false);
        expect(loadServerConfig({ [key]: "" })[key]).toBe(false);
        expect(loadServerConfig({ [key]: "0" })[key]).toBe(false);
        expect(loadServerConfig({ [key]: "true" })[key]).toBe(true);
        expect(() => loadServerConfig({ [key]: "yes" })).toThrow();
      },
    );

    it("the two switches are independent: the push switch alone turns nothing else on", () => {
      const pushOnly = loadServerConfig({ STILL_LOOKING_PUSH_ENABLED: "true" });
      expect(pushOnly.STILL_LOOKING_PUSH_ENABLED).toBe(true);
      expect(pushOnly.STILL_LOOKING_CHECK_ENABLED).toBe(false);
    });

    it("STILL_LOOKING_EVERY_DAYS defaults to 30 (also when empty) and is at least 7", () => {
      expect(loadServerConfig({}).STILL_LOOKING_EVERY_DAYS).toBe(30);
      expect(loadServerConfig({ STILL_LOOKING_EVERY_DAYS: "" }).STILL_LOOKING_EVERY_DAYS).toBe(30);
      expect(loadServerConfig({ STILL_LOOKING_EVERY_DAYS: "7" }).STILL_LOOKING_EVERY_DAYS).toBe(7);
      expect(loadServerConfig({ STILL_LOOKING_EVERY_DAYS: "45" }).STILL_LOOKING_EVERY_DAYS).toBe(
        45,
      );
      for (const bad of ["6", "0", "-30", "30.5", "thirty", "30d"]) {
        expect(() => loadServerConfig({ STILL_LOOKING_EVERY_DAYS: bad }), bad).toThrow();
      }
    });
  });

  describe("the Campus link (#2752)", () => {
    const HASH_A = "a".repeat(64);
    const HASH_B = "B".repeat(64);

    it("CAMPUS_LINK_ENABLED is OFF by default and for the empty string", () => {
      expect(loadServerConfig({}).CAMPUS_LINK_ENABLED).toBe(false);
      expect(loadServerConfig({ CAMPUS_LINK_ENABLED: "" }).CAMPUS_LINK_ENABLED).toBe(false);
      expect(loadServerConfig({ CAMPUS_LINK_ENABLED: "true" }).CAMPUS_LINK_ENABLED).toBe(true);
      expect(() => loadServerConfig({ CAMPUS_LINK_ENABLED: "yes" })).toThrow();
    });

    it("CAMPUS_SERVICE_TOKEN_SHA256S reads absent and empty as no hashes, so nobody authenticates", () => {
      expect(loadServerConfig({}).CAMPUS_SERVICE_TOKEN_SHA256S).toEqual([]);
      expect(
        loadServerConfig({ CAMPUS_SERVICE_TOKEN_SHA256S: "" }).CAMPUS_SERVICE_TOKEN_SHA256S,
      ).toEqual([]);
    });

    it("CAMPUS_SERVICE_TOKEN_SHA256S keeps two hashes for a rotation, lower-cased and trimmed", () => {
      expect(
        loadServerConfig({ CAMPUS_SERVICE_TOKEN_SHA256S: ` ${HASH_A} , ${HASH_B} ` })
          .CAMPUS_SERVICE_TOKEN_SHA256S,
      ).toEqual([HASH_A, HASH_B.toLowerCase()]);
    });

    it("CAMPUS_SERVICE_TOKEN_SHA256S fails boot on a malformed entry or a third hash", () => {
      expect(() => loadServerConfig({ CAMPUS_SERVICE_TOKEN_SHA256S: "not-a-hash" })).toThrow();
      expect(() =>
        loadServerConfig({ CAMPUS_SERVICE_TOKEN_SHA256S: `${HASH_A},${HASH_A},${HASH_A}` }),
      ).toThrow();
    });

    it("CAMPUS_SERVICE_ALLOWED_IPS reads empty as no address, and fails boot on a non-address", () => {
      expect(loadServerConfig({}).CAMPUS_SERVICE_ALLOWED_IPS).toEqual([]);
      expect(
        loadServerConfig({ CAMPUS_SERVICE_ALLOWED_IPS: "203.0.113.7, ::1" })
          .CAMPUS_SERVICE_ALLOWED_IPS,
      ).toEqual(["203.0.113.7", "::1"]);
      expect(() => loadServerConfig({ CAMPUS_SERVICE_ALLOWED_IPS: "campus.rvmcad.org" })).toThrow();
    });

    it("RVM_STUDENT_API_* read absent and empty as unset, so every Student API read fails closed", () => {
      for (const env of [{}, { RVM_STUDENT_API_BASE_URL: "", RVM_STUDENT_API_TOKEN: "" }]) {
        const cfg = loadServerConfig(env);
        expect(cfg.RVM_STUDENT_API_BASE_URL).toBeUndefined();
        expect(cfg.RVM_STUDENT_API_TOKEN).toBeUndefined();
      }
      expect(loadServerConfig({ RVM_STUDENT_API_TIMEOUT_MS: "" }).RVM_STUDENT_API_TIMEOUT_MS).toBe(
        5_000,
      );
    });

    it("RVM_CONSENT_RECHECK_SECONDS defaults to 300 when absent or empty, and refuses zero or over a day", () => {
      for (const env of [{}, { RVM_CONSENT_RECHECK_SECONDS: "" }]) {
        expect(loadServerConfig(env).RVM_CONSENT_RECHECK_SECONDS).toBe(300);
      }
      expect(
        loadServerConfig({ RVM_CONSENT_RECHECK_SECONDS: "60" }).RVM_CONSENT_RECHECK_SECONDS,
      ).toBe(60);
      expect(() => loadServerConfig({ RVM_CONSENT_RECHECK_SECONDS: "0" })).toThrow();
      expect(() => loadServerConfig({ RVM_CONSENT_RECHECK_SECONDS: "86401" })).toThrow();
    });

    it("RVM_STUDENT_API_* refuse a non-URL base and a short token at boot", () => {
      expect(() => loadServerConfig({ RVM_STUDENT_API_BASE_URL: "scheduler" })).toThrow();
      expect(() => loadServerConfig({ RVM_STUDENT_API_TOKEN: "short" })).toThrow();
    });

    it("RVM_STUDENT_API_BASE_URL is https, with plain http only for a loopback host", () => {
      expect(
        loadServerConfig({ RVM_STUDENT_API_BASE_URL: "https://scheduler.rvmcad.org" })
          .RVM_STUDENT_API_BASE_URL,
      ).toBe("https://scheduler.rvmcad.org");
      expect(
        loadServerConfig({ RVM_STUDENT_API_BASE_URL: "http://127.0.0.1:4000" })
          .RVM_STUDENT_API_BASE_URL,
      ).toBe("http://127.0.0.1:4000");
      expect(() =>
        loadServerConfig({ RVM_STUDENT_API_BASE_URL: "http://scheduler.rvmcad.org" }),
      ).toThrow();
    });

    it("CAMPUS_SERVICE_MAX_PER_MINUTE defaults to 600, also for the empty string", () => {
      expect(loadServerConfig({}).CAMPUS_SERVICE_MAX_PER_MINUTE).toBe(600);
      expect(
        loadServerConfig({ CAMPUS_SERVICE_MAX_PER_MINUTE: "" }).CAMPUS_SERVICE_MAX_PER_MINUTE,
      ).toBe(600);
      expect(() => loadServerConfig({ CAMPUS_SERVICE_MAX_PER_MINUTE: "0" })).toThrow();
    });

    it("CAMPUS_DRIVE_MAX_OPEN_REQUESTS defaults to 3 (owner ruling, #2768), also for the empty string", () => {
      expect(loadServerConfig({}).CAMPUS_DRIVE_MAX_OPEN_REQUESTS).toBe(3);
      expect(
        loadServerConfig({ CAMPUS_DRIVE_MAX_OPEN_REQUESTS: "" }).CAMPUS_DRIVE_MAX_OPEN_REQUESTS,
      ).toBe(3);
      expect(
        loadServerConfig({ CAMPUS_DRIVE_MAX_OPEN_REQUESTS: "5" }).CAMPUS_DRIVE_MAX_OPEN_REQUESTS,
      ).toBe(5);
      // Zero would refuse every request: switching the feature off is the rollout switch's job.
      expect(() => loadServerConfig({ CAMPUS_DRIVE_MAX_OPEN_REQUESTS: "0" })).toThrow();
      expect(() => loadServerConfig({ CAMPUS_DRIVE_MAX_OPEN_REQUESTS: "-1" })).toThrow();
    });
  });

  it("PAYER_APPLICANT_STAGE_MAX_PER_HOUR defaults to 600 and refuses a non-positive cap", () => {
    expect(loadServerConfig({}).PAYER_APPLICANT_STAGE_MAX_PER_HOUR).toBe(600);
    expect(
      loadServerConfig({ PAYER_APPLICANT_STAGE_MAX_PER_HOUR: "120" })
        .PAYER_APPLICANT_STAGE_MAX_PER_HOUR,
    ).toBe(120);
    // 0 would uncap nothing and refuse everything; a typo must fail the boot, not silently lock.
    expect(() => loadServerConfig({ PAYER_APPLICANT_STAGE_MAX_PER_HOUR: "0" })).toThrow();
  });

  it("RESUME_QR_SCAN_ENABLED (#1800) is OFF by default and for the empty string", () => {
    // Off means the render worker mints no `resume_qr` link (migration 0129) and the résumé QR
    // encodes the homepage exactly as before — which is what makes a deploy ahead of 0129 safe.
    expect(loadServerConfig({}).RESUME_QR_SCAN_ENABLED).toBe(false);
    expect(loadServerConfig({ RESUME_QR_SCAN_ENABLED: "" }).RESUME_QR_SCAN_ENABLED).toBe(false);
    expect(loadServerConfig({ RESUME_QR_SCAN_ENABLED: "true" }).RESUME_QR_SCAN_ENABLED).toBe(true);
  });

  it("ACCOUNT_DELETION_EVENT_IN_TX (fix A-14) is OFF by default, for the empty string and for 'false'", () => {
    // Off is today's erasure order exactly: the hard delete commits, then the event is written.
    const read = (value?: string) =>
      loadServerConfig(value === undefined ? {} : { ACCOUNT_DELETION_EVENT_IN_TX: value })
        .ACCOUNT_DELETION_EVENT_IN_TX;
    expect(read()).toBe(false);
    expect(read("")).toBe(false);
    expect(read("false")).toBe(false);
    expect(read("true")).toBe(true);
  });

  it("CONSENT_NOTICE_URL (#2753 item 13) is absent by default and for the empty string, https only", () => {
    // Absent is `notice_url: null` on GET /consent/notice: no published link yet, none invented.
    expect(loadServerConfig({}).CONSENT_NOTICE_URL).toBeUndefined();
    expect(loadServerConfig({ CONSENT_NOTICE_URL: "" }).CONSENT_NOTICE_URL).toBeUndefined();
    expect(
      loadServerConfig({ CONSENT_NOTICE_URL: "https://example.com/privacy" }).CONSENT_NOTICE_URL,
    ).toBe("https://example.com/privacy");
    // It opens in the worker's browser: a plain-http or malformed value refuses boot.
    expect(() => loadServerConfig({ CONSENT_NOTICE_URL: "http://example.com/privacy" })).toThrow();
    expect(() => loadServerConfig({ CONSENT_NOTICE_URL: "privacy notice" })).toThrow();
  });

  it("AI_RAW_PII_ENABLED (ADR-0047) is OFF by default, for the empty string and for 'false'", () => {
    // Off is the masked prompt path exactly as before. The deploy bridge exports an unset secret
    // as "", so the empty string must read as OFF rather than throw — and only an explicit
    // truthy value may arm the one switch that sends a model the worker's own words.
    expect(loadServerConfig({}).AI_RAW_PII_ENABLED).toBe(false);
    expect(loadServerConfig({ AI_RAW_PII_ENABLED: "" }).AI_RAW_PII_ENABLED).toBe(false);
    expect(loadServerConfig({ AI_RAW_PII_ENABLED: "false" }).AI_RAW_PII_ENABLED).toBe(false);
    expect(loadServerConfig({ AI_RAW_PII_ENABLED: "0" }).AI_RAW_PII_ENABLED).toBe(false);
    expect(loadServerConfig({ AI_RAW_PII_ENABLED: "true" }).AI_RAW_PII_ENABLED).toBe(true);
    expect(loadServerConfig({ AI_RAW_PII_ENABLED: "1" }).AI_RAW_PII_ENABLED).toBe(true);
    expect(() => loadServerConfig({ AI_RAW_PII_ENABLED: "yes" })).toThrow();
  });

  it("MATCH_V1_ENABLED (ADR-0036 §8, #1904) is OFF when absent, empty or 'false'", () => {
    // The deploy bridge exports an ABSENT production secret as "". That must read as OFF and
    // must not throw at boot: production's `job_reach` is empty, so ON serves an empty deck.
    expect(loadServerConfig({}).MATCH_V1_ENABLED).toBe(false);
    expect(loadServerConfig({ MATCH_V1_ENABLED: "" }).MATCH_V1_ENABLED).toBe(false);
    expect(loadServerConfig({ MATCH_V1_ENABLED: "false" }).MATCH_V1_ENABLED).toBe(false);
    expect(loadServerConfig({ MATCH_V1_ENABLED: "0" }).MATCH_V1_ENABLED).toBe(false);
    expect(loadServerConfig({ MATCH_V1_ENABLED: "true" }).MATCH_V1_ENABLED).toBe(true);
  });

  it.each(["True", "TRUE", "yes", "on", "t", "y", "False", "no", " true"])(
    "AI_RAW_PII_ENABLED=%j does not boot the api — the ai-service refuses the same values",
    (value) => {
      // ONE VARIABLE, TWO PARSERS, ONE GRAMMAR (ADR-0047 §5). pydantic's own bool reads every one
      // of these; the ai-service narrows its field to this grammar
      // (`_raw_pii_flag_in_the_apis_grammar`, pinned in tests/test_llm_input_policy.py), and the
      // deploy script refuses them before either container is recreated.
      expect(() => loadServerConfig({ AI_RAW_PII_ENABLED: value })).toThrow();
    },
  );

  it("FEED_POSTINGS_UNION_ENABLED (#1823, ADR-0049) is OFF by default, for the empty string, 'false' and '0'", () => {
    // Off is today's legacy feed and apply/skip byte for byte. The deploy bridge exports an unset
    // secret as "", so the empty string must read as OFF rather than throw at boot.
    const union = (value?: string) =>
      loadServerConfig(value === undefined ? {} : { FEED_POSTINGS_UNION_ENABLED: value })
        .FEED_POSTINGS_UNION_ENABLED;
    expect(union()).toBe(false);
    for (const off of ["", "false", "0"]) expect(union(off), off).toBe(false);
    for (const on of ["true", "1"]) expect(union(on), on).toBe(true);
    // Anything else stops the boot, which is why staging-deploy.sh refuses it first.
    expect(() => loadServerConfig({ FEED_POSTINGS_UNION_ENABLED: "yes" })).toThrow();
  });

  it("SIGNUP_AGE_GATE_ENABLED (#2541) is OFF by default, for the empty string, 'false' and '0'", () => {
    // Off keeps POST /consent/accept's contract for app builds that do not send `age_18_plus`
    // yet. The deploy bridge exports an unset secret as "", so "" must read as OFF, not throw.
    const gate = (value?: string) =>
      loadServerConfig(value === undefined ? {} : { SIGNUP_AGE_GATE_ENABLED: value })
        .SIGNUP_AGE_GATE_ENABLED;
    expect(gate()).toBe(false);
    for (const off of ["", "false", "0"]) expect(gate(off), off).toBe(false);
    for (const on of ["true", "1"]) expect(gate(on), on).toBe(true);
    expect(() => loadServerConfig({ SIGNUP_AGE_GATE_ENABLED: "yes" })).toThrow();
  });

  it("isFeedPostingsUnionEnabled is true ONLY with the union on AND Matching V1 off", () => {
    // Structurally inert under V1: the V1 feed already reads postings, and this flag must never
    // become a second V1 source (ADR-0049 S1).
    const cfg = (union: string, v1: string) =>
      loadServerConfig({ FEED_POSTINGS_UNION_ENABLED: union, MATCH_V1_ENABLED: v1 });
    expect(isFeedPostingsUnionEnabled(cfg("true", "false"))).toBe(true);
    expect(isFeedPostingsUnionEnabled(cfg("true", "true"))).toBe(false);
    expect(isFeedPostingsUnionEnabled(cfg("false", "false"))).toBe(false);
    expect(isFeedPostingsUnionEnabled(cfg("false", "true"))).toBe(false);
    expect(isFeedPostingsUnionEnabled(loadServerConfig({}))).toBe(false);
  });

  it("AGENCY_TWIN_SYNC_ENABLED (ADR-0050) is OFF by default, for the empty string, 'false' and '0'", () => {
    // The kill switch: off drives every twin to `paused`. The deploy bridge exports an unset
    // secret as "", so the empty string must read as OFF rather than throw at boot.
    const armed = (value?: string) =>
      isAgencyTwinSyncEnabled(
        loadServerConfig(value === undefined ? {} : { AGENCY_TWIN_SYNC_ENABLED: value }),
      );
    expect(armed()).toBe(false);
    for (const off of ["", "false", "0"]) expect(armed(off), off).toBe(false);
    for (const on of ["true", "1"]) expect(armed(on), on).toBe(true);
    expect(() => loadServerConfig({ AGENCY_TWIN_SYNC_ENABLED: "yes" })).toThrow();
    // Independent of the V1 gate: arming before the flip pre-stages `draft` twins.
    expect(
      isAgencyTwinSyncEnabled(
        loadServerConfig({ AGENCY_TWIN_SYNC_ENABLED: "true", MATCH_V1_ENABLED: "false" }),
      ),
    ).toBe(true);
  });

  it("PAYER_ORG_TENANCY_MODE (ADR-0053) is 'off' when unset or empty, and refuses anything but off/shadow/on", () => {
    // Off is the pre-ADR behaviour: the tenant key is the login. An empty value must read as
    // unset rather than stop the api booting (a `${VAR-}` pass-through or a box `export VAR=`).
    const mode = (value?: string) =>
      loadServerConfig(value === undefined ? {} : { PAYER_ORG_TENANCY_MODE: value })
        .PAYER_ORG_TENANCY_MODE;
    expect(mode()).toBe("off");
    expect(mode("")).toBe("off");
    for (const value of ["off", "shadow", "on"] as const) expect(mode(value)).toBe(value);
    // Case and boolean spellings are refused, not coerced: a typo must not arm the switch.
    for (const bad of ["ON", "true", "1", "enabled", " on"]) {
      expect(() => loadServerConfig({ PAYER_ORG_TENANCY_MODE: bad }), bad).toThrow();
    }
  });

  it.each([
    "JOB_AUDIENCE_ROLLOUT",
    "CAMPUS_DRIVE_REQUESTS_ROLLOUT",
    "THEME_ROLLOUT",
    "CREDIT_CHECKOUT_ROLLOUT",
    "COMPANY_PROFILE_GATE_ROLLOUT",
  ] as const)(
    "%s (#2746, #2820, #2749) is 'off' when unset, empty or blank, and refuses anything but off/pilot/on",
    (name) => {
      const mode = (value?: string) =>
        loadServerConfig(value === undefined ? {} : { [name]: value })[name];
      expect(mode()).toBe("off");
      expect(mode("")).toBe("off");
      expect(mode("  ")).toBe("off");
      for (const value of ["off", "pilot", "on"] as const) expect(mode(value)).toBe(value);
      // Case and boolean spellings are refused, not coerced: a typo must not arm the switch.
      for (const bad of ["ON", "Pilot", "true", "1", "enabled", " on"]) {
        expect(() => loadServerConfig({ [name]: bad }), bad).toThrow();
      }
    },
  );

  it("REFERRAL_SHORT_LINK_BASE accepts the interim payer-web origin and refuses a non-https one", () => {
    // #1800: staging now declares the origin that SERVES `/i/<code>`. The default stays the old
    // value only so a bare local boot validates; the refinement keeps a redirect off plain http.
    const base = "https://payer.52-66-102-53.sslip.io";
    expect(loadServerConfig({ REFERRAL_SHORT_LINK_BASE: base }).REFERRAL_SHORT_LINK_BASE).toBe(
      base,
    );
    expect(() =>
      loadServerConfig({ REFERRAL_SHORT_LINK_BASE: "http://payer.52-66-102-53.sslip.io" }),
    ).toThrow();
  });
});

describe("companion v2 flags and knobs (ADR-0046 — every switch defaults off)", () => {
  it("all five phase flags and the route-precedence flag default OFF and treat the empty string as absent", () => {
    const c = loadServerConfig({});
    expect(c.CHAT_COMPANION_V2_ENABLED).toBe(false);
    expect(c.CHAT_COMPANION_V2_EDIT_ENABLED).toBe(false);
    expect(c.CHAT_COMPANION_V2_NEW_RESUME_ENABLED).toBe(false);
    expect(c.CHAT_COMPANION_V2_FALTU_ENABLED).toBe(false);
    expect(c.CHAT_COMPANION_V2_CAREER_ENABLED).toBe(false);
    // TD146 (WP6) — its own switch, default off, so v1 stays byte-for-byte.
    expect(c.CHAT_COMPANION_V2_ROUTE_PRECEDENCE_ENABLED).toBe(false);

    const empty = loadServerConfig({
      CHAT_COMPANION_V2_ENABLED: "",
      CHAT_COMPANION_V2_EDIT_ENABLED: "",
      CHAT_COMPANION_V2_ROUTE_PRECEDENCE_ENABLED: "",
    });
    expect(empty.CHAT_COMPANION_V2_ENABLED).toBe(false);
    expect(empty.CHAT_COMPANION_V2_EDIT_ENABLED).toBe(false);
    expect(empty.CHAT_COMPANION_V2_ROUTE_PRECEDENCE_ENABLED).toBe(false);
    expect(loadServerConfig({ CHAT_COMPANION_V2_ENABLED: "true" }).CHAT_COMPANION_V2_ENABLED).toBe(
      true,
    );
    expect(
      loadServerConfig({ CHAT_COMPANION_V2_ROUTE_PRECEDENCE_ENABLED: "true" })
        .CHAT_COMPANION_V2_ROUTE_PRECEDENCE_ENABLED,
    ).toBe(true);
  });

  it("knobs default to the contracts' values and survive an empty env string (the `${VAR:-}` class)", () => {
    const c = loadServerConfig({});
    expect(c.CHAT_COMPANION_V2_ROUTER_MIN_CONFIDENCE).toBe(0.6);
    expect(c.CHAT_COMPANION_V2_EDIT_MAX_ROWS).toBe(3);
    expect(c.CHAT_COMPANION_V2_PROPOSAL_TTL_SECONDS).toBe(600);
    expect(c.CHAT_COMPANION_V2_FALTU_STRIKES).toBe(3);
    expect(c.CHAT_COMPANION_V2_FALTU_COOLDOWN_MINUTES).toBe(30);
    expect(c.CHAT_COMPANION_V2_MEMORY_TURNS).toBe(6);
    expect(c.CHAT_COMPANION_V2_MEMORY_TTL_SECONDS).toBe(1800);

    const empty = loadServerConfig({
      CHAT_COMPANION_V2_ROUTER_MIN_CONFIDENCE: "",
      CHAT_COMPANION_V2_EDIT_MAX_ROWS: "",
    });
    expect(empty.CHAT_COMPANION_V2_ROUTER_MIN_CONFIDENCE).toBe(0.6);
    expect(empty.CHAT_COMPANION_V2_EDIT_MAX_ROWS).toBe(3);
  });

  it("the confidence knob is a 0..1 fraction; the bounds pass, outside refuses", () => {
    expect(
      loadServerConfig({ CHAT_COMPANION_V2_ROUTER_MIN_CONFIDENCE: "0" })
        .CHAT_COMPANION_V2_ROUTER_MIN_CONFIDENCE,
    ).toBe(0);
    expect(
      loadServerConfig({ CHAT_COMPANION_V2_ROUTER_MIN_CONFIDENCE: "1" })
        .CHAT_COMPANION_V2_ROUTER_MIN_CONFIDENCE,
    ).toBe(1);
    expect(() => loadServerConfig({ CHAT_COMPANION_V2_ROUTER_MIN_CONFIDENCE: "1.1" })).toThrow();
    expect(() => loadServerConfig({ CHAT_COMPANION_V2_ROUTER_MIN_CONFIDENCE: "-0.1" })).toThrow();
  });
});

describe("realAiCalls gating (fail closed)", () => {
  it("is blocked by default", () => {
    const config = loadServerConfig({});
    expect(areRealAiCallsEnabled(config)).toBe(false);
    expect(realAiCallsBlockedReason(config)).toBe("AI_ENABLE_REAL_CALLS is false");
  });

  it("is blocked when enabled but missing the Gemini key", () => {
    const config = loadServerConfig({ AI_ENABLE_REAL_CALLS: "true" });
    expect(realAiCallsBlockedReason(config)).toBe("GEMINI_FLASH_API_KEY is not set");
  });

  it("is allowed when enabled AND the Gemini key is present", () => {
    const config = loadServerConfig({
      AI_ENABLE_REAL_CALLS: "true",
      GEMINI_FLASH_API_KEY: "g-test",
    });
    expect(areRealAiCallsEnabled(config)).toBe(true);
  });

  it("accepts the deprecated LITELLM_API_KEY as a back-compat alias (TD28/ADR-0008)", () => {
    const config = loadServerConfig({
      AI_ENABLE_REAL_CALLS: "true",
      LITELLM_API_KEY: "sk-legacy",
    });
    expect(areRealAiCallsEnabled(config)).toBe(true);
  });
});

describe("loadPublicConfig", () => {
  it("ignores server secrets and never crashes on their absence", () => {
    const config = loadPublicConfig({
      // A leaked server secret should simply be ignored, not validated.
      SUPABASE_SERVICE_ROLE_KEY: "should-be-ignored",
      NEXT_PUBLIC_API_URL: "https://api.example.com",
    });
    expect(config.NEXT_PUBLIC_API_URL).toBe("https://api.example.com");
    expect(config).not.toHaveProperty("SUPABASE_SERVICE_ROLE_KEY");
  });
});
