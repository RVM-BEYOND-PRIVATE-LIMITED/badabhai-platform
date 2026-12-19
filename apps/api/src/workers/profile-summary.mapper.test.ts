import { describe, expect, it } from "vitest";
import { toProfileSummary, type ProfileSummarySource } from "./profile-summary.mapper";
import { NO_FORM_FACTS, type ProfileFormFacts } from "./profile-form-facts";

/**
 * `GET /workers/me/profile-summary` — the worker's own Profile tab.
 *
 * The mapper had NO tests. It is a pure function over a defensively-narrowed row, which is
 * exactly the shape that rots quietly: every read is meant to degrade to null rather than throw
 * a 500 at a worker, and nothing was checking that any of them did.
 */
const BASE: ProfileSummarySource = {
  profileStatus: "confirmed",
  canonicalTradeId: null,
  canonicalRoleId: null,
  skills: [],
  machines: [],
  experience: {},
  salaryExpectation: {},
  locationPreference: {},
  availability: {},
  rawProfile: {},
  confirmedAt: null,
  hasPhoto: false,
};

const from = (over: Partial<ProfileSummarySource> = {}) => toProfileSummary({ ...BASE, ...over });

describe("toProfileSummary — the trade headline", () => {
  /**
   * THE DEFECT. Both resolvers key off the canonical ids, and the LLM-led interview
   * structurally cannot write one, so this was null for every interview-led worker — and the
   * app's header falls back to the generic "Aapki profile" when it is. The worker had named
   * their trade in the interview and their own profile would not say it back to them.
   */
  it("falls back to the interview's role label when nothing canonicalized", () => {
    const s = from({ rawProfile: { role_label: "tandoor cook", domain_label: "catering" } });
    expect(s.trade.display_name).toBe("tandoor cook");
  });

  it("falls back to the domain label when only the trade was named", () => {
    // The coarser answer, and still far better than the generic header.
    expect(from({ rawProfile: { domain_label: "catering" } }).trade.display_name).toBe("catering");
  });

  it("never lets a label outrank a resolved taxonomy role", () => {
    // ID-FIRST, the same rule the two résumé builders apply to these exact two values: the
    // taxonomy value is reviewed, the label is model free text, so the label arm can only ever
    // FILL A BLANK. It is also what keeps invariant #8 structural — a row carrying an id
    // renders as it does today whatever a future writer puts in `role_label`.
    const s = from({
      canonicalRoleId: "role_vmc_operator",
      rawProfile: { role_label: "something the model wrote" },
    });
    expect(s.trade.display_name).not.toBe("something the model wrote");
    expect(s.trade.display_name).toBeTruthy();
  });

  it("is null when the worker named neither", () => {
    // No fabrication (§11): a profile with no role, no trade and no labels has no headline, and
    // the app shows its own neutral copy rather than an invented job title.
    expect(from().trade.display_name).toBeNull();
  });

  it("still reports the canonical ids verbatim", () => {
    // The label fills the DISPLAY slot only — the ids on the wire stay exactly what the row
    // holds, because matching and canonicalization read them.
    const s = from({ rawProfile: { role_label: "tandoor cook" } });
    expect(s.trade.canonical_role_id).toBeNull();
    expect(s.trade.canonical_trade_id).toBeNull();
  });
});

describe("toProfileSummary — labels never move a business number", () => {
  /**
   * THE FENCE. `strength` must stay identical to `countFields` in the extraction processor, and
   * `missing_fields` drives what the product asks the worker to complete. Both score
   * CANONICALIZATION, and a free-text label is precisely the state canonicalization has not
   * resolved yet — counting it would tell a worker their profile is stronger than the match
   * engine can actually use (§3).
   */
  it("does not raise strength", () => {
    expect(
      from({ rawProfile: { role_label: "tandoor cook", domain_label: "catering" } }).strength,
    ).toBe(from().strength);
  });

  it("still reports role and trade as missing", () => {
    const s = from({ rawProfile: { role_label: "tandoor cook", domain_label: "catering" } });
    expect(s.missing_fields).toContain("role");
    expect(s.missing_fields).toContain("trade");
  });
});

