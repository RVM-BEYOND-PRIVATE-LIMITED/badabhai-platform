import { createCipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * #2887 — writes a synthetic Campus student bundle exactly as the format doc describes (v1:
 * manifest.json, students.jsonl.enc, problems.jsonl.enc; scrypt + AES-256-GCM, "BBX1" ‖ iv ‖ ct ‖
 * tag), for the reader and import tests. Test support only: never in a real bundle path.
 */

export const TEST_PASSPHRASE = "correct horse battery staple";

/**
 * #3125 — a current student who qualifies: handed off through RVM's Student API with jobs access
 * open (full fee paid). The default fixture is a legacy row (`jobs_access: null`), which is held.
 */
export const PAID_CURRENT_RVM = {
  status: "current",
  status_source: "student_api",
  course: "AutoCAD Mechanical",
  trade: null,
  branch: { id: 2, name: "Pune" },
  jobs_access: true,
} as const;

export function encryptBundleText(text: string | Buffer, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  const plain = typeof text === "string" ? Buffer.from(text, "utf8") : text;
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from("BBX1", "ascii"), iv, body, cipher.getAuthTag()]);
}

export interface SyntheticBundleOptions {
  readonly students: readonly Record<string, unknown>[];
  readonly problems?: readonly Record<string, unknown>[];
  readonly scope?: Record<string, unknown>;
  readonly passphrase?: string;
  /** Corrupt the manifest's students sha256 (to test the refusal). */
  readonly badStudentsSha?: boolean;
  /** Raw students text instead of the JSON lines (to test per-line errors). */
  readonly rawStudentsText?: string;
  /**
   * #3125 item 4 — v2 résumé files, by Campus id. Each line whose id is here gets
   * `profile.resume_file`, the manifest its entry, and the folder `resumes/<id>.enc`; the bundle
   * becomes version 2.
   */
  readonly resumes?: Readonly<Record<string, { bytes: Buffer; contentType: string }>>;
  /** #3204 B2 — the manifest's export time (default 2026-11-17T18:00:00.000+05:30). */
  readonly generatedAt?: string;
  /** Force the manifest version (to test a v1 bundle that names a résumé). */
  readonly version?: number;
  /** Tamper with one résumé file after the manifest is written (to test the refusal). */
  readonly tamperResume?: string;
  /**
   * How the manifest keys students/problems. Default: as Campus writes them, `<name>.enc` for
   * version 1 and `<name>` for version 2 (RVMBeyond_jobportal `manifestKeyOf`). "both" writes the
   * two keys at once (to test the refusal).
   */
  readonly manifestKeys?: "plain" | "enc" | "both";
}

/** A tiny fake PDF: enough bytes to hash and move, never parsed in these tests. */
export function fakePdf(label: string): Buffer {
  return Buffer.from(`%PDF-1.4\n% synthetic résumé ${label}\n%%EOF\n`, "utf8");
}

