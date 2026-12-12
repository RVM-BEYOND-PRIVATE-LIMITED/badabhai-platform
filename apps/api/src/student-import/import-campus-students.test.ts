import { describe, expect, it } from "vitest";
import { parseStudentLines, type ParsedStudentLine } from "./campus-student-bundle";
import { parseImportCampusStudentsArgs } from "./import-campus-students.args";
import {
  candidateTypeOf,
  consentPathFor,
  decideStudent,
  eligibilityHoldFor,
  holdReasonFor,
  type StudentState,
} from "./import-campus-students";
import { PAID_CURRENT_RVM, syntheticStudent } from "./student-bundle.test-support";

/**
 * #2887 / #3125 — the import's decisions (pure) and its arguments. The DB writes, the rollback and
 * the end-to-end proof run against Postgres in `campus-link/institute-tag-rules.db.test.ts`.
 */

/** A student who qualifies (paid, Student API) unless `over` says otherwise. */
function line(
  over: Record<string, unknown> = {},
  phone: string | null = "9876500001",
): ParsedStudentLine {
  const parsed = parseStudentLines(
    JSON.stringify(syntheticStudent("cand-1", phone, { rvm: PAID_CURRENT_RVM, ...over })),
  );
  return parsed.students[0]!;
}
const empty: StudentState = {
  subject: null,
  workerOnPhone: null,
  workerOnPhoneHasSubject: false,
  consented: false,
};

describe("holdReasonFor", () => {
  it.each([
    [{ phone: { value: null, class: "missing" } }, "phone_missing"],
    [{ phone: { value: null, class: "not_mobile" } }, "phone_not_mobile"],
    [{ phone: { value: "9876500001", class: "shared" } }, "phone_shared"],
    [{ phone: { value: "9876500001", class: "company_number" } }, "phone_company_number"],
    [{ adult: false }, "under_18"],
  ])("%j → %s", (over, reason) => {
    expect(holdReasonFor(line(over).student)).toBe(reason);
  });

  it("a good phone and an adult (or unknown age) is not held here", () => {
    expect(holdReasonFor(line().student)).toBeNull();
    expect(holdReasonFor(line({ adult: null }).student)).toBeNull();
  });
});

describe("eligibilityHoldFor — #3125 who moves, from what the bundle carries", () => {
  const rvm = (over: Record<string, unknown>) => line({ rvm: { ...PAID_CURRENT_RVM, ...over } });

  it("a current student with the Student API's jobs access (full fee paid) qualifies", () => {
    expect(eligibilityHoldFor(line().student)).toBeNull();
  });

  it("a current student whose jobs access is closed does not", () => {
    expect(eligibilityHoldFor(rvm({ jobs_access: false }).student)).toBe("no_jobs_access");
  });

  it("a legacy-sourced current student (jobs access null or absent) is held, never guessed", () => {
    expect(eligibilityHoldFor(rvm({ status_source: "legacy", jobs_access: null }).student)).toBe(
      "fee_status_unknown",
    );
    const { jobs_access: _omit, ...noAccess } = PAID_CURRENT_RVM;
    expect(eligibilityHoldFor(line({ rvm: noAccess }).student)).toBe("fee_status_unknown");
    // The repo's own default fixture is such a row.
    const legacy = parseStudentLines(JSON.stringify(syntheticStudent("cand-2", "9876500002")));
    expect(eligibilityHoldFor(legacy.students[0]!.student)).toBe("fee_status_unknown");
  });

  it("an alumnus qualifies: Campus's alumnus status means completed the course (owner, 4 Dec)", () => {
    expect(eligibilityHoldFor(rvm({ status: "alumnus" }).student)).toBeNull();
    // Jobs access is a current student's rule; it is not read for an alumnus.
    for (const jobs_access of [true, false, null]) {
      expect(eligibilityHoldFor(rvm({ status: "alumnus", jobs_access }).student)).toBeNull();
    }
    expect(
      eligibilityHoldFor(
        rvm({ status: "alumnus", status_source: "legacy", jobs_access: null }).student,
      ),
    ).toBeNull();
  });

  it("an alumnus still waits for his own sign-up and consent, and the phone and age holds come first", () => {
    const alumnus = rvm({ status: "alumnus", jobs_access: null });
    expect(decideStudent(alumnus, empty)).toEqual({
      kind: "held",
      reason: "awaiting_sign_up",
      workerId: null,
    });
    expect(decideStudent(alumnus, { ...empty, workerOnPhone: { id: "w-1" } })).toMatchObject({
      kind: "held",
      reason: "awaiting_consent",
    });
    expect(
      decideStudent(alumnus, { ...empty, workerOnPhone: { id: "w-1" }, consented: true }),
    ).toEqual({ kind: "link", workerId: "w-1" });
    const underAge = line({ adult: false, rvm: { ...PAID_CURRENT_RVM, status: "alumnus" } });
    expect(decideStudent(underAge, empty)).toMatchObject({ kind: "held", reason: "under_18" });
  });

  it("no RVM status at all is held", () => {
    expect(eligibilityHoldFor(line({ rvm: null }).student)).toBe("rvm_status_unknown");
    expect(eligibilityHoldFor(rvm({ status: null }).student)).toBe("rvm_status_unknown");
  });

  it("a malformed jobs access is a line error, not a value", () => {
    const parsed = parseStudentLines(
      JSON.stringify(
        syntheticStudent("cand-3", "9876500003", {
          rvm: { ...PAID_CURRENT_RVM, jobs_access: "yes" },
        }),
      ),
    );
    expect(parsed.students).toEqual([]);
    expect(parsed.lineErrors[0]!.issues.join(" ")).toMatch(/rvm\.jobs_access/);
  });
});