describe("toProfileSummary — the raw_profile blob is read, never spread", () => {
  it("reads only the five allow-listed keys", () => {
    // The privacy contract of `readRawProfileString`. `experience.summary` is free text that can
    // carry employer PII, and the résumé container carries the whole interview — neither may
    // reach this wire because the blob happens to hold them. `import_source` is the fifth key:
    // a closed marker read only for the #3033 label prefix, never projected itself.
    const s = from({
      rawProfile: {
        import_source: "campus",
        role_label: "tandoor cook",
        education_level: "10th",
        education_field: "Arts",
        experience: { summary: "worked at SECRET EMPLOYER PVT LTD" },
        resume_profile: { current_city: "Delhi", expected_salary: 25000 },
        phone: "9999999999",
      },
    });
    expect(s.trade.display_name).toBe("tandoor cook");
    expect(s.education_level).toBe("10th");
    expect(s.education_field).toBe("Arts");
    expect(JSON.stringify(s)).not.toContain("SECRET EMPLOYER");
    expect(JSON.stringify(s)).not.toContain("9999999999");
    expect(JSON.stringify(s)).not.toContain("campus");
  });

  it("degrades instead of throwing on a malformed blob", () => {
    // A worker must never get a 500 because a row is shaped oddly.
    for (const rawProfile of [null, undefined, "a string", 42, [], { role_label: 7 }]) {
      const s = from({ rawProfile });
      expect(s.trade.display_name).toBeNull();
      expect(s.education_level).toBeNull();
    }
  });

  it("treats a blank label as absent", () => {
    // "" is a value the model can emit; a blank headline is worse than the app's own copy.
    expect(
      from({ rawProfile: { role_label: "   ", domain_label: "" } }).trade.display_name,
    ).toBeNull();
  });
});

describe("toProfileSummary — #3033 the Campus label-only role", () => {
  it("prints a label-only Campus role as stated text, never as a trade", () => {
    // A moved student whose only role is "HVAC Design Engineer" (label-only, #3278): the
    // profile carries the label, no canonical ids, and the headline states it — nothing here
    // can match on it. (BIM Modeller mapped to T61 under #3278, so it is no longer label-only.)
    const s = from({
      rawProfile: { import_source: "campus", role_label: "HVAC Design Engineer" },
    });
    expect(s.trade.display_name).toBe("Campus role: HVAC Design Engineer");
    expect(s.trade.canonical_role_id).toBeNull();
    expect(s.trade.canonical_trade_id).toBeNull();
    // A label is presentation, like every other label: it moves no business number.
    expect(s.strength).toBe(from().strength);
    expect(s.missing_fields).toContain("role");
  });

  it("renders every other label exactly as before", () => {
    // A Campus student WITH a trade keeps the reviewed name, and a held Campus role keeps
    // its unstated rendering: the prefix is only for label-only names.
    expect(
      from({ rawProfile: { import_source: "campus", role_label: "CNC Turner" } }).trade
        .display_name,
    ).toBe("CNC Turner");
    expect(
      from({ rawProfile: { import_source: "campus", role_label: "Senior CNC Operator" } }).trade
        .display_name,
    ).toBe("Senior CNC Operator");
    // A non-Campus label with the same text is untouched: the source decides, not the name.
    expect(
      from({ rawProfile: { role_label: "Interior Designer" } }).trade.display_name,
    ).toBe("Interior Designer");
    // And a label-only role under a canonical id keeps the reviewed name.
    expect(
      from({
        canonicalRoleId: "role_vmc_operator",
        rawProfile: { import_source: "campus", role_label: "Interior Designer" },
      }).trade.display_name,
    ).not.toBe("Campus role: Interior Designer");
  });
});

describe("toProfileSummary — invariant #8: pre-interview profiles are untouched", () => {
  it("renders a canonicalized profile exactly as it did before the label arm", () => {
    // Deterministic-pack profiles carry ids and no labels, so the new arm is unreachable for
    // every one of them.
    const s = from({
      canonicalRoleId: "role_vmc_operator",
      canonicalTradeId: "trade_cnc_machining",
      skills: ["skill_milling"],
      experience: { total_years: 5 },
      rawProfile: {},
    });
    expect(s.trade.display_name).toBeTruthy();
    expect(s.experience_years).toBe(5);
    expect(s.skills).toEqual(["Milling"]);
  });

  it("maps an absent profile to the no-profile summary", () => {
    const s = toProfileSummary(null);
    expect(s.profile_status).toBe("none");
    expect(s.trade.display_name).toBeNull();
    expect(s.strength).toBe(0);
  });
});

