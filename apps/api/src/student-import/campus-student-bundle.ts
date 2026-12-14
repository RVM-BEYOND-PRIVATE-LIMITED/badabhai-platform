import { createDecipheriv, createHash, scryptSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  CAMPUS_FORM_BANDS,
  CAMPUS_FORM_LEARNED,
  type CampusFormBand,
} from "./campus-profile-mapping";

/**
 * #2887 — the reader for Campus's student export (bundle format v1,
 * RVMBeyond_jobportal `docs/api/student-export-bundle.md`, agreed on #2887 on 17 Nov 2026), and
 * version 2 (#3125 item 4, owner ruling 7 Dec 2026), which adds each student's own résumé file.
 *
 * A bundle is a folder: `manifest.json` (plain, counts only), `students.jsonl.enc` and
 * `problems.jsonl.enc` (each encrypted on its own). Version 2 adds `resumes/<source_id>.enc`, one
 * file per résumé, encrypted the same way and listed in the manifest as `resumes/<source_id>`.
 * This module:
 *   1. validates the manifest (format `badabhai-campus-student-export`, version 1 or 2);
 *   2. derives the key with scrypt (N 32768, r 8, p 1) from the passphrase and the manifest's salt;
 *   3. decrypts each file ("BBX1" ‖ iv 12 ‖ ciphertext ‖ tag 16, AES-256-GCM) — a wrong
 *      passphrase or a damaged file fails the GCM tag and throws;
 *   4. checks the plain text's sha256 against the manifest before a single line is used;
 *   5. parses each line with a schema that is STRICT on the fields the import reads and lenient on
 *      the rest (a later Campus field never breaks the import; a malformed one we use is a
 *      per-line error, reported with its line number and Campus id, never a silent skip);
 *   6. (v2) checks EVERY résumé file before the import writes anything: its path is exactly
 *      `resumes/<source_id>.enc`, its manifest entry exists with the line's sha256, the file's
 *      own hash matches, it decrypts, and the plain bytes match the sha256 and the size. Any
 *      mismatch refuses the WHOLE bundle (fail closed): a tampered résumé is a tampered bundle.
 *
 * The PASSPHRASE comes from the caller (the CLI reads `CAMPUS_EXPORT_PASSPHRASE` from the
 * environment): never an argument, never logged, never in an error message.
 */

export const STUDENT_BUNDLE_FORMAT = "badabhai-campus-student-export";
/** The first version: students and problems only. */
export const STUDENT_BUNDLE_VERSION = 1;
/** #3125 item 4: version 1 plus each student's own résumé file. */
export const STUDENT_BUNDLE_VERSION_WITH_RESUMES = 2;
const MAGIC = Buffer.from("BBX1", "ascii");
const IV_BYTES = 12;
const TAG_BYTES = 16;

const SourceId = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
const MaybeString = z.string().nullish();
const StringList = z.array(z.string()).nullish();
const Months = z.number().nullish();