export async function writeSyntheticBundle(opts: SyntheticBundleOptions): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bb2887-bundle-"));
  const salt = randomBytes(16);
  const key = scryptSync(opts.passphrase ?? TEST_PASSPHRASE, salt, 32, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  const sha = (t: string | Buffer) => createHash("sha256").update(t).digest("hex");
  const resumes = opts.resumes ?? {};
  const students = opts.students.map((st) => {
    const r = resumes[String(st.source_id)];
    if (!r) return st;
    const profile = (st.profile ?? {}) as Record<string, unknown>;
    return {
      ...st,
      profile: {
        ...profile,
        resume_file: {
          file: `resumes/${String(st.source_id)}.enc`,
          content_type: r.contentType,
          size_bytes: r.bytes.length,
          sha256: sha(r.bytes),
        },
      },
    };
  });
  const studentsText =
    opts.rawStudentsText ?? students.map((s) => JSON.stringify(s)).join("\n") + "\n";
  const problemsText = (opts.problems ?? []).map((p) => JSON.stringify(p)).join("\n");
  const studentsEnc = encryptBundleText(studentsText, key);
  const problemsEnc = encryptBundleText(problemsText, key);
  const resumeFiles: Record<string, Record<string, unknown>> = {};
  const resumeEnc: [string, Buffer][] = [];
  for (const [id, r] of Object.entries(resumes)) {
    const enc = encryptBundleText(r.bytes, key);
    resumeEnc.push([id, enc]);
    resumeFiles[`resumes/${id}`] = { records: 1, sha256: sha(r.bytes), encrypted_sha256: sha(enc) };
  }
  const version = opts.version ?? (resumeEnc.length > 0 ? 2 : 1);
  const keyStyle = opts.manifestKeys ?? (version >= 2 ? "plain" : "enc");
  const entries = (name: string, entry: Record<string, unknown>): Record<string, unknown> => {
    if (keyStyle === "both") return { [name]: entry, [`${name}.enc`]: entry };
    return { [keyStyle === "enc" ? `${name}.enc` : name]: entry };
  };
  const manifest = {
    format: "badabhai-campus-student-export",
    version,
    generated_at: opts.generatedAt ?? "2026-11-17T18:00:00.000+05:30",
    read_only: true,
    source: { supabase_project_ref: "test" },
    scope: opts.scope ?? { students: "all" },
    next_since: "2026-11-17T17:50:00.000+05:30",
    counts: { students: opts.students.length },
    encryption: {
      scheme: "aes-256-gcm",
      kdf: "scrypt",
      N: 32768,
      r: 8,
      p: 1,
      salt: salt.toString("base64"),
    },
    files: {
      ...entries("students.jsonl", {
        records: opts.students.length,
        sha256: opts.badStudentsSha ? "0".repeat(64) : sha(studentsText),
        encrypted_sha256: sha(studentsEnc),
      }),
      ...entries("problems.jsonl", {
        records: (opts.problems ?? []).length,
        sha256: sha(problemsText),
        encrypted_sha256: sha(problemsEnc),
      }),
      ...resumeFiles,
    },
  };
  await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
  await writeFile(join(dir, "students.jsonl.enc"), studentsEnc);
  await writeFile(join(dir, "problems.jsonl.enc"), problemsEnc);
  if (resumeEnc.length > 0) await mkdir(join(dir, "resumes"));
  for (const [id, enc] of resumeEnc) {
    const out = id === opts.tamperResume ? Buffer.concat([enc, Buffer.from([0])]) : enc;
    await writeFile(join(dir, "resumes", `${id}.enc`), out);
  }
  return dir;
}

/** One synthetic student line in the v1 shape. */
export function syntheticStudent(
  sourceId: string,
  phone: string | null,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    source_id: sourceId,
    student_ref: null,
    name: `Test Student ${sourceId}`,
    phone: { value: phone, class: phone ? "good" : "missing" },
    email: null,
    city: "Pune",
    state: "Maharashtra",
    pincode: null,
    adult: true,
    rvm: {
      status: "current",
      status_source: "legacy",
      course: "AutoCAD Mechanical",
      trade: null,
      branch: { id: 2, name: "Pune" },
      jobs_access: null,
    },
    profile: {
      total_experience_months: 18,
      is_fresher: false,
      current_role: null,
      skills: ["SolidWorks"],
      cad_software: ["AutoCAD"],
      certifications: [],
      industry: "Mechanical",
      job_domain: "Design Mechanical",
      job_role: "Product Design Engineer",
      preferred_job_types: ["full_time"],
      preferred_locations: ["Pune"],
    },
    experience: [
      {
        source_id: `${sourceId}-x1`,
        source: "manual_experience",
        company_name: "Synthetic Tools Pvt Ltd",
        industry: "Mechanical",
        job_domain: "Design Mechanical",
        job_role: "Product Design Engineer",
        skills: ["SolidWorks"],
        duration_months: 14,
        is_current: false,
        start_date: "2024-01-01",
        end_date: "2025-02-28",
      },
    ],
    skill_experience: [{ skill: "SolidWorks", months: 14 }],
    certifications: [
      {
        source_id: `${sourceId}-c1`,
        name: "GD&T Basics",
        issuing_authority: "NPTEL",
        issue_date: "2023",
      },
    ],
    rvm_certifications: [
      {
        source_id: `${sourceId}-r1`,
        job_role: "Product Design Engineer",
        skills: ["SolidWorks"],
        training_months: 4,
      },
    ],
    consent: {
      basis: "bulk_move_ruling",
      ruling: "badabhai-platform#2887, 17 Nov 2026",
      campus_records: [],
    },
    created_at: "2026-01-01T00:00:00.000+05:30",
    updated_at: "2026-11-01T00:00:00.000+05:30",
    changed_at: "2026-11-01T00:00:00.000+05:30",
    ...over,
  };
}