describe("toProfileSummary — which city wins (#1428)", () => {
  /**
   * THE PRECEDENCE, AND IT IS AN OWNER RULING (2026-09-05), not a preference.
   *
   * `workers.current_city` is what the worker typed, or accepted from a device reverse-geocode,
   * on the first onboarding screen — a first-party assertion. `location_preference.current_city`
   * is written only by the extraction processor: a value the model inferred from chat. The rule
   * that AI never owns business decisions covers overwriting the worker's own answer with a
   * derived guess, so the guess loses. Without this test the mapper would keep rendering the
   * extraction's city and the worker would type a city at onboarding and never see it again.
   */
  it("prefers the worker's OWN city over the extraction's", () => {
    expect(
      from({
        workerCity: "Patna",
        locationPreference: { current_city: "Pune", preferred_cities: ["Mumbai"] },
      }).city,
    ).toBe("Patna");
  });

  it("falls back to the extraction when the worker never gave one", () => {
    // The overwhelmingly common case today: every worker who onboarded before #1428 has no
    // `workers.current_city` at all, and their city must keep coming from where it always did.
    expect(from({ workerCity: null, locationPreference: { current_city: "Pune" } }).city).toBe(
      "Pune",
    );
    expect(from({ locationPreference: { current_city: "Pune" } }).city).toBe("Pune");
  });

  it("keeps the #423 preferred_cities fallback intact underneath both", () => {
    // NOT dead code: before current and preferred locations were split, the legacy builder
    // PREPENDED the current city to this array, so on every pre-split profile it is the only
    // place the city exists.
    expect(from({ locationPreference: { preferred_cities: ["Nashik"] } }).city).toBe("Nashik");
  });

  it("treats a blank worker city as absent rather than as an answer", () => {
    // A whitespace-only column value must not blank out a city the extraction did find.
    expect(from({ workerCity: "   ", locationPreference: { current_city: "Pune" } }).city).toBe(
      "Pune",
    );
  });
});

describe("toProfileSummary — the worker's own form answers fill strength blanks (#2201)", () => {
  const ALL_FORM: ProfileFormFacts = {
    hasSalary: true,
    hasPreferredLocations: true,
    hasAvailability: true,
    hasExperience: true,
    hasMachines: true,
    hasSkills: true,
  };

  /**
   * THE REPORTED SHAPE: a form-road CNC turner whose row carries the two ids (#2205) and
   * nothing else. Before #2201 every form answer was invisible to the card and it sat at 2/9.
   */
  const FORM_TURNER: Partial<ProfileSummarySource> = {
    canonicalRoleId: "role_cnc_turner",
    canonicalTradeId: "cnc_turning",
  };

  it("a fully answered form clears every form-fillable dimension, +1 each", () => {
    const before = from(FORM_TURNER);
    expect(before.strength).toBe(2);
    expect(before.missing_fields).toEqual([
      "skills",
      "machines",
      "experience",
      "salary",
      "location",
      "availability",
      "photo",
    ]);

    const after = from({ ...FORM_TURNER, formFacts: ALL_FORM });
    expect(after.strength).toBe(8);
    // Photo is the one dimension no form answer can fill.
    expect(after.missing_fields).toEqual(["photo"]);
  });

  it("each form fact moves exactly its own dimension", () => {
    const cases: [keyof ProfileFormFacts, string][] = [
      ["hasSkills", "skills"],
      ["hasMachines", "machines"],
      ["hasExperience", "experience"],
      ["hasSalary", "salary"],
      ["hasPreferredLocations", "location"],
      ["hasAvailability", "availability"],
    ];
    for (const [fact, key] of cases) {
      const res = from({ formFacts: { ...NO_FORM_FACTS, [fact]: true } });
      expect(res.strength, fact).toBe(1);
      expect(res.missing_fields, fact).not.toContain(key);
      expect(res.missing_fields, fact).toHaveLength(8);
    }
  });

  it("a dimension the ROW fills scores exactly what it did before — the form never re-scores it", () => {
    const row: Partial<ProfileSummarySource> = {
      skills: ["skill_a", "skill_b", "skill_c"],
      machines: ["mach_vmc", "mach_hmc"],
      experience: { total_years: 4 },
      salaryExpectation: { amount_min: 18000 },
      locationPreference: { preferred_cities: ["Pune"] },
      availability: { status: "immediate" },
    };
    expect(from({ ...row, formFacts: ALL_FORM }).strength).toBe(from(row).strength);
    expect(from(row).strength).toBe(3 + 2 + 4);
  });

  it("null / absent form facts score the profile row alone (pre-#2201 behaviour)", () => {
    expect(from({ ...FORM_TURNER, formFacts: null })).toEqual(from(FORM_TURNER));
    expect(from({ ...FORM_TURNER, formFacts: NO_FORM_FACTS })).toEqual(from(FORM_TURNER));
  });

  it("form facts never reach the wire — presence only", () => {
    const res = from({ ...FORM_TURNER, formFacts: ALL_FORM });
    expect(res.skills).toEqual([]);
    expect(res.machines).toEqual([]);
    expect(res.experience_years).toBeNull();
    expect(res.city).toBeNull();
    expect(Object.keys(res)).toEqual(Object.keys(from(FORM_TURNER)));
  });

  it("an `unknown` row availability is still filled by the worker's own answer", () => {
    const res = from({
      availability: { status: "unknown" },
      formFacts: { ...NO_FORM_FACTS, hasAvailability: true },
    });
    expect(res.missing_fields).not.toContain("availability");
  });
});