const FileEntry = z.object({
  records: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  encrypted_sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

export const StudentBundleManifestSchema = z.looseObject({
  format: z.literal(STUDENT_BUNDLE_FORMAT),
  version: z.union([
    z.literal(STUDENT_BUNDLE_VERSION),
    z.literal(STUDENT_BUNDLE_VERSION_WITH_RESUMES),
  ]),
  generated_at: z.string(),
  read_only: z.literal(true),
  scope: z.union([
    z.looseObject({ students: z.literal("all") }),
    z.looseObject({ students: z.literal("since"), since: z.string() }),
    z.looseObject({ students: z.literal("list") }),
  ]),
  next_since: z.string().nullish(),
  counts: z.record(z.string(), z.unknown()),
  encryption: z.looseObject({
    scheme: z.literal("aes-256-gcm"),
    kdf: z.literal("scrypt"),
    N: z.literal(32768),
    r: z.literal(8),
    p: z.literal(1),
    salt: z.string().min(1),
  }),
  // Each entry is read through `fileEntryOf`, which accepts both key forms Campus writes.
  files: z.record(z.string(), z.unknown()),
});

/**
 * A file's manifest entry. Version 2 keys it by its name (`students.jsonl`); version 1, as Campus
 * has always written it, by its file name on disk (`students.jsonl.enc`). Both are read, so a
 * version 1 bundle stays byte for byte what Campus writes. A manifest naming the file both ways is
 * refused: two entries for one file means the manifest cannot be trusted.
 */
export function fileEntryOf(
  files: Record<string, unknown>,
  name: string,
): z.infer<typeof FileEntry> {
  const plain = files[name];
  const onDisk = files[`${name}.enc`];
  if (plain !== undefined && onDisk !== undefined) {
    throw new StudentBundleError(`manifest.json lists ${name} twice (with and without .enc)`);
  }
  const entry = FileEntry.safeParse(plain ?? onDisk);
  if (!entry.success) {
    throw new StudentBundleError(`manifest.json has no valid entry for ${name}`);
  }
  return entry.data;
}
export type StudentBundleManifest = z.infer<typeof StudentBundleManifestSchema>;

/** The phone classes Campus assigns (only `good` gets a BadaBhai login). */
export const CAMPUS_PHONE_CLASSES = [
  "good",
  "shared",
  "company_number",
  "not_mobile",
  "missing",
] as const;

/**
 * #3127 — who the Campus candidate is (Campus's `candidate_student_type`): an RVM student or
 * alumnus (`rvm`), or a candidate who is not (`external`). Additive to bundle v1 and optional: a
 * line without it is an RVM line, as every line was before.
 */
export const CAMPUS_CANDIDATE_STUDENT_TYPES = ["rvm", "external"] as const;
export type CampusCandidateStudentType = (typeof CAMPUS_CANDIDATE_STUDENT_TYPES)[number];

export const CampusStudentLineSchema = z.looseObject({
  source_id: SourceId,
  candidate_student_type: z.enum(CAMPUS_CANDIDATE_STUDENT_TYPES).nullish(),
  student_ref: MaybeString,
  name: MaybeString,
  /** #3227 — kept only for online interview invites, and only while that switch is on. */
  email: MaybeString,
  phone: z.looseObject({
    value: z
      .string()
      .regex(/^[6-9]\d{9}$/)
      .nullable(),
    class: z.enum(CAMPUS_PHONE_CLASSES),
  }),
  city: MaybeString,
  state: MaybeString,
  adult: z.boolean().nullable(),
  rvm: z
    .looseObject({
      status: z.enum(["current", "alumnus"]).nullish(),
      // #3125 — RVM's Student API jobs access (RVMBeyond_jobportal#216): true only when the full
      // fee is paid. Sent only with `status_source: "student_api"`; null for a legacy-sourced row.
      jobs_access: z.boolean().nullish(),
      course: MaybeString,
      trade: MaybeString,
      branch: z.looseObject({ id: z.number().nullish(), name: MaybeString }).nullish(),
    })
    .nullish(),
  profile: z
    .looseObject({
      total_experience_months: Months,
      is_fresher: z.boolean().nullish(),
      skills: StringList,
      cad_software: StringList,
      certifications: StringList,
      industry: MaybeString,
      job_domain: MaybeString,
      job_role: MaybeString,
      preferred_locations: StringList,
      // #3125 item 4 (bundle v2): the student's own résumé file, or null. The type and size are
      // checked against BadaBhai's own limits at import time, not here.
      resume_file: z
        .looseObject({
          file: z.string().min(1).max(200),
          content_type: z.string().min(1).max(200),
          size_bytes: z.number().int().positive(),
          sha256: z.string().regex(/^[0-9a-f]{64}$/),
        })
        .nullish(),
    })
    .nullish(),
  experience: z
    .array(
      z.looseObject({
        source: MaybeString,
        company_name: MaybeString,
        job_role: MaybeString,
        job_domain: MaybeString,
        skills: StringList,
        duration_months: Months,
        is_current: z.boolean().nullish(),
        start_date: MaybeString,
        end_date: MaybeString,
      }),
    )
    .nullish(),
  skill_experience: z.array(z.looseObject({ skill: MaybeString, months: Months })).nullish(),
  certifications: z
    .array(
      z.looseObject({
        name: MaybeString,
        issuing_authority: MaybeString,
        issue_date: MaybeString,
      }),
    )
    .nullish(),
  rvm_certifications: z
    .array(
      z.looseObject({
        job_role: MaybeString,
        job_domain: MaybeString,
        skills: StringList,
        training_months: Months,
      }),
    )
    .nullish(),
  consent: z
    .looseObject({
      basis: MaybeString,
      campus_records: z
        .array(
          z.looseObject({
            purpose: MaybeString,
            text_version: MaybeString,
            source: MaybeString,
            given_at: MaybeString,
            // #3204 R90 — when he withdrew this consent on Campus (BadaBhai's proposal, owner
            // ruling 12 Dec 2026). Any value but absent, null or blank text marks the record
            // withdrawn; not only text, so a malformed marker withdraws instead of failing the
            // line (`campusWithdrawalOf`).
            withdrawn_at: z.unknown().optional(),
          }),
        )
        .nullish(),
    })
    .nullish(),
  // #3204 B3 — the Campus profile form (additive to v1 and v2; a line without it reads as it did).
  // Strict on what the import reads (the trade, each skill's id, "course"/"job" and band); the rest
  // (versions, level, times) is carried for the record and never decides a skill.
  form: z
    .looseObject({
      catalogue_version: MaybeString,
      form_version: MaybeString,
      role_kind: z.string().min(1).max(64),
      trade_level: MaybeString,
      skills: z
        .array(
          z.looseObject({
            skill_id: z.string().min(1).max(64),
            learned: z.enum(CAMPUS_FORM_LEARNED),
            band: z.enum(CAMPUS_FORM_BANDS as [CampusFormBand, ...CampusFormBand[]]).nullish(),
          }),
        )
        .max(100),
      completed_at: MaybeString,
      profile_version: z.number().int().nonnegative().nullish(),
    })
    .nullish(),
  changed_at: MaybeString,
});
export type CampusStudentLine = z.infer<typeof CampusStudentLineSchema>;

export const CampusProblemLineSchema = z.looseObject({
  kind: z.string().min(1),
  candidate_source_id: SourceId,
});
export type CampusProblemLine = z.infer<typeof CampusProblemLineSchema>;

/** One student line, parsed, with what makes a re-run idempotent. */
export interface ParsedStudentLine {
  readonly lineNo: number;
  readonly student: CampusStudentLine;
  /** sha256 of the line's canonical JSON (keys sorted): an unchanged record hashes the same. */
  readonly contentHash: string;
}

/** A line the schema refused: never imported, always reported. */
export interface StudentLineError {
  readonly lineNo: number;
  /** The Campus id, when the line had a readable one. */
  readonly sourceId: string | null;
  readonly issues: readonly string[];
}

/**
 * #3125 item 4 — the résumé files of a v2 bundle, read again when the import needs one. Every file
 * was already verified when the bundle was read; `read` verifies it again (the folder could have
 * changed since), so a caller never holds bytes that were not checked against the manifest.
 */
export interface StudentResumeFiles {
  /** Whether this Campus id has a verified résumé file in the bundle. */
  has(sourceId: string): boolean;
  /** The plain bytes. Throws `StudentBundleError` when the file no longer verifies. */
  read(sourceId: string): Promise<Buffer>;
}

export interface CampusStudentBundle {
  readonly manifest: StudentBundleManifest;
  readonly students: readonly ParsedStudentLine[];
  readonly lineErrors: readonly StudentLineError[];
  readonly problems: readonly CampusProblemLine[];
  /** The résumé files (a v1 bundle has none). */
  readonly resumes: StudentResumeFiles;
}

/** Refused before anything is read: a wrong passphrase, a damaged file, a hash mismatch. */
export class StudentBundleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StudentBundleError";
  }
}