describe("decideStudent — consent first, linked not skipped (#3125)", () => {
  const l = line();

  it("no BadaBhai account on his phone: held until he signs up and agrees (nothing created)", () => {
    expect(decideStudent(l, empty)).toEqual({
      kind: "held",
      reason: "awaiting_sign_up",
      workerId: null,
    });
  });

  it("an existing worker who has not agreed: held, and the ledger names no worker", () => {
    expect(decideStudent(l, { ...empty, workerOnPhone: { id: "w-1" } })).toEqual({
      kind: "held",
      reason: "awaiting_consent",
      workerId: null,
    });
  });

  it("an existing worker who agreed: LINKED to that worker, never skipped", () => {
    expect(decideStudent(l, { ...empty, workerOnPhone: { id: "w-1" }, consented: true })).toEqual({
      kind: "link",
      workerId: "w-1",
    });
  });

  it("no decision anywhere is the old `already_badabhai_worker` hold", () => {
    for (const consented of [true, false]) {
      const d = decideStudent(l, { ...empty, workerOnPhone: { id: "w-1" }, consented });
      expect(JSON.stringify(d)).not.toContain("already_badabhai_worker");
    }
  });

  it("a phone another moved student holds: held as shared, consent or not", () => {
    for (const consented of [true, false]) {
      expect(
        decideStudent(l, {
          ...empty,
          workerOnPhone: { id: "w-1" },
          workerOnPhoneHasSubject: true,
          consented,
        }),
      ).toEqual({ kind: "held", reason: "phone_shared", workerId: null });
    }
  });

  it("the same record again: unchanged; a changed record: update — both only with consent", () => {
    const subject = { workerId: "w-1", contentHash: l.contentHash };
    const state = {
      subject,
      workerOnPhone: { id: "w-1" },
      workerOnPhoneHasSubject: true,
      consented: true,
    };
    expect(decideStudent(l, state)).toEqual({ kind: "unchanged", workerId: "w-1" });
    expect(decideStudent(line({ city: "Nashik" }), state)).toEqual({
      kind: "update",
      workerId: "w-1",
    });
    // Withdrawn since he moved: nothing more moves.
    expect(decideStudent(line({ city: "Nashik" }), { ...state, consented: false })).toEqual({
      kind: "held",
      reason: "awaiting_consent",
      workerId: "w-1",
    });
  });

  it("his phone changed on Campus since the move: held, the login never moves", () => {
    const subject = { workerId: "w-1", contentHash: "x" };
    expect(decideStudent(l, { ...empty, subject, consented: true })).toEqual({
      kind: "held",
      reason: "phone_changed",
      workerId: "w-1",
    });
    expect(
      decideStudent(l, {
        subject,
        workerOnPhone: { id: "w-2" },
        workerOnPhoneHasSubject: true,
        consented: true,
      }),
    ).toEqual({ kind: "held", reason: "phone_shared", workerId: "w-1" });
  });

  it("a phone or age hold, then eligibility, win over consent", () => {
    const agreed = { ...empty, workerOnPhone: { id: "w-1" }, consented: true };
    expect(decideStudent(line({ adult: false }), agreed)).toEqual({
      kind: "held",
      reason: "under_18",
      workerId: null,
    });
    expect(
      decideStudent(line({ rvm: { ...PAID_CURRENT_RVM, jobs_access: false } }), agreed),
    ).toEqual({ kind: "held", reason: "no_jobs_access", workerId: null });
  });
});

