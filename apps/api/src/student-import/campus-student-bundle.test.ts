import { rm } from "node:fs/promises";
import { afterAll, describe, expect, it } from "vitest";
import {
  canonicalJson,
  parseStudentLines,
  readCampusStudentBundle,
  StudentBundleError,
} from "./campus-student-bundle";
import {
  fakePdf,
  syntheticStudent,
  TEST_PASSPHRASE,
  writeSyntheticBundle,
} from "./student-bundle.test-support";

/**
 * #2887 — the Campus student bundle reader (format v1): the documented encryption, the hash check
 * before any line is used, and per-line errors that are reported, never skipped silently.
 */

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});
const bundle = async (opts: Parameters<typeof writeSyntheticBundle>[0]) => {
  const d = await writeSyntheticBundle(opts);
  dirs.push(d);
  return d;
};

describe("readCampusStudentBundle", () => {
  it("decrypts, verifies and parses a v1 bundle", async () => {
    const dir = await bundle({
      students: [syntheticStudent("cand-1", "9876500001"), syntheticStudent("cand-2", null)],
      problems: [{ kind: "phone_missing", candidate_source_id: "cand-2", detail: null }],
    });
    const out = await readCampusStudentBundle(dir, TEST_PASSPHRASE);
    expect(out.manifest.version).toBe(1);
    expect(out.students.map((s) => s.student.source_id)).toEqual(["cand-1", "cand-2"]);
    expect(out.students[0]!.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(out.lineErrors).toEqual([]);
    expect(out.problems).toEqual([
      { kind: "phone_missing", candidate_source_id: "cand-2", detail: null },
    ]);
  }, 30_000);

  it("a wrong passphrase is refused, and the message never carries it", async () => {
    const dir = await bundle({ students: [syntheticStudent("cand-1", "9876500001")] });
    const err = await readCampusStudentBundle(dir, "zq-not-the-key-7741").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StudentBundleError);
    expect((err as Error).message).toMatch(/decryption failed/);
    expect((err as Error).message).not.toContain("zq-not-the-key-7741");
  }, 30_000);

  it("a plain-text hash that does not match the manifest is refused before any line is used", async () => {
    const dir = await bundle({
      students: [syntheticStudent("cand-1", "9876500001")],
      badStudentsSha: true,
    });
    await expect(readCampusStudentBundle(dir, TEST_PASSPHRASE)).rejects.toThrow(/sha256/);
  }, 30_000);

  it("a folder with no manifest is refused", async () => {
    await expect(
      readCampusStudentBundle("C:/definitely/not/here", TEST_PASSPHRASE),
    ).rejects.toThrow(/manifest\.json/);
  });
});

describe("parseStudentLines", () => {
  it("reports a bad line with its number and id, and keeps the good ones", () => {
    const good = JSON.stringify(syntheticStudent("cand-1", "9876500001"));
    const badPhone = JSON.stringify(
      syntheticStudent("cand-2", null, { phone: { value: "12345", class: "good" } }),
    );
    const out = parseStudentLines(`${good}\nnot json\n${badPhone}\n${good}\n`);
    expect(out.students.map((s) => s.lineNo)).toEqual([1]);
    expect(out.lineErrors.map((e) => [e.lineNo, e.sourceId])).toEqual([
      [2, null],
      [3, "cand-2"],
      [4, "cand-1"],
    ]);
    expect(out.lineErrors[2]!.issues).toEqual(["source_id appears twice in the bundle"]);
  });

  it("accepts fields Campus adds later (lenient on what the import does not read)", () => {
    const out = parseStudentLines(
      JSON.stringify(syntheticStudent("cand-1", "9876500001", { new_campus_field: { x: 1 } })),
    );
    expect(out.students).toHaveLength(1);
  });

  it("the content hash ignores key order and changes with the content", () => {
    const a = parseStudentLines(JSON.stringify({ ...syntheticStudent("c", "9876500001") }));
    const reordered = Object.fromEntries(
      Object.entries(syntheticStudent("c", "9876500001")).reverse(),
    );
    const b = parseStudentLines(JSON.stringify(reordered));
    const c = parseStudentLines(
      JSON.stringify(syntheticStudent("c", "9876500001", { city: "Nashik" })),
    );
    expect(a.students[0]!.contentHash).toBe(b.students[0]!.contentHash);
    expect(a.students[0]!.contentHash).not.toBe(c.students[0]!.contentHash);
  });
});