export function deriveBundleKey(passphrase: string, saltBase64: string): Buffer {
  if (passphrase.length === 0) throw new StudentBundleError("the export passphrase is empty");
  return scryptSync(passphrase, Buffer.from(saltBase64, "base64"), 32, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
}

/** Decrypts one `.jsonl.enc` file. Throws `StudentBundleError` on a bad layout or a failed tag. */
export function decryptBundleFile(file: Buffer, key: Buffer, name: string): string {
  return decryptBundleBytes(file, key, name).toString("utf8");
}

/** Decrypts one BBX1 file to its plain bytes (a résumé is binary). Same errors as above. */
export function decryptBundleBytes(file: Buffer, key: Buffer, name: string): Buffer {
  if (file.length < MAGIC.length + IV_BYTES + TAG_BYTES || !file.subarray(0, 4).equals(MAGIC)) {
    throw new StudentBundleError(`${name}: not a BBX1 file`);
  }
  const iv = file.subarray(4, 4 + IV_BYTES);
  const tag = file.subarray(file.length - TAG_BYTES);
  const body = file.subarray(4 + IV_BYTES, file.length - TAG_BYTES);
  try {
    // The tag length is pinned: GCM would otherwise accept a truncated (forgeable) tag.
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    // Never the passphrase or the key in the message.
    throw new StudentBundleError(`${name}: decryption failed (wrong passphrase or damaged file)`);
  }
}

export function sha256Hex(text: string | Buffer): string {
  return typeof text === "string"
    ? createHash("sha256").update(text, "utf8").digest("hex")
    : createHash("sha256").update(text).digest("hex");
}

/**
 * The line as it is hashed for "did this student change?": the whole line, minus
 * `profile.resume_file` (#3125 item 4). The résumé step is idempotent on its own, so leaving it out
 * keeps a v1 line and the same line in v2 at ONE hash: moving to v2 does not mark every student
 * changed and re-run every profile write.
 */
function hashableLine(json: unknown): unknown {
  if (json === null || typeof json !== "object") return json;
  const line = json as Record<string, unknown>;
  const profile = line.profile;
  if (profile === null || typeof profile !== "object" || !("resume_file" in profile)) return json;
  const { resume_file: _resumeFile, ...rest } = profile as Record<string, unknown>;
  return { ...line, profile: rest };
}

/** JSON with object keys sorted at every level: one record always hashes to one value. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function lines(text: string): { lineNo: number; raw: string }[] {
  return text
    .split("\n")
    .map((raw, i) => ({ lineNo: i + 1, raw: raw.trim() }))
    .filter((l) => l.raw.length > 0);
}

function issuesOf(error: z.ZodError): string[] {
  return error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(line)"}: ${i.message}`);
}

/** Parses decrypted `students.jsonl` text. Exported for the tests. */
export function parseStudentLines(text: string): {
  students: ParsedStudentLine[];
  lineErrors: StudentLineError[];
} {
  const students: ParsedStudentLine[] = [];
  const lineErrors: StudentLineError[] = [];
  const seen = new Set<string>();
  for (const { lineNo, raw } of lines(text)) {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      lineErrors.push({ lineNo, sourceId: null, issues: ["not valid JSON"] });
      continue;
    }
    const sourceId =
      json !== null &&
      typeof json === "object" &&
      typeof (json as { source_id?: unknown }).source_id === "string"
        ? (json as { source_id: string }).source_id
        : null;
    const parsed = CampusStudentLineSchema.safeParse(json);
    if (!parsed.success) {
      lineErrors.push({ lineNo, sourceId, issues: issuesOf(parsed.error) });
      continue;
    }
    if (seen.has(parsed.data.source_id)) {
      lineErrors.push({ lineNo, sourceId, issues: ["source_id appears twice in the bundle"] });
      continue;
    }
    seen.add(parsed.data.source_id);
    students.push({
      lineNo,
      student: parsed.data,
      contentHash: sha256Hex(canonicalJson(hashableLine(json))),
    });
  }
  return { students, lineErrors };
}