describe("outside Campus candidates (#3127)", () => {
  /** An outside candidate as Campus sends him: marked external, no RVM record. */
  const external = (over: Record<string, unknown> = {}) =>
    line({ candidate_student_type: "external", rvm: null, rvm_certifications: [], ...over });
  const agreed: StudentState = { ...empty, workerOnPhone: { id: "w-9" }, consented: true };

  it("the bundle field is optional, and only rvm or external is a value", () => {
    expect(candidateTypeOf(line().student)).toBe("rvm");
    expect(candidateTypeOf(line({ candidate_student_type: "rvm" }).student)).toBe("rvm");
    expect(candidateTypeOf(line({ candidate_student_type: null }).student)).toBe("rvm");
    expect(candidateTypeOf(external().student)).toBe("external");
    const bad = parseStudentLines(
      JSON.stringify(syntheticStudent("cand-x", "9876500009", { candidate_student_type: "other" })),
    );
    expect(bad.students).toEqual([]);
    expect(bad.lineErrors[0]!.issues.join(" ")).toMatch(/candidate_student_type/);
  });

  it("an outside candidate qualifies on Campus's word: no fee, alumni or status hold applies", () => {
    expect(eligibilityHoldFor(external().student)).toBeNull();
    expect(eligibilityHoldFor(external({ rvm: undefined }).student)).toBeNull();
  });

  it("marked external yet carrying an RVM record: held, Campus resolves which he is", () => {
    expect(eligibilityHoldFor(external({ rvm: PAID_CURRENT_RVM }).student)).toBe(
      "student_type_conflict",
    );
  });

  it("each path needs its own consent text", () => {
    expect(consentPathFor("external")).toBe("campus_candidate");
    expect(consentPathFor("rvm")).toBe("rvm_student");
  });

  it("switch off (the default): held candidate_move_off, consent or not", () => {
    expect(decideStudent(external(), agreed)).toEqual({
      kind: "held",
      reason: "candidate_move_off",
      workerId: null,
    });
    expect(decideStudent(external(), agreed, { candidateMoveEnabled: false }).kind).toBe("held");
  });

  it("switch on: consent first, linked not skipped, exactly like an RVM student", () => {
    const on = { candidateMoveEnabled: true };
    expect(decideStudent(external(), empty, on)).toEqual({
      kind: "held",
      reason: "awaiting_sign_up",
      workerId: null,
    });
    expect(decideStudent(external(), { ...agreed, consented: false }, on)).toEqual({
      kind: "held",
      reason: "awaiting_consent",
      workerId: null,
    });
    expect(decideStudent(external(), agreed, on)).toEqual({ kind: "link", workerId: "w-9" });
  });

  it("phone and age holds still come first", () => {
    const on = { candidateMoveEnabled: true };
    expect(decideStudent(external({ adult: false }), agreed, on)).toMatchObject({
      reason: "under_18",
    });
    expect(
      decideStudent(external({ phone: { value: null, class: "missing" } }), agreed, on),
    ).toMatchObject({ reason: "phone_missing" });
  });

  it("the switch changes nothing for an RVM line", () => {
    for (const candidateMoveEnabled of [true, false]) {
      expect(decideStudent(line(), agreed, { candidateMoveEnabled })).toEqual({
        kind: "link",
        workerId: "w-9",
      });
    }
  });
});

