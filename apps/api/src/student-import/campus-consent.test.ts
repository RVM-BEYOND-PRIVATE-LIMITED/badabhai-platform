import { describe, expect, it } from "vitest";
import {
  CAMPUS_CONSENT_PURPOSE,
  CAMPUS_CONSENT_V2_TEXT_VERSIONS,
  CAMPUS_MOVE_CONSENT_PREFIX,
  campusConsentLive,
  campusConsentOf,
  campusMoveConsentVersion,
  campusWithdrawalOf,
  isCampusMoveConsentVersion,
  UNREADABLE_CAMPUS_WITHDRAWAL,
} from "./campus-consent";
import { parseStudentLines } from "./campus-student-bundle";
import {
  CAMPUS_CANDIDATE_CONSENT_VERSIONS,
  STUDENT_MOVE_CONSENT_VERSIONS,
} from "../student-move/student-move-consent";
import { syntheticStudent } from "./student-bundle.test-support";
import { IMPORTED_CONSENT_PREFIX } from "../student-move/imported-consent";

/** #3204 B2 — which Campus consent the import acts on, and how it is stored. */

const EXPORTED = new Date("2026-12-20T00:00:00.000Z");
const V2 = CAMPUS_CONSENT_V2_TEXT_VERSIONS[0];

function studentWith(records: Record<string, unknown>[]) {
  const parsed = parseStudentLines(
    JSON.stringify(
      syntheticStudent("cand-1", "9876500001", { consent: { campus_records: records } }),
    ),
  );
  return parsed.students[0]!.student;
}

describe("campusConsentOf", () => {
  it("takes the newest record of the new text, with its time", () => {
    const s = studentWith([
      { purpose: CAMPUS_CONSENT_PURPOSE, text_version: V2, given_at: "2026-12-01T10:00:00Z" },
      { purpose: CAMPUS_CONSENT_PURPOSE, text_version: V2, given_at: "2026-12-05T10:00:00Z" },
    ]);
    expect(campusConsentOf(s, EXPORTED)).toEqual({
      textVersion: V2,
      givenAt: new Date("2026-12-05T10:00:00Z"),
    });
  });

  it("never counts an older text, another purpose, a bad time or a time after the export", () => {
    const at = "2026-12-01T10:00:00Z";
    for (const r of [
      { purpose: CAMPUS_CONSENT_PURPOSE, text_version: "v1", given_at: at },
      { purpose: "rvm_jobs_access", text_version: V2, given_at: at },
      { purpose: CAMPUS_CONSENT_PURPOSE, text_version: V2, given_at: "yesterday" },
      // No offset: the host's zone would decide it (R90 re-review); a date alone the same.
      { purpose: CAMPUS_CONSENT_PURPOSE, text_version: V2, given_at: "2026-12-01T10:00:00" },
      { purpose: CAMPUS_CONSENT_PURPOSE, text_version: V2, given_at: "2026-12-01" },
      { purpose: CAMPUS_CONSENT_PURPOSE, text_version: V2, given_at: null },
      { purpose: CAMPUS_CONSENT_PURPOSE, text_version: V2, given_at: "2026-12-21T00:00:00Z" },
    ]) {
      expect(campusConsentOf(studentWith([r]), EXPORTED), JSON.stringify(r)).toBeNull();
    }
    expect(campusConsentOf(studentWith([]), EXPORTED)).toBeNull();
  });
});