/** Parses decrypted `problems.jsonl` text; a malformed problem line is dropped from the counts. */
export function parseProblemLines(text: string): CampusProblemLine[] {
  const out: CampusProblemLine[] = [];
  for (const { raw } of lines(text)) {
    try {
      const parsed = CampusProblemLineSchema.safeParse(JSON.parse(raw));
      if (parsed.success) out.push(parsed.data);
    } catch {
      // A broken problem line only lowers a count in the report; it never blocks the import.
    }
  }
  return out;
}

/** Reads, decrypts, verifies and parses a whole bundle folder. */
export async function readCampusStudentBundle(
  dir: string,
  passphrase: string,
): Promise<CampusStudentBundle> {
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  } catch {
    throw new StudentBundleError("manifest.json is missing or not JSON");
  }
  const manifest = StudentBundleManifestSchema.safeParse(manifestJson);
  if (!manifest.success) {
    throw new StudentBundleError(
      `manifest.json is not a v1 or v2 student export: ${issuesOf(manifest.error).join("; ")}`,
    );
  }
  const key = deriveBundleKey(passphrase, manifest.data.encryption.salt);

  const open = async (name: "students.jsonl" | "problems.jsonl"): Promise<string> => {
    let file: Buffer;
    try {
      file = await readFile(join(dir, `${name}.enc`));
    } catch {
      throw new StudentBundleError(`${name}.enc is missing`);
    }
    const expected = fileEntryOf(manifest.data.files, name);
    if (
      expected.encrypted_sha256 &&
      createHash("sha256").update(file).digest("hex") !== expected.encrypted_sha256
    ) {
      throw new StudentBundleError(`${name}.enc does not match the manifest's encrypted_sha256`);
    }
    const text = decryptBundleFile(file, key, name);
    if (sha256Hex(text) !== expected.sha256) {
      throw new StudentBundleError(`${name}: the plain text does not match the manifest's sha256`);
    }
    return text;
  };

  const { students, lineErrors } = parseStudentLines(await open("students.jsonl"));
  const problems = parseProblemLines(await open("problems.jsonl"));
  const resumes = await verifyResumeFiles(dir, key, manifest.data, students);
  return { manifest: manifest.data, students, lineErrors, problems, resumes };
}