describe("readCampusStudentBundle — manifest keys as Campus writes them (#3125)", () => {
  // Campus's version 1 has always keyed `students.jsonl.enc` / `problems.jsonl.enc`; version 2
  // keys them without `.enc`. Before this, the reader accepted only the plain keys, so a real v1
  // bundle was refused (the test helper wrote plain keys, which hid it).
  it("reads a version 1 bundle keyed with .enc (what Campus writes)", async () => {
    const dir = await bundle({
      students: [syntheticStudent("cand-1", "9876500001")],
      manifestKeys: "enc",
    });
    const out = await readCampusStudentBundle(dir, TEST_PASSPHRASE);
    expect(out.manifest.version).toBe(1);
    expect(out.students).toHaveLength(1);
  });

  it("still reads a version 1 bundle keyed without .enc", async () => {
    const dir = await bundle({
      students: [syntheticStudent("cand-1", "9876500001")],
      manifestKeys: "plain",
    });
    expect((await readCampusStudentBundle(dir, TEST_PASSPHRASE)).students).toHaveLength(1);
  });

  it("refuses a manifest that lists a file both ways", async () => {
    const dir = await bundle({
      students: [syntheticStudent("cand-1", "9876500001")],
      manifestKeys: "both",
    });
    await expect(readCampusStudentBundle(dir, TEST_PASSPHRASE)).rejects.toThrow(/twice/);
  });

  it("the hash check still runs under the .enc key", async () => {
    const dir = await bundle({
      students: [syntheticStudent("cand-1", "9876500001")],
      manifestKeys: "enc",
      badStudentsSha: true,
    });
    await expect(readCampusStudentBundle(dir, TEST_PASSPHRASE)).rejects.toBeInstanceOf(
      StudentBundleError,
    );
  });
});