/** #3204 R90 (owner ruling 12 Dec 2026) — Campus's withdrawal marker on a consent record. */
describe("Campus's withdrawal marker", () => {
  const given = (at: string, withdrawn?: unknown) => ({
    purpose: CAMPUS_CONSENT_PURPOSE,
    text_version: V2,
    given_at: at,
    ...(withdrawn === undefined ? {} : { withdrawn_at: withdrawn }),
  });

  it("a marked record never counts", () => {
    const s = studentWith([given("2026-12-01T10:00:00Z", "2026-12-02T10:00:00Z")]);
    expect(campusConsentOf(s, EXPORTED)).toBeNull();
    expect(campusWithdrawalOf(s)).toEqual(new Date("2026-12-02T10:00:00Z"));
  });

  it("no consent given at or before his newest withdrawal counts, even on another record", () => {
    const s = studentWith([
      given("2026-12-01T10:00:00Z"),
      given("2026-11-01T10:00:00Z", "2026-12-03T10:00:00Z"),
    ]);
    expect(campusConsentOf(s, EXPORTED)).toBeNull();
  });

  it("a consent he gave again after the withdrawal counts", () => {
    const s = studentWith([
      given("2026-12-01T10:00:00Z", "2026-12-02T10:00:00Z"),
      given("2026-12-04T10:00:00Z"),
    ]);
    expect(campusConsentOf(s, EXPORTED)).toEqual({
      textVersion: V2,
      givenAt: new Date("2026-12-04T10:00:00Z"),
    });
  });

  it("an unreadable marker withdraws every consent (fail closed)", () => {
    const s = studentWith([given("2026-12-01T10:00:00Z", "soon"), given("2026-12-10T10:00:00Z")]);
    expect(campusWithdrawalOf(s)).toBe(UNREADABLE_CAMPUS_WITHDRAWAL);
    expect(campusConsentOf(s, EXPORTED)).toBeNull();
  });

  it("a marker not in strict ISO 8601 with an offset, or before its own consent, withdraws all", () => {
    const later = given("2026-12-10T10:00:00Z");
    for (const withdrawn of [
      "2026-12-01", // date only: midnight, before the consent's own time that day
      "2026-12-02T10:00:00", // no offset: the host's zone
      "0",
      "12/31/1999",
      0,
      true,
      "-000050-01-01T00:00:00Z",
      "2026-11-30T10:00:00Z", // before the record's own given_at
    ]) {
      const s = studentWith([given("2026-12-01T04:30:00Z", withdrawn), later]);
      expect(campusWithdrawalOf(s), String(withdrawn)).toBe(UNREADABLE_CAMPUS_WITHDRAWAL);
      expect(campusConsentOf(s, EXPORTED), String(withdrawn)).toBeNull();
    }
    const noGiven = studentWith([
      { purpose: CAMPUS_CONSENT_PURPOSE, text_version: V2, withdrawn_at: "2026-12-02T10:00:00Z" },
      later,
    ]);
    expect(campusWithdrawalOf(noGiven)).toBe(UNREADABLE_CAMPUS_WITHDRAWAL);
    // An offset other than Z is read as written.
    const offset = studentWith([given("2026-12-01T04:30:00Z", "2026-12-02T10:00:00+05:30")]);
    expect(campusWithdrawalOf(offset)).toEqual(new Date("2026-12-02T04:30:00Z"));
  });

  it("an empty or null marker, or a marker on another purpose, is no withdrawal", () => {
    for (const withdrawn of [null, "", "  "]) {
      const s = studentWith([given("2026-12-01T10:00:00Z", withdrawn)]);
      expect(campusWithdrawalOf(s), String(withdrawn)).toBeNull();
      expect(campusConsentOf(s, EXPORTED)).not.toBeNull();
    }
    const other = studentWith([
      given("2026-12-01T10:00:00Z"),
      {
        purpose: "rvm_jobs_access",
        given_at: "2026-11-01T10:00:00Z",
        withdrawn_at: "2026-12-05T10:00:00Z",
      },
    ]);
    expect(campusWithdrawalOf(other)).toBeNull();
    expect(campusConsentOf(other, EXPORTED)).not.toBeNull();
  });
});

describe("the stored text", () => {
  it("is campus_form_consent_<version>, within the table's check", () => {
    expect(campusMoveConsentVersion(V2)).toBe(`${CAMPUS_MOVE_CONSENT_PREFIX}${V2}`);
    expect(campusMoveConsentVersion("Bada-Bhai.V2")).toMatch(/^[a-z0-9_]{1,64}$/);
    expect(campusMoveConsentVersion("x".repeat(100))).toHaveLength(64);
  });

  it("is never one of the worker app's own texts (the outside candidate's included)", () => {
    for (const v of [...STUDENT_MOVE_CONSENT_VERSIONS, ...CAMPUS_CANDIDATE_CONSENT_VERSIONS]) {
      expect(isCampusMoveConsentVersion(v), v).toBe(false);
    }
    expect(isCampusMoveConsentVersion(campusMoveConsentVersion(V2))).toBe(true);
  });
});

describe("campusConsentLive", () => {
  const consent = { textVersion: V2, givenAt: new Date("2026-12-05T10:00:00Z") };
  it("a consent given after his last withdrawal on BadaBhai is live; one given before is not", () => {
    expect(campusConsentLive(consent, undefined)).toBe(true);
    expect(campusConsentLive(consent, new Date("2026-12-01T00:00:00Z"))).toBe(true);
    expect(campusConsentLive(consent, new Date("2026-12-06T00:00:00Z"))).toBe(false);
    expect(campusConsentLive(null, undefined)).toBe(false);
  });
});

describe("the imported consent version", () => {
  it("fits consent.accepted's consent_version (at most 32 characters) for every accepted text", () => {
    for (const v of CAMPUS_CONSENT_V2_TEXT_VERSIONS) {
      expect(`${IMPORTED_CONSENT_PREFIX}${v}`.length, v).toBeLessThanOrEqual(32);
    }
  });
});