describe("parseImportCampusStudentsArgs", () => {
  it("a dry run by default", () => {
    expect(parseImportCampusStudentsArgs(["--bundle", "b"])).toEqual({
      kind: "import",
      bundle: "b",
      apply: false,
      batch: null,
      since: false,
      report: null,
      limit: null,
      productionWrite: false,
    });
  });

  it("apply needs a batch label; since and limit pass through", () => {
    expect(() => parseImportCampusStudentsArgs(["--bundle", "b", "--apply"])).toThrow(/--batch/);
    expect(
      parseImportCampusStudentsArgs([
        "--bundle",
        "b",
        "--apply",
        "--batch",
        "bulk move 1",
        "--since",
        "--limit",
        "10",
        "--report",
        "r.json",
      ]),
    ).toMatchObject({
      apply: true,
      batch: "bulk move 1",
      since: true,
      limit: 10,
      report: "r.json",
    });
  });

  it("rollback takes a batch id only", () => {
    const id = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    expect(parseImportCampusStudentsArgs(["--rollback", id])).toEqual({
      kind: "rollback",
      batchId: id,
      report: null,
      productionWrite: false,
    });
    expect(() => parseImportCampusStudentsArgs(["--rollback", "x"])).toThrow(/uuid/);
    expect(() => parseImportCampusStudentsArgs(["--rollback", id, "--apply"])).toThrow(/only/);
  });

  it("refuses unknown flags, positionals, a missing bundle and a bad limit; never takes a passphrase", () => {
    expect(() => parseImportCampusStudentsArgs([])).toThrow(/--bundle/);
    expect(() => parseImportCampusStudentsArgs(["--bundle", "b", "extra"])).toThrow(/unexpected/);
    expect(() => parseImportCampusStudentsArgs(["--bundle", "b", "--passphrase", "x"])).toThrow();
    expect(() => parseImportCampusStudentsArgs(["--bundle", "b", "--limit", "0"])).toThrow(/limit/);
  });

  it("ignores a leading -- forwarded by a package-script run", () => {
    expect(parseImportCampusStudentsArgs(["--", "--bundle", "b"])).toMatchObject({ bundle: "b" });
  });

  it("passes the production write flag through", () => {
    expect(
      parseImportCampusStudentsArgs(["--bundle", "b", "--i-am-authorised-to-write-to-production"]),
    ).toMatchObject({ productionWrite: true });
  });
});

describe("decideStudent — consent on Campus (#3204 B2, ADR-0067 amendment of 11 Dec 2026)", () => {
  const REF = "0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a";
  const campus: StudentState = { ...empty, campusConsent: true };

  it("no BadaBhai account, consent on Campus and a student_ref: CREATED", () => {
    expect(decideStudent(line({ student_ref: REF }), campus)).toEqual({
      kind: "create",
      studentRef: REF,
    });
  });

  it("no student_ref yet, switch on: CREATED on his Campus id, the ref linked later (Campus Q1)", () => {
    for (const ref of [null, undefined, "", "  "]) {
      expect(
        decideStudent(line({ student_ref: ref }), campus, { createWithoutRef: true }),
        String(ref),
      ).toEqual({ kind: "create", studentRef: null });
    }
  });

  it("no student_ref yet, switch off (the default): held student_ref_missing, as before", () => {
    for (const opts of [{}, { createWithoutRef: false }]) {
      expect(decideStudent(line({ student_ref: null }), campus, opts)).toEqual({
        kind: "held",
        reason: "student_ref_missing",
        workerId: null,
      });
    }
  });

  it("a student_ref that is sent but not a valid ref: held, nothing created (fail closed)", () => {
    expect(
      decideStudent(line({ student_ref: "not-a-uuid" }), campus, { createWithoutRef: true }),
    ).toEqual({
      kind: "held",
      reason: "student_ref_invalid",
      workerId: null,
    });
  });

  it("no Campus consent: the 3 Dec route, unchanged (held until he signs up and agrees)", () => {
    expect(decideStudent(line({ student_ref: REF }), empty)).toMatchObject({
      kind: "held",
      reason: "awaiting_sign_up",
    });
  });

  it("an existing worker on his phone: LINKED on his Campus consent, never created again", () => {
    const state: StudentState = { ...campus, workerOnPhone: { id: "w-1" } };
    expect(decideStudent(line({ student_ref: REF }), state)).toEqual({
      kind: "link",
      workerId: "w-1",
    });
  });

  it("moved before: a changed record is an update on his Campus consent", () => {
    const state: StudentState = {
      ...campus,
      subject: { workerId: "w-1", contentHash: "old" },
      workerOnPhone: { id: "w-1" },
    };
    expect(decideStudent(line({ student_ref: REF }), state)).toEqual({
      kind: "update",
      workerId: "w-1",
    });
  });

  it("the phone, age and eligibility holds still come first", () => {
    expect(decideStudent(line({ adult: false, student_ref: REF }), campus)).toMatchObject({
      reason: "under_18",
    });
    expect(
      decideStudent(
        line({ rvm: { ...PAID_CURRENT_RVM, jobs_access: false }, student_ref: REF }),
        campus,
      ),
    ).toMatchObject({ reason: "no_jobs_access" });
  });

  it("an outside candidate never moves on an RVM student's Campus consent", () => {
    const external = line({ candidate_student_type: "external", rvm: null, student_ref: REF });
    expect(decideStudent(external, campus, { candidateMoveEnabled: true })).toMatchObject({
      kind: "held",
      reason: "awaiting_sign_up",
    });
  });
});