describe("readCampusStudentBundle — v2 résumé files (#3125 item 4)", () => {
  const pdf = { bytes: fakePdf("cand-1"), contentType: "application/pdf" };

  it("reads a v2 bundle, verifies each résumé up front and reads it back", async () => {
    const dir = await bundle({
      students: [syntheticStudent("cand-1", "9876500001"), syntheticStudent("cand-2", null)],
      resumes: { "cand-1": pdf },
    });
    const out = await readCampusStudentBundle(dir, TEST_PASSPHRASE);
    expect(out.manifest.version).toBe(2);
    expect(out.students[0]!.student.profile?.resume_file?.content_type).toBe("application/pdf");
    expect(out.resumes.has("cand-1")).toBe(true);
    expect(out.resumes.has("cand-2")).toBe(false);
    expect((await out.resumes.read("cand-1")).equals(pdf.bytes)).toBe(true);
    await expect(out.resumes.read("cand-2")).rejects.toBeInstanceOf(StudentBundleError);
  });

  it("a v1 bundle still reads, with no résumés", async () => {
    const dir = await bundle({ students: [syntheticStudent("cand-1", "9876500001")] });
    const out = await readCampusStudentBundle(dir, TEST_PASSPHRASE);
    expect(out.manifest.version).toBe(1);
    expect(out.resumes.has("cand-1")).toBe(false);
  });

  it("the résumé does not change a line's content hash (v1 and v2 hash the same)", async () => {
    const v1 = await readCampusStudentBundle(
      await bundle({ students: [syntheticStudent("cand-1", "9876500001")] }),
      TEST_PASSPHRASE,
    );
    const v2 = await readCampusStudentBundle(
      await bundle({
        students: [syntheticStudent("cand-1", "9876500001")],
        resumes: { "cand-1": pdf },
      }),
      TEST_PASSPHRASE,
    );
    expect(v2.students[0]!.contentHash).toBe(v1.students[0]!.contentHash);
  });

  it("refuses the whole bundle when a résumé file was tampered with", async () => {
    const dir = await bundle({
      students: [syntheticStudent("cand-1", "9876500001")],
      resumes: { "cand-1": pdf },
      tamperResume: "cand-1",
    });
    await expect(readCampusStudentBundle(dir, TEST_PASSPHRASE)).rejects.toThrow(/encrypted_sha256/);
  });

  it("refuses a version 1 bundle that names a résumé", async () => {
    const dir = await bundle({
      students: [syntheticStudent("cand-1", "9876500001")],
      resumes: { "cand-1": pdf },
      version: 1,
    });
    await expect(readCampusStudentBundle(dir, TEST_PASSPHRASE)).rejects.toThrow(/need version 2/);
  });

  it("refuses a résumé path other than resumes/<source_id>.enc", async () => {
    const dir = await bundle({
      students: [
        syntheticStudent("cand-1", "9876500001", {
          profile: {
            resume_file: {
              file: "resumes/../cand-2.enc",
              content_type: "application/pdf",
              size_bytes: pdf.bytes.length,
              sha256: "a".repeat(64),
            },
          },
        }),
      ],
      version: 2,
    });
    await expect(readCampusStudentBundle(dir, TEST_PASSPHRASE)).rejects.toThrow(
      /résumé path is not/,
    );
  });
});

describe("canonicalJson", () => {
  it("sorts keys at every level and drops undefined", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: undefined, x: 0 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,{"x":0,"z":1}]},"b":1}',
    );
  });
});

describe("parseStudentLines — the Campus profile form (#3204 B3)", () => {
  const FORM = {
    catalogue_version: "a".repeat(64),
    form_version: "b".repeat(64),
    role_kind: "cnc_turner",
    trade_level: "operator",
    skills: [
      { skill_id: "mskill_cnc_turner", learned: "job", band: "1_3y" },
      { skill_id: "mskill_vmc_operator", learned: "course", band: null },
    ],
    completed_at: "2026-12-15T10:00:00.000+05:30",
    profile_version: 1,
    a_later_field: true,
  };

  it("reads a line with the form, and a line without it as before", () => {
    const out = parseStudentLines(
      [
        JSON.stringify(syntheticStudent("cand-1", "9876500001", { form: FORM })),
        JSON.stringify(syntheticStudent("cand-2", "9876500002")),
      ].join("\n"),
    );
    expect(out.lineErrors).toEqual([]);
    expect(out.students[0]!.student.form?.skills.map((s) => [s.skill_id, s.learned])).toEqual([
      ["mskill_cnc_turner", "job"],
      ["mskill_vmc_operator", "course"],
    ]);
    expect(out.students[1]!.student.form).toBeUndefined();
  });

  it("refuses a form line whose trade, learned value or band it cannot read, line by line", () => {
    const bad = (form: unknown, id: string) =>
      JSON.stringify(syntheticStudent(id, "9876500001", { form }));
    const out = parseStudentLines(
      [
        bad({ ...FORM, role_kind: "" }, "cand-1"),
        bad({ ...FORM, skills: [{ skill_id: "mskill_cnc_turner", learned: "self" }] }, "cand-2"),
        bad(
          { ...FORM, skills: [{ skill_id: "mskill_cnc_turner", learned: "job", band: "2y" }] },
          "cand-3",
        ),
      ].join("\n"),
    );
    expect(out.students).toEqual([]);
    expect(out.lineErrors.map((e) => e.sourceId)).toEqual(["cand-1", "cand-2", "cand-3"]);
  });
});