/** The one path a résumé file may have: anything else (`..`, a folder, another id) is refused. */
export function resumeFilePath(sourceId: string): string {
  return `resumes/${sourceId}.enc`;
}

/** Its manifest key: the file's name without `.enc`, as `students.jsonl` is for `.jsonl.enc`. */
export function resumeManifestKey(sourceId: string): string {
  return `resumes/${sourceId}`;
}

/**
 * #3125 item 4 — checks every résumé file a v2 bundle names, before anything is imported, and
 * returns the reader the import uses later. A v1 bundle may not name one (a résumé needs v2).
 */
async function verifyResumeFiles(
  dir: string,
  key: Buffer,
  manifest: StudentBundleManifest,
  students: readonly ParsedStudentLine[],
): Promise<StudentResumeFiles> {
  const files = manifest.files as Record<string, unknown>;
  const declared = new Map<string, { sha256: string; sizeBytes: number }>();
  for (const { student } of students) {
    const resume = student.profile?.resume_file;
    if (!resume) continue;
    if (manifest.version !== STUDENT_BUNDLE_VERSION_WITH_RESUMES) {
      throw new StudentBundleError(
        `a version ${manifest.version} bundle names a résumé file (line ${student.source_id}); résumés need version 2`,
      );
    }
    if (resume.file !== resumeFilePath(student.source_id)) {
      throw new StudentBundleError(
        `${student.source_id}: the résumé path is not ${resumeFilePath(student.source_id)}`,
      );
    }
    const entry = FileEntry.safeParse(files[resumeManifestKey(student.source_id)]);
    if (!entry.success || !entry.data.encrypted_sha256) {
      throw new StudentBundleError(
        `${student.source_id}: the manifest has no résumé entry with both hashes`,
      );
    }
    if (entry.data.sha256 !== resume.sha256) {
      throw new StudentBundleError(
        `${student.source_id}: the line's résumé sha256 differs from the manifest's`,
      );
    }
    declared.set(student.source_id, { sha256: resume.sha256, sizeBytes: resume.size_bytes });
  }

  const read = async (sourceId: string): Promise<Buffer> => {
    const want = declared.get(sourceId);
    if (!want) throw new StudentBundleError(`${sourceId}: no résumé file in this bundle`);
    const name = resumeFilePath(sourceId);
    let file: Buffer;
    try {
      file = await readFile(join(dir, name));
    } catch {
      throw new StudentBundleError(`${name} is missing`);
    }
    const entry = FileEntry.parse(files[resumeManifestKey(sourceId)]);
    if (createHash("sha256").update(file).digest("hex") !== entry.encrypted_sha256) {
      throw new StudentBundleError(`${name} does not match the manifest's encrypted_sha256`);
    }
    const bytes = decryptBundleBytes(file, key, name);
    if (sha256Hex(bytes) !== want.sha256 || bytes.length !== want.sizeBytes) {
      throw new StudentBundleError(
        `${name}: the plain bytes do not match the line's sha256 and size`,
      );
    }
    return bytes;
  };

  // Every file is checked now, before the import writes anything; the bytes are not kept.
  for (const sourceId of declared.keys()) await read(sourceId);

  return { has: (sourceId) => declared.has(sourceId), read };
}
