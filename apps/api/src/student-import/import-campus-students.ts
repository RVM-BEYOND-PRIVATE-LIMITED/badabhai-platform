import { randomUUID } from "node:crypto";
import { OnlineInterviewsRepository } from "../online-interviews/online-interviews.repository";
import { normalizeEmail } from "../online-interviews/student-email";
import { and, eq, inArray, sql as dsql } from "drizzle-orm";
import {
  studentImportBatches,
  studentImportRows,
  studentImportSubjects,
  studentVisibility,
  workerInstituteLinks,
  workerOrigins,
  workerCertificates,
  workerEmployment,
  workerEmploymentRole,
  workerProfiles,
  workers,
  workerSkills,
  readPostingEnabledKinds,
  type Database,
  type WorkerConsent,
} from "@badabhai/db";
import type { PayloadInputOf } from "@badabhai/event-schema";
import type { EventsService } from "../events/events.service";
import { StudentImportRepository } from "./student-import.repository";
import { InstituteLinkRepository } from "../campus-link/institute-link.repository";
import { StudentRefSchema } from "../campus-link/campus-link.contract";
import { WorkerSkillsRepository } from "../match/worker-skills.repository";
import {
  IMPORTED_CONSENT_PREFIX,
  isImportedConsent,
  recordImportedConsent,
} from "../student-move/imported-consent";
import { WorkersRepository } from "../workers/workers.repository";
import {
  CAMPUS_MOVE_CONSENT_PREFIX,
  campusConsentLive,
  campusConsentOf,
  campusWithdrawalOf,
  moveWithdrawnAtOf,
  moveWithdrawnAtWithin,
  recordCampusMoveConsent,
  revokeImportedCampusConsents,
  withdrawCampusMoveConsents,
  type CampusConsent,
} from "./campus-consent";
import { WorkerFieldSourcesRepository } from "../student-move/worker-field-sources";
import {
  liveMoveConsentsOf,
  MOVE_CONSENT_VERSIONS_BY_PATH,
  studentMoveConsentsPresent,
  type MoveConsentPath,
} from "../student-move/student-move-consent";
import type {
  CampusCandidateStudentType,
  CampusStudentBundle,
  CampusStudentLine,
  ParsedStudentLine,
} from "./campus-student-bundle";
import {
  mapCampusStudentProfile,
  type CampusMappingContext,
  type MappedStudentProfile,
  type UnmappedField,
  type UnmappedReason,
} from "./campus-profile-mapping";

/**
 * #2887 step 3 — importing Campus's student export into BadaBhai (ADR-0067).
 *
 * ONE STUDENT, ONE TRANSACTION. Each student is decided from what BadaBhai already holds (the
 * ledger's subject for his Campus id, the worker on his phone), then written in its own
 * transaction with his ledger row. A failure rolls back that student only and is a `failed`
 * ledger row with a reason code; the run goes on.
 *
 * CONSENT FIRST, LINKED NOT SKIPPED (#3125, ADR-0067 amendment of 3 Dec 2026). A student moves
 * once he has signed in to BadaBhai on his own phone and agreed to the move in the worker app
 * (`student_move_consents`). His Campus record is then LINKED to that worker, whether he signed up
 * for the move or was a BadaBhai worker long before.
 *
 * CONSENT ON CAMPUS (#3204 B2, ADR-0067 amendment of 11 Dec 2026). A line that carries the new
 * Campus consent (`campus-consent.ts`) moves on it: an existing worker on his phone is LINKED by the
 * same rules, and a student with no BadaBhai account is CREATED as a pending, hidden worker
 * (`createStudent`). A line without it follows the 3 Dec route until Phase 2.
 *
 * WHAT IS HELD (a `held` ledger row, nothing else written):
 *   - his phone is not a usable mobile of his own (`phone_missing`, `phone_not_mobile`,
 *     `phone_shared`, `phone_company_number`) — one phone is one person, the placement team
 *     resolves those first;
 *   - Campus says he is under 18 (`under_18`);
 *   - he is not shown to qualify ({@link eligibilityHoldFor}): a current student without the
 *     Student API's jobs access, or a value the bundle does not carry — never a guess;
 *   - no BadaBhai account on his phone yet and no Campus consent (`awaiting_sign_up`), or an
 *     account that has not agreed to the move, or has withdrawn (`awaiting_consent`);
 *   - a Campus consent with a `student_ref` that is not a valid ref (`student_ref_invalid`). No ref
 *     at all creates him on his Campus id, and links the ref when a later export carries it
 *     (owner ruling 12 Dec 2026, Campus Q1 option b);
 *   - his phone belongs to another moved student (`phone_shared`), or his phone changed on Campus
 *     since he was moved (`phone_changed`): a login never moves without the person.
 *
 * A LINK writes, on the worker he already is, only the fields that are not his own. A field is his
 * when he marked it by editing it, or when he already holds data in it (then it is marked `worker`
 * now, so no later sync ever writes it). No origin, institute link, consent row or visibility row
 * is written: those would re-label or hide a worker, and an existing worker is never hidden.
 *
 * A CHANGED STUDENT (same Campus id, new content, consent still live) gets the same rule again.
 *
 * Writes nothing in a dry run: the same decisions and mapping, reported.
 *
 * OUTSIDE CANDIDATES (#3127, switch-over phase 8). A line Campus marks
 * `candidate_student_type: "external"` (with no RVM record) is a Campus candidate who is not an RVM
 * student. He moves by the same rules (consent first, linked not skipped, his own data never
 * overwritten), but his consent must be to the outside-candidate text, and only while
 * CAMPUS_CANDIDATE_MOVE_ENABLED is on (off: held `candidate_move_off`). The RVM holds (fee,
 * status) never apply to him; an RVM student never moves on this path. The report counts outside
 * candidates on their own as well.
 *
 * ROLES (#3014) are translated by the one Campus table (pack section 7). The trade release switch
 * (#3002) is read ONCE per run: a role, or a Campus-form trade or skill, whose trade companies
 * cannot post yet is held (reported, no skill). A failed read refuses the run before anything is
 * written.
 *
 * THE CAMPUS PROFILE FORM (#3204 B3, ADR-0067 amendment of 11 Dec 2026). A line that carries the
 * form takes its match skills from the form only (owner ruling Q7): "learned in course" at 0
 * months, "used on a job" at its band. No trade comes from the RVM course, and an RVM
 * certification's training months never count, on any line (D3–D5).
 */

/** The fields the import may write, as admin-override fact keys (the marker's vocabulary). */
export const IMPORT_FIELD_KEYS = [
  "current_city",
  "role",
  "skills",
  "experience",
  "work_history",
  "certifications",
] as const;
export type ImportFieldKey = (typeof IMPORT_FIELD_KEYS)[number];

/** Encryption and phone hashing, as PiiCryptoService does them. */
export interface ImportCrypto {
  encrypt(plaintext: string): string;
  hashPhone(phoneE164: string): string;
  /** #3227 — the email's equality hash (`PiiCryptoService.hmac`); needed to keep emails. */
  hmac?(value: string): string;
}

/**
 * What the run did to one student. `linked` is his first write onto the worker he already is
 * (ledger action `updated`, reason `linked`: the 0182 ledger's closed action list is unchanged).
 */
export type StudentAction = "created" | "linked" | "updated" | "unchanged" | "held" | "failed";

export interface StudentOutcome {
  readonly sourceId: string;
  /** #3127 — an RVM student's line, or an outside candidate's. */
  readonly candidateType: CampusCandidateStudentType;
  readonly action: StudentAction;
  readonly reason: string | null;
  readonly workerId: string | null;
  readonly fieldsWritten: readonly string[];
  /** #3204 (Campus Q1) — this write linked a `student_ref` to a student created without one. */
  readonly refLinked?: boolean;
  /** This line's `student_ref` differs from his link's, or is malformed: nothing was changed. */
  readonly refMismatch?: boolean;
  /** #3204 — he consented on Campus again after a withdrawal: his imported consent row is back. */
  readonly consentRestored?: boolean;
}

export interface ImportReport {
  readonly mode: "dry_run" | "apply";
  readonly batchId: string | null;
  /**
   * Whether `student_move_consents` exists. Missing, no student has agreed yet: every student who
   * qualifies is held `awaiting_consent` / `awaiting_sign_up`, and `--apply` is refused.
   */
  readonly consentRecords: "present" | "missing";
  readonly manifest: {
    readonly generatedAt: string;
    readonly scope: unknown;
    readonly nextSince: string | null;
    readonly counts: unknown;
  };
  readonly totals: Record<StudentAction, number> & { readonly lineErrors: number };
  readonly heldByReason: Record<string, number>;
  /**
   * #3127 — the outside candidates on their own (they are counted in `totals` and `heldByReason`
   * too): how many lines Campus marked external, and what happened to them.
   */
  readonly externals: {
    readonly lines: number;
    readonly totals: Record<StudentAction, number>;
    readonly heldByReason: Record<string, number>;
  };
  readonly failedByReason: Record<string, number>;
  /**
   * #3204 R90 — lines whose Campus consent Campus marked withdrawn (`withdrawn_at`) and whose
   * student already moved (`marked`), and the Campus consent rows the run stamped withdrawn on
   * those workers (`closed`; always 0 in a dry run).
   */
  readonly campusWithdrawals: {
    readonly marked: number;
    readonly closed: number;
    /** Imported (`campus_import:`) consent rows revoked, each worker with one `consent.revoked`. */
    readonly revoked: number;
  };
  /**
   * #3204 (Campus Q1, option b) — students created earlier without a `student_ref` whose ref this
   * export carried: their institute link was written now.
   */
  readonly refsLinked: number;
  /**
   * Linked students whose export carried a DIFFERENT or malformed `student_ref` than their link: left as
   * they are (the link is never moved by the import) and counted here for the placement team.
   */
  readonly refsMismatched: number;
  /** Whether this run could create a student without a `student_ref` (the CLI switch). */
  readonly createWithoutRef: boolean;
  /**
   * Students the import created who consented on Campus again after a withdrawal: a new
   * `campus_import:` consent row was written for each (see `restoreImportedConsent`).
   */
  readonly consentsRestored: number;
  readonly problemsByKind: Record<string, number>;
  /** The values the owner rules on: each unmapped value and how many students carry it. */
  readonly unmapped: readonly {
    readonly field: UnmappedField;
    readonly value: string;
    readonly reason: UnmappedReason;
    readonly students: number;
  }[];
  /** Roles and courses ruled "label only" (no skill, not held), with how many students. */
  readonly labelOnly: readonly {
    readonly field: "job_role" | "course";
    readonly value: string;
    readonly students: number;
  }[];
  readonly lineErrors: readonly {
    line: number;
    sourceId: string | null;
    issues: readonly string[];
  }[];
  /** Ids only: never a name or a phone. */
  readonly students: readonly StudentOutcome[];
}

export interface ImportOptions {
  readonly apply: boolean;
  /** The ledger label; required to apply. */
  readonly batchLabel: string | null;
  /** A `--since` run: the manifest must say so, and the batch records it. */
  readonly since: boolean;
  readonly limit?: number;
  readonly now?: Date;
  /** The release switch, when the caller already read it; read from the database otherwise. */
  readonly postingEnabled?: ReadonlySet<string>;
  /**
   * #3127 — CAMPUS_CANDIDATE_MOVE_ENABLED. Off (the default): every outside candidate is held
   * `candidate_move_off`, consent or not.
   */
  readonly candidateMoveEnabled?: boolean;
  /**
   * Required to apply (#3204, Campus Q1): a withdrawal Campus marks in its export revokes the
   * imported consent with a `consent.revoked`, on the import's own transaction.
   */
  readonly events?: Pick<EventsService, "emit">;
  /** See {@link DecideOptions.createWithoutRef}. */
  readonly createWithoutRef?: boolean;
  /**
   * #3227 — keep each moved student's email for online interviews (ADR-0073): on only while
   * ONLINE_INTERVIEWS_ROLLOUT is pilot or on. Applying with it on needs migration 0207.
   */
  readonly recordStudentEmails?: boolean;
}

/** Refused before anything is read or written. */
export class StudentImportRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StudentImportRefused";
  }
}

/** The pure part of the decision: why a line is held whatever BadaBhai holds, or null. */
export function holdReasonFor(student: CampusStudentLine): string | null {
  switch (student.phone.class) {
    case "missing":
      return "phone_missing";
    case "not_mobile":
      return "phone_not_mobile";
    case "shared":
      return "phone_shared";
    case "company_number":
      return "phone_company_number";
    case "good":
      break;
  }
  if (student.phone.value === null) return "phone_missing";
  if (student.adult === false) return "under_18";
  return null;
}

/**
 * #3127 — the line's path. Only a line Campus marks `external` is an outside candidate; a line
 * without the field is an RVM line, as every v1 line was before it.
 */
export function candidateTypeOf(student: CampusStudentLine): CampusCandidateStudentType {
  return student.candidate_student_type === "external" ? "external" : "rvm";
}

/** The consent each path needs: an outside candidate's own text, or an RVM student's. */
export function consentPathFor(type: CampusCandidateStudentType): MoveConsentPath {
  return type === "external" ? "campus_candidate" : "rvm_student";
}

/** Why a student is not shown to qualify for the move (#3125, #3127). */
export type EligibilityHold =
  /** A current student whose Student API jobs access is closed (the full fee is not paid). */
  | "no_jobs_access"
  /** A current student whose row carries no jobs access (a legacy-sourced row sends null). */
  | "fee_status_unknown"
  /** Campus sent no current/alumnus status. */
  | "rvm_status_unknown"
  /** #3127 — marked external, yet the line carries an RVM record: Campus resolves which he is. */
  | "student_type_conflict";

/**
 * WHO MOVES (owner, 3 Dec 2026): current students who have paid the full fee (the Student API's
 * jobs access, RVMBeyond_jobportal#216) and alumni who COMPLETED the course. Read only from what
 * the bundle carries; a value it does not carry holds the student with its own reason code (the
 * report counts them for the owner), never a guess:
 *   - a current student moves only on `rvm.jobs_access = true`; null (Campus could not tell) is
 *     held `fee_status_unknown`, false is held `no_jobs_access`. The bundle never carries the
 *     full-fee flag itself;
 *   - an alumnus moves: Campus's `alumnus` status (the Student API's `is_alumni` minus dropouts,
 *     or the legacy sync's `rvm_og`) counts as "completed the course" (owner, 4 Dec 2026). Until
 *     that ruling every alumnus was held `course_completion_unknown`; the code is retired, and old
 *     reports that carry it keep it as a plain count.
 *
 * AN OUTSIDE CANDIDATE (#3127) qualifies on Campus's word alone, provided the line carries no RVM
 * record at all: none of the RVM holds applies to him, and a line that says both is held.
 * Pure: exported for the tests.
 */
export function eligibilityHoldFor(student: CampusStudentLine): EligibilityHold | null {
  if (candidateTypeOf(student) === "external") {
    return student.rvm == null ? null : "student_type_conflict";
  }
  switch (student.rvm?.status) {
    case "current":
      if (student.rvm.jobs_access === true) return null;
      return student.rvm.jobs_access === false ? "no_jobs_access" : "fee_status_unknown";
    case "alumnus":
      return null;
    default:
      return "rvm_status_unknown";
  }
}

/** What BadaBhai already holds for one line. */
export interface StudentState {
  /** The ledger's subject for his Campus id. */
  readonly subject: { readonly workerId: string; readonly contentHash: string } | null;
  /** The worker on his phone. */
  readonly workerOnPhone: { readonly id: string } | null;
  /** Whether a subject (any Campus id) already maps to that worker. */
  readonly workerOnPhoneHasSubject: boolean;
  /**
   * Whether the worker on his phone has a live move consent (`student_move_consents`) to the
   * text of this line's path (#3127: an RVM student's or an outside candidate's).
   */
  readonly consented: boolean;
  /**
   * #3204 B2 — the line carries a Campus consent the import may act on (`campusConsentOf`), and
   * he has not withdrawn on BadaBhai since he gave it (`campusConsentLive`). RVM lines only.
   */
  readonly campusConsent?: boolean;
}

/** What the run was told, beyond the line and BadaBhai's state. */
export interface DecideOptions {
  /** #3127 — CAMPUS_CANDIDATE_MOVE_ENABLED. Off (the default): outside candidates are held. */
  readonly candidateMoveEnabled?: boolean;
  /**
   * #3204 (Campus Q1) — CAMPUS_CREATE_WITHOUT_REF_ENABLED, the import CLI's switch. Off (the
   * default): a consented student without a `student_ref` is held `student_ref_missing`, as
   * before. On only once Campus's withdrawal marker is live in production: until then nothing could
   * withdraw a student created without a ref (security review of the change, B1).
   */
  readonly createWithoutRef?: boolean;
}

/** The reasons a student who qualifies is held until he acts himself. */
export const WAITING_FOR_STUDENT = ["awaiting_sign_up", "awaiting_consent"] as const;

export type StudentDecision =
  | { readonly kind: "held"; readonly reason: string; readonly workerId: string | null }
  | { readonly kind: "create"; readonly studentRef: string | null }
  | { readonly kind: "link"; readonly workerId: string }
  | { readonly kind: "update"; readonly workerId: string }
  | { readonly kind: "unchanged"; readonly workerId: string };

/** Decides one line from what BadaBhai holds. Pure: exported for the tests. */
export function decideStudent(
  line: ParsedStudentLine,
  state: StudentState,
  opts: DecideOptions = {},
): StudentDecision {
  const hold = holdReasonFor(line.student) ?? eligibilityHoldFor(line.student);
  if (hold) return { kind: "held", reason: hold, workerId: state.subject?.workerId ?? null };
  if (candidateTypeOf(line.student) === "external" && opts.candidateMoveEnabled !== true) {
    return {
      kind: "held",
      reason: "candidate_move_off",
      workerId: state.subject?.workerId ?? null,
    };
  }
  // #3204 B2: his consent on Campus (an RVM line's) counts as much as his move consent on BadaBhai.
  const consented =
    state.consented || (state.campusConsent === true && candidateTypeOf(line.student) === "rvm");
  if (state.subject) {
    if (state.workerOnPhone === null) {
      return { kind: "held", reason: "phone_changed", workerId: state.subject.workerId };
    }
    if (state.workerOnPhone.id !== state.subject.workerId) {
      return { kind: "held", reason: "phone_shared", workerId: state.subject.workerId };
    }
    // Withdrawn since he moved: nothing more moves (what moved is his BadaBhai data now).
    if (!consented) {
      return { kind: "held", reason: "awaiting_consent", workerId: state.subject.workerId };
    }
    if (state.subject.contentHash === line.contentHash) {
      return { kind: "unchanged", workerId: state.subject.workerId };
    }
    return { kind: "update", workerId: state.subject.workerId };
  }
  if (state.workerOnPhone) {
    if (state.workerOnPhoneHasSubject) {
      return { kind: "held", reason: "phone_shared", workerId: null };
    }
    // No worker id on the ledger before he agrees: the run records no link he has not made.
    if (!consented) return { kind: "held", reason: "awaiting_consent", workerId: null };
    return { kind: "link", workerId: state.workerOnPhone.id };
  }
  // #3204 B2 (ADR-0067 amendment of 11 Dec 2026): a NEW student who consented on Campus becomes a
  // worker. Owner ruling 12 Dec 2026 (Campus Q1, option b): a student Campus holds no
  // `student_ref` for yet is created on his Campus id (the ledger's subject) without an institute
  // link, and linked when a later export carries the ref. A ref that IS sent must be a valid one:
  // a malformed one is held, never dropped (fail closed).
  if (consented && state.campusConsent === true) {
    const raw = line.student.student_ref;
    if (raw === null || raw === undefined || raw.trim() === "") {
      return opts.createWithoutRef === true
        ? { kind: "create", studentRef: null }
        : { kind: "held", reason: "student_ref_missing", workerId: null };
    }
    const ref = StudentRefSchema.safeParse(raw);
    if (!ref.success) return { kind: "held", reason: "student_ref_invalid", workerId: null };
    return { kind: "create", studentRef: ref.data };
  }
  // He has not consented on Campus, and can agree on BadaBhai only once he has an account.
  return { kind: "held", reason: "awaiting_sign_up", workerId: null };
}

function clean(value: string | null | undefined, max: number): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim().replace(/\s+/g, " ");
  return v.length > 0 ? v.slice(0, max) : null;
}

/** "2024-01-31" → "2024-01"; anything else → null. */
function ymOf(value: string | null | undefined): string | null {
  const m = typeof value === "string" ? /^(\d{4})-(0[1-9]|1[0-2])/.exec(value.trim()) : null;
  return m ? `${m[1]}-${m[2]}` : null;
}

/** The student's own skill and software names, as his profile shows them (at most 30). */
function profileSkillNames(student: CampusStudentLine): string[] {
  const out = new Map<string, string>();
  for (const name of [
    ...(student.profile?.cad_software ?? []),
    ...(student.profile?.skills ?? []),
  ]) {
    const v = clean(name, 80);
    if (v && !out.has(v.toLowerCase())) out.set(v.toLowerCase(), v);
  }
  return [...out.values()].slice(0, 30);
}

/** Employment rows from the student's own experience (RVM's course row is training, not a job). */
function employmentRows(student: CampusStudentLine): {
  company: string;
  role: string | null;
  startYm: string | null;
  endYm: string | null;
}[] {
  return (student.experience ?? [])
    .filter((row) => row.source !== "rvm_training")
    .flatMap((row) => {
      const company = clean(row.company_name, 120);
      if (!company) return [];
      const startYm = ymOf(row.start_date);
      let endYm = row.is_current === true ? null : ymOf(row.end_date);
      if (startYm && endYm && endYm < startYm) endYm = null;
      return [{ company, role: clean(row.job_role, 80), startYm, endYm }];
    })
    .slice(0, 20);
}

const PROFILE_MARK = "campus";

interface WriteContext {
  readonly db: Database;
  readonly crypto: ImportCrypto;
  readonly sources: WorkerFieldSourcesRepository;
  readonly batchId: string;
  readonly now: Date;
  readonly mapping: CampusMappingContext;
  /**
   * #3204 B2 — the export's own time: no Campus consent stamped later is believed. Null when the
   * manifest's time is not a real time: then no Campus consent is believed at all (fail closed).
   */
  readonly exportedAt: Date | null;
  /** For the `consent.revoked` a marked withdrawal writes. */
  readonly events: Pick<EventsService, "emit">;
  /** One correlation id for every event of the run. */
  readonly correlationId: string;
  /** #3227 — keep the student's email (see {@link ImportOptions.recordStudentEmails}). */
  readonly recordStudentEmails: boolean;
}

/** A real instant from an ISO string, or null. */
function validDate(value: string | null | undefined): Date | null {
  if (typeof value !== "string") return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * The import fields in which the worker already holds data of his own, whatever the markers say:
 * his city, any profile row the import did not write (role, experience, skills), any job or
 * certificate row.
 *
 * MATCH SKILLS ARE NOT A FIELD HERE (ADR-0072). A `worker_skill` row of his own no longer locks
 * the `skills` field: the lock moved to each row's origin ({@link writeCampusFormSkills}). The
 * `skills` field below is the profile row's display list of skill names, which keeps the field lock.
 */
async function fieldsWithOwnData(tx: Database, workerId: string): Promise<Set<ImportFieldKey>> {
  const rows = (await tx.execute(dsql`
    SELECT
      (${workers.currentCity} IS NOT NULL AND btrim(${workers.currentCity}) <> '') AS city,
      EXISTS (
        SELECT 1 FROM ${workerProfiles}
        WHERE ${workerProfiles.workerId} = ${workers.id}
          AND coalesce(${workerProfiles.rawProfile} ->> 'import_source', '') <> ${PROFILE_MARK}
      ) AS profile,
      EXISTS (
        SELECT 1 FROM ${workerEmployment} WHERE ${workerEmployment.workerId} = ${workers.id}
      ) AS jobs,
      EXISTS (
        SELECT 1 FROM ${workerCertificates} WHERE ${workerCertificates.workerId} = ${workers.id}
      ) AS certs
    FROM ${workers}
    WHERE ${workers.id} = ${workerId}::uuid
  `)) as unknown as {
    city: boolean;
    profile: boolean;
    jobs: boolean;
    certs: boolean;
  }[];
  const r = rows[0];
  if (!r) throw new ImportStepError("worker_missing");
  const own = new Set<ImportFieldKey>();
  if (r.city) own.add("current_city");
  if (r.profile) own.add("role").add("experience").add("skills");
  if (r.jobs) own.add("work_history");
  if (r.certs) own.add("certifications");
  return own;
}

/** Which fields this run may write (`allowed`), and which of those the import already wrote. */
interface FieldPlan {
  readonly allowed: ReadonlySet<string>;
  readonly ours: ReadonlySet<string>;
}

/**
 * NEVER OVERWRITE THE WORKER'S OWN DATA (#3125). Per field:
 *   - marked `worker` (he edited it): never written;
 *   - marked `campus_import` (the import wrote it): rewritten from Campus;
 *   - unmarked and he holds data in it: his. It is marked `worker` NOW, which records its source
 *     and keeps every later sync off it, and it is not written;
 *   - unmarked and empty: the import may fill it.
 */
async function planFields(tx: Database, ctx: WriteContext, workerId: string): Promise<FieldPlan> {
  const markers = await ctx.sources.sourcesOf(workerId, IMPORT_FIELD_KEYS, tx);
  const own = await fieldsWithOwnData(tx, workerId);
  const allowed = new Set<string>();
  const ours = new Set<string>();
  const his: string[] = [];
  for (const key of IMPORT_FIELD_KEYS) {
    const marker = markers.get(key);
    if (marker === "worker") continue;
    if (marker === "campus_import") {
      allowed.add(key);
      ours.add(key);
    } else if (own.has(key)) {
      his.push(key);
    } else {
      allowed.add(key);
    }
  }
  await ctx.sources.markWorkerOwned(tx, workerId, his);
  return { allowed, ours };
}

/**
 * Writes the fields the plan allows and marks each one written `campus_import`. A field the
 * import has not written before is written only when Campus has a value for it: an empty Campus
 * field claims nothing. The profile row is the import's own (marked in raw_profile) or a new one
 * when the worker has none; a profile row the worker built is never touched.
 */
async function writeProfile(
  tx: Database,
  ctx: WriteContext,
  workerId: string,
  line: ParsedStudentLine,
  mapped: MappedStudentProfile,
  plan: FieldPlan,
): Promise<string[]> {
  const s = line.student;
  const { allowed, ours } = plan;
  const written: string[] = [];
  const city = clean(s.city, 80);
  const roleLabel = clean(s.profile?.job_role, 80);
  const domainLabel = clean(s.profile?.job_domain, 80);
  const skillNames = profileSkillNames(s);
  const totalYears =
    mapped.totalExperienceMonths === null
      ? null
      : Math.round((mapped.totalExperienceMonths / 12) * 10) / 10;
  const jobs = employmentRows(s);
  const has: Record<ImportFieldKey, boolean> = {
    current_city: city !== null,
    role: roleLabel !== null || domainLabel !== null,
    skills: skillNames.length > 0 || mapped.skills.length > 0,
    experience: totalYears !== null,
    work_history: jobs.length > 0,
    certifications: mapped.certificates.length > 0,
  };
  const writes = (key: ImportFieldKey): boolean => allowed.has(key) && (ours.has(key) || has[key]);

  const [latest] = await tx
    .select({ id: workerProfiles.id, rawProfile: workerProfiles.rawProfile })
    .from(workerProfiles)
    .where(eq(workerProfiles.workerId, workerId))
    .orderBy(dsql`${workerProfiles.createdAt} DESC`)
    .limit(1);
  const ownsLatest =
    latest !== undefined &&
    (latest.rawProfile as Record<string, unknown> | null)?.import_source === PROFILE_MARK;

  const profileKeys = (["role", "skills", "experience"] as const).filter(writes);
  const rawProfile = {
    import_source: PROFILE_MARK,
    ...(roleLabel ? { role_label: roleLabel } : {}),
    ...(domainLabel ? { domain_label: domainLabel } : {}),
  };
  if (profileKeys.length > 0 && latest === undefined) {
    await tx.insert(workerProfiles).values({
      workerId,
      profileStatus: "confirmed",
      confirmedAt: ctx.now,
      skills: writes("skills") ? skillNames : [],
      experience: writes("experience") && totalYears !== null ? { total_years: totalYears } : {},
      rawProfile: writes("role") ? rawProfile : { import_source: PROFILE_MARK },
      locationPreference: writes("current_city") && city ? { current_city: city } : {},
    });
    written.push(...profileKeys);
  } else if (profileKeys.length > 0 && ownsLatest) {
    const set: Partial<typeof workerProfiles.$inferInsert> = {};
    if (writes("skills")) set.skills = skillNames;
    if (writes("experience"))
      set.experience = totalYears === null ? {} : { total_years: totalYears };
    if (writes("role")) set.rawProfile = rawProfile;
    await tx.update(workerProfiles).set(set).where(eq(workerProfiles.id, latest!.id));
    written.push(...profileKeys);
  }

  // Match skills (ADR-0072): the import's own `campus_form` rows, whatever the field markers say.
  if (await writeCampusFormSkills(tx, ctx, workerId, mapped)) written.push(MATCH_SKILLS_LEDGER_KEY);

  if (writes("certifications")) {
    await tx.delete(workerCertificates).where(eq(workerCertificates.workerId, workerId));
    let order = 0;
    for (const c of mapped.certificates) {
      await tx.insert(workerCertificates).values({
        workerId,
        name: c.name,
        issuer: c.issuer,
        year: c.year,
        sortOrder: order++,
      });
    }
    written.push("certifications");
  }

  if (writes("work_history")) {
    await tx.delete(workerEmployment).where(eq(workerEmployment.workerId, workerId));
    let order = 0;
    for (const e of jobs) {
      const [job] = await tx
        .insert(workerEmployment)
        .values({
          workerId,
          employerNameEnc: ctx.crypto.encrypt(e.company),
          startYm: e.startYm,
          endYm: e.endYm,
          durationStated: e.startYm !== null,
          sortOrder: order++,
        })
        .returning({ id: workerEmployment.id });
      if (job && e.role) {
        await tx.insert(workerEmploymentRole).values({
          employmentId: job.id,
          roleLabel: e.role,
          startYm: e.startYm,
          endYm: e.endYm,
          sortOrder: 0,
        });
      }
    }
    written.push("work_history");
  }

  if (writes("current_city") && city) {
    await tx.update(workers).set({ currentCity: city }).where(eq(workers.id, workerId));
    written.push("current_city");
  }

  const unique = [...new Set(written)];
  // The field markers name profile fields only; the match skills follow their rows' origin.
  const fields = unique.filter((k) => (IMPORT_FIELD_KEYS as readonly string[]).includes(k));
  await ctx.sources.markImported(tx, workerId, fields, ctx.batchId);
  return unique;
}

/** The ledger's name for "this run changed his Campus-form match skills" (not a field marker). */
export const MATCH_SKILLS_LEDGER_KEY = "match_skills";

/**
 * ADR-0072 (#3204 B4): his Campus match skills, as rows of the import's own origin, `campus_form`.
 *
 * THE LOCK IS THE ORIGIN, NOT THE FIELD. The import writes and removes `campus_form` rows only:
 *   - the prune deletes his `campus_form` rows whose skill left the Campus profile (a Campus role
 *     change replaces the old trade's skills), and never another origin's row;
 *   - the upsert takes over a skill's row only while it is `campus_form` or `derived_coarse` (a
 *     re-derivable row: the next rebuild derives it again if his own profile implies it). A row he
 *     owns (`interview`: his own answer or his "do you want this work?" toggle) and an admin's
 *     `ops` correction are left byte-identical, whatever Campus says;
 *   - his own rows block nothing: a worker with skills of his own still receives his Campus ones,
 *     and may then hold two trades (BadaBhai is multi-trade).
 * Rows the 3 Dec import wrote as `ops` stay `ops` (owner ruling Q10: relabelled in Phase 2).
 *
 * Runs on the student's transaction and rebuilds his `job_reach` on it, so his reach never
 * disagrees with his skills. Returns whether any row changed.
 */
async function writeCampusFormSkills(
  tx: Database,
  ctx: WriteContext,
  workerId: string,
  mapped: MappedStudentProfile,
): Promise<boolean> {
  const ids = mapped.skills.map((m) => m.skillId);
  const removed = await tx
    .delete(workerSkills)
    .where(
      and(
        eq(workerSkills.workerId, workerId),
        eq(workerSkills.source, "campus_form"),
        ids.length > 0
          ? dsql`${workerSkills.skillId} <> ALL(${dsql.param(ids)}::text[])`
          : undefined,
      ),
    )
    .returning({ skillId: workerSkills.skillId });
  let upserted = 0;
  for (const m of mapped.skills) {
    const rows = await tx
      .insert(workerSkills)
      .values({
        workerId,
        skillId: m.skillId,
        industryId: m.industryId,
        monthsBucketed: m.monthsBucketed,
        wants: true,
        source: "campus_form",
        updatedAt: ctx.now,
      })
      .onConflictDoUpdate({
        target: [workerSkills.workerId, workerSkills.skillId],
        set: {
          industryId: m.industryId,
          monthsBucketed: m.monthsBucketed,
          wants: true,
          source: "campus_form",
          updatedAt: ctx.now,
        },
        setWhere: dsql`${workerSkills.source} IN ('campus_form', 'derived_coarse')`,
      })
      .returning({ skillId: workerSkills.skillId });
    upserted += rows.length;
  }
  if (removed.length === 0 && upserted === 0) return false;
  await new WorkerSkillsRepository(tx).reconcileReachForWorkerWithin(tx, workerId);
  return true;
}

/** A step failed for a known reason: the student is a `failed` row with this code. */
class ImportStepError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ImportStepError";
  }
}

/**
 * ADR-0072 (#3204 B4): whether `worker_skill` admits the import's own origin (migration 0205).
 * Before it, every `campus_form` write would fail the CHECK, so `--apply` is refused up front.
 */
export async function campusFormSourceAdmitted(db: Database): Promise<boolean> {
  const rows = (await db.execute(dsql`
    SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
    WHERE conname = 'worker_skill_source_chk' AND conrelid = 'public.worker_skill'::regclass
  `)) as unknown as { def?: unknown }[];
  return rows.some((r) => typeof r.def === "string" && r.def.includes("'campus_form'"));
}

async function tablesPresent(db: Database): Promise<boolean> {
  const rows = (await db.execute(
    dsql`SELECT to_regclass('public.student_import_batches') IS NOT NULL AS present`,
  )) as unknown as { present?: unknown }[];
  return rows[0]?.present === true;
}

/** #3227 — is migration 0207's student email table there? */
async function studentEmailsPresent(db: Database): Promise<boolean> {
  const rows = (await db.execute(
    dsql`SELECT to_regclass('public.worker_institute_emails') IS NOT NULL AS present`,
  )) as unknown as { present: boolean }[];
  return rows[0]?.present === true;
}

/**
 * #3227 — keep a moved student's email for online interviews (ADR-0073), on his import
 * transaction: encrypted, hashed, and `worker.institute_email_recorded` when it is new or changed.
 * A line with no valid email writes nothing. The address is never logged.
 */
async function writeStudentEmail(
  tx: Database,
  ctx: WriteContext,
  workerId: string,
  raw: string | null | undefined,
): Promise<void> {
  const email = normalizeEmail(raw);
  if (!email || !ctx.crypto.hmac) return;
  const changed = await new OnlineInterviewsRepository(ctx.db).upsertStudentEmail(tx, {
    workerId,
    emailEnc: ctx.crypto.encrypt(email),
    emailHash: ctx.crypto.hmac(email),
    source: "student_import",
  });
  if (!changed) return;
  await ctx.events.emit({
    event_name: "worker.institute_email_recorded",
    actor: { actor_type: "system", actor_id: null },
    subject: { subject_type: "worker", subject_id: workerId },
    payload: { worker_id: workerId, source: "student_import" },
    correlationId: ctx.correlationId,
    tx,
  });
}

function bump(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

/** Imports (or, in a dry run, plans) every student line of a bundle. */
export async function importCampusStudents(
  db: Database,
  crypto: ImportCrypto,
  bundle: CampusStudentBundle,
  opts: ImportOptions,
): Promise<ImportReport> {
  const now = opts.now ?? new Date();
  const scope = bundle.manifest.scope as { students: string; since?: string };
  if (opts.since && scope.students !== "since") {
    throw new StudentImportRefused("--since given, but the bundle is not a since export");
  }
  if (!opts.since && scope.students === "since") {
    throw new StudentImportRefused("the bundle is a since export: run it with --since");
  }
  const present = await tablesPresent(db);
  const consentPresent = present && (await studentMoveConsentsPresent(db));
  if (opts.apply) {
    if (!present) throw new StudentImportRefused("the 0182 student-move tables are missing");
    if (!consentPresent) {
      throw new StudentImportRefused(
        "the student_move_consents table is missing: no student can have agreed to the move yet",
      );
    }
    if (!opts.batchLabel) throw new StudentImportRefused("--apply needs --batch <label>");
    if (!opts.events) throw new StudentImportRefused("--apply needs the events service");
    if (opts.recordStudentEmails && !(await studentEmailsPresent(db))) {
      throw new StudentImportRefused(
        "migration 0207 is not applied: the student email table for online interviews is missing",
      );
    }
    if (opts.recordStudentEmails && typeof crypto.hmac !== "function") {
      throw new StudentImportRefused("keeping student emails needs the PII hmac");
    }
    if (!(await campusFormSourceAdmitted(db))) {
      throw new StudentImportRefused(
        "migration 0205 is not applied: worker_skill does not admit the campus_form source yet",
      );
    }
  }

  // Read once, before any write: a failed read throws here and the run writes nothing.
  const mapping: CampusMappingContext = {
    postingEnabled: opts.postingEnabled ?? (await readPostingEnabledKinds(db)),
  };

  const lines = bundle.students.slice(0, opts.limit ?? bundle.students.length);
  const sources = new WorkerFieldSourcesRepository(db);

  let batchId: string | null = null;
  if (opts.apply) {
    const [batch] = await db
      .insert(studentImportBatches)
      .values({
        source: "campus",
        label: opts.batchLabel!.slice(0, 120),
        since: opts.since && scope.since ? new Date(scope.since) : null,
        status: "running",
      })
      .returning({ id: studentImportBatches.id });
    batchId = batch!.id;
  }

  // What BadaBhai already holds, read once for the whole run.
  const sourceIds = lines.map((l) => l.student.source_id);
  const subjects = new Map<string, { workerId: string; contentHash: string }>();
  const workersWithSubject = new Set<string>();
  if (present && sourceIds.length > 0) {
    const rows = await db
      .select({
        sourceId: studentImportSubjects.sourceId,
        workerId: studentImportSubjects.workerId,
        contentHash: studentImportSubjects.contentHash,
      })
      .from(studentImportSubjects)
      .where(
        and(
          eq(studentImportSubjects.source, "campus"),
          inArray(studentImportSubjects.sourceId, sourceIds),
        ),
      );
    for (const r of rows)
      subjects.set(r.sourceId, { workerId: r.workerId, contentHash: r.contentHash });
  }
  const phoneHashes = new Map<string, string>();
  for (const l of lines) {
    if (l.student.phone.value)
      phoneHashes.set(l.student.source_id, crypto.hashPhone(`+91${l.student.phone.value}`));
  }
  const byHash = new Map<string, string>();
  const hashes = [...new Set(phoneHashes.values())];
  for (let i = 0; i < hashes.length; i += 500) {
    const chunk = hashes.slice(i, i + 500);
    const rows = await db
      .select({ id: workers.id, phoneHash: workers.phoneHash })
      .from(workers)
      .where(inArray(workers.phoneHash, chunk));
    for (const r of rows) byHash.set(r.phoneHash, r.id);
  }
  if (present && byHash.size > 0) {
    const ids = [...byHash.values()];
    for (let i = 0; i < ids.length; i += 500) {
      const rows = await db
        .select({ workerId: studentImportSubjects.workerId })
        .from(studentImportSubjects)
        .where(inArray(studentImportSubjects.workerId, ids.slice(i, i + 500)));
      for (const r of rows) workersWithSubject.add(r.workerId);
    }
  }
  // The students' own consent (#3125), per path (#3127): no table, no consent, so nobody moves.
  const workerIds = [...byHash.values()];
  const consents: Record<MoveConsentPath, Map<string, unknown>> = consentPresent
    ? {
        rvm_student: await liveMoveConsentsOf(db, workerIds, "rvm_student"),
        campus_candidate: await liveMoveConsentsOf(db, workerIds, "campus_candidate"),
      }
    : { rvm_student: new Map(), campus_candidate: new Map() };
  const candidateMoveEnabled = opts.candidateMoveEnabled === true;
  // #3204 B2 — his consent on Campus: believed only up to the export's own time, and not acted on
  // again once he withdrew on BadaBhai after giving it.
  // Capped at the run's own time: a consent stamped in the future is never believed, so no row the
  // import writes is dated after rows the worker writes later (security review of the re-consent fix).
  const generatedAt = validDate(bundle.manifest.generated_at);
  const exportedAt =
    generatedAt === null ? null : new Date(Math.min(generatedAt.getTime(), now.getTime()));
  const moveWithdrawn = consentPresent
    ? await moveWithdrawnAtOf(db, [...workerIds, ...[...subjects.values()].map((s) => s.workerId)])
    : new Map<string, Date>();

  const outcomes: StudentOutcome[] = [];
  const unmapped = new Map<
    string,
    { field: UnmappedField; value: string; reason: UnmappedReason; students: Set<string> }
  >();
  const labelOnly = new Map<
    string,
    { field: "job_role" | "course"; value: string; students: Set<string> }
  >();
  const ctx: WriteContext | null = batchId
    ? {
        db,
        crypto,
        sources,
        batchId,
        now,
        mapping,
        exportedAt,
        events: opts.events!,
        correlationId: randomUUID(),
        recordStudentEmails: opts.recordStudentEmails === true,
      }
    : null;

  const campusWithdrawals = { marked: 0, closed: 0, revoked: 0 };
  for (const line of lines) {
    const s = line.student;
    const hash = phoneHashes.get(s.source_id);
    const onPhone = hash ? byHash.get(hash) : undefined;
    const type = candidateTypeOf(s);
    const subject = subjects.get(s.source_id) ?? null;
    const knownWorker = subject?.workerId ?? onPhone;
    const decision = decideStudent(
      line,
      {
        subject,
        workerOnPhone: onPhone ? { id: onPhone } : null,
        workerOnPhoneHasSubject: onPhone ? workersWithSubject.has(onPhone) : false,
        consented: onPhone ? consents[consentPathFor(type)].has(onPhone) : false,
        // The table must be there to record it (an --apply without it is refused up front).
        campusConsent:
          consentPresent &&
          campusConsentLive(
            exportedAt ? campusConsentOf(s, exportedAt) : null,
            knownWorker ? moveWithdrawn.get(knownWorker) : undefined,
          ),
      },
      { candidateMoveEnabled, createWithoutRef: opts.createWithoutRef === true },
    );

    // The owner rules on unmapped values for every student who qualifies, including those who
    // have not signed up or agreed yet: they move as soon as they do. Outside candidates held only
    // by the switch count too, so a dry run with it off still shows what they would bring (#3127).
    const waiting =
      decision.kind === "held" &&
      ((WAITING_FOR_STUDENT as readonly string[]).includes(decision.reason) ||
        decision.reason === "candidate_move_off");
    if (decision.kind !== "held" || waiting) {
      const mapped = mapCampusStudentProfile(s, mapping);
      for (const u of mapped.unmapped) {
        const key = `${u.field}|${u.value.toLowerCase()}`;
        const entry = unmapped.get(key) ?? {
          field: u.field,
          value: u.value,
          reason: u.reason,
          students: new Set(),
        };
        entry.students.add(s.source_id);
        unmapped.set(key, entry);
      }
      for (const l of mapped.labelOnly) {
        const key = `${l.field}|${l.value.toLowerCase()}`;
        const entry = labelOnly.get(key) ?? { field: l.field, value: l.value, students: new Set() };
        entry.students.add(s.source_id);
        labelOnly.set(key, entry);
      }
    }

    // #3204 R90 and Campus Q1 (owner rulings 12 Dec 2026) — a withdrawal Campus marked on his
    // consent fully cancels the Campus consent of the worker this Campus id moved into, whatever
    // the line decides, and before it is applied: his Campus move consent is stamped withdrawn and
    // the consent carried over from Campus (`campus_import:`) is revoked, with one
    // `consent.revoked`, as Campus's DELETE call does. A student created without a ref is reached
    // only this way. His account, profile and skills stay; his own BadaBhai consent is untouched.
    // Campus's DELETE call still ends the institute link of a student who has one.
    const campusWithdrawnAt = campusWithdrawalOf(s);
    if (campusWithdrawnAt && subject) {
      campusWithdrawals.marked += 1;
      if (ctx) {
        try {
          const done = await cancelMarkedCampusConsent(ctx, subject.workerId, campusWithdrawnAt);
          campusWithdrawals.closed += done.closed;
          campusWithdrawals.revoked += done.revoked;
        } catch (err) {
          // Fail the LINE, not the run, and apply nothing of it: a line whose withdrawal could not
          // be recorded must not move him. Ids and the error's name only.
          console.warn(
            `[student-import] ${s.source_id} failed (campus_withdrawal_failed, ${
              err instanceof Error ? err.name : "unknown"
            })`,
          );
          const o: StudentOutcome = {
            sourceId: s.source_id,
            candidateType: type,
            action: "failed",
            reason: "campus_withdrawal_failed",
            workerId: null,
            fieldsWritten: [],
          };
          await ledgerRow(ctx.db, ctx.batchId, o);
          outcomes.push(o);
          continue;
        }
      }
    }

    if (!ctx) {
      outcomes.push(plannedOutcome(s.source_id, type, decision));
      continue;
    }
    outcomes.push(await applyOne(ctx, line, decision));
  }

  const totals = {
    created: 0,
    linked: 0,
    updated: 0,
    unchanged: 0,
    held: 0,
    failed: 0,
    lineErrors: bundle.lineErrors.length,
  };
  const heldByReason: Record<string, number> = {};
  const failedByReason: Record<string, number> = {};
  const externals = {
    lines: 0,
    totals: { created: 0, linked: 0, updated: 0, unchanged: 0, held: 0, failed: 0 },
    heldByReason: {} as Record<string, number>,
  };
  for (const o of outcomes) {
    totals[o.action] += 1;
    if (o.action === "held" && o.reason) bump(heldByReason, o.reason);
    if (o.action === "failed" && o.reason) bump(failedByReason, o.reason);
    if (o.candidateType === "external") {
      externals.lines += 1;
      externals.totals[o.action] += 1;
      if (o.action === "held" && o.reason) bump(externals.heldByReason, o.reason);
    }
  }
  const problemsByKind: Record<string, number> = {};
  for (const p of bundle.problems) bump(problemsByKind, p.kind);

  if (batchId) {
    await db
      .update(studentImportBatches)
      .set({
        status:
          totals.failed > 0 && totals.created + totals.linked + totals.updated === 0
            ? "failed"
            : "applied",
        counts: {
          ...totals,
          held_by_reason: heldByReason,
          failed_by_reason: failedByReason,
          campus_withdrawals: campusWithdrawals,
          refs_linked: outcomes.filter((o) => o.refLinked === true).length,
          refs_mismatched: outcomes.filter((o) => o.refMismatch === true).length,
          // Which runs could create a student without a ref, for the record (security review).
          create_without_ref: opts.createWithoutRef === true,
          consents_restored: outcomes.filter((o) => o.consentRestored === true).length,
          externals: {
            lines: externals.lines,
            ...externals.totals,
            held_by_reason: externals.heldByReason,
          },
        },
        finishedAt: new Date(),
      })
      .where(eq(studentImportBatches.id, batchId));
  }

  return {
    mode: opts.apply ? "apply" : "dry_run",
    batchId,
    consentRecords: consentPresent ? "present" : "missing",
    manifest: {
      generatedAt: bundle.manifest.generated_at,
      scope: bundle.manifest.scope,
      nextSince: bundle.manifest.next_since ?? null,
      counts: bundle.manifest.counts,
    },
    totals,
    heldByReason,
    externals,
    failedByReason,
    campusWithdrawals,
    refsLinked: outcomes.filter((o) => o.refLinked === true).length,
    refsMismatched: outcomes.filter((o) => o.refMismatch === true).length,
    createWithoutRef: opts.createWithoutRef === true,
    consentsRestored: outcomes.filter((o) => o.consentRestored === true).length,
    problemsByKind,
    unmapped: [...unmapped.values()]
      .map((u) => ({ field: u.field, value: u.value, reason: u.reason, students: u.students.size }))
      .sort(
        (a, b) =>
          b.students - a.students ||
          a.field.localeCompare(b.field) ||
          a.value.localeCompare(b.value),
      ),
    labelOnly: [...labelOnly.values()]
      .map((l) => ({ field: l.field, value: l.value, students: l.students.size }))
      .sort(
        (a, b) =>
          b.students - a.students ||
          a.field.localeCompare(b.field) ||
          a.value.localeCompare(b.value),
      ),
    lineErrors: bundle.lineErrors.map((e) => ({
      line: e.lineNo,
      sourceId: e.sourceId,
      issues: e.issues,
    })),
    students: outcomes,
  };
}

function plannedOutcome(
  sourceId: string,
  candidateType: CampusCandidateStudentType,
  d: StudentDecision,
): StudentOutcome {
  const base = { sourceId, candidateType, fieldsWritten: [] as string[] };
  switch (d.kind) {
    case "held":
      return { ...base, action: "held", reason: d.reason, workerId: d.workerId };
    case "create":
      return { ...base, action: "created", reason: null, workerId: null };
    case "link":
      return { ...base, action: "linked", reason: null, workerId: d.workerId };
    case "update":
      return { ...base, action: "updated", reason: null, workerId: d.workerId };
    case "unchanged":
      return { ...base, action: "unchanged", reason: null, workerId: d.workerId };
  }
}

/**
 * One ledger row. A link is recorded as action `updated`, reason `linked` (the 0182 action list is
 * closed). A worker this run created (#3204 B2) is action `created` with `worker_created` true:
 * the row `--rollback` reads to remove him while he has never signed in.
 */
async function ledgerRow(executor: Database, batchId: string, o: StudentOutcome): Promise<void> {
  const linked = o.action === "linked";
  await executor.insert(studentImportRows).values({
    batchId,
    sourceId: o.sourceId,
    workerId: o.workerId,
    action: linked ? "updated" : o.action,
    reason: linked ? "linked" : o.reason,
    workerCreated: o.action === "created",
    fieldsWritten: [...o.fieldsWritten],
  });
}

/**
 * His consent to this path's text (#3127), read again on his own transaction and held FOR SHARE:
 * a withdrawal since the run read it stops the write, and one arriving now waits for this
 * transaction to end. For an RVM student, a live Campus consent (#3204 B2,
 * `campus_form_consent_*`) counts as well: it is the consent the 11 Dec route moves him on.
 */
export async function consentStillLive(
  tx: Database,
  workerId: string,
  path: MoveConsentPath,
): Promise<boolean> {
  const versions = [...MOVE_CONSENT_VERSIONS_BY_PATH[path]];
  const campus = path === "rvm_student" ? CAMPUS_MOVE_CONSENT_PREFIX : null;
  const rows = (await tx.execute(dsql`
    SELECT 1 AS live FROM student_move_consents
    WHERE worker_id = ${workerId}::uuid AND withdrawn_at IS NULL
      AND (text_version = ANY(${dsql.param(versions)}::text[])
           OR (${campus}::text IS NOT NULL AND starts_with(text_version, ${campus}::text)))
    LIMIT 1
    FOR SHARE
  `)) as unknown as { live?: unknown }[];
  return rows.length > 0;
}

/**
 * #3204 B2 — a NEW student who consented on Campus becomes a worker (ADR-0067 amendment of 11 Dec
 * 2026; the 17 Nov design returns, with the owner's build rulings Q2–Q5 and Q11):
 *   - a `pending` worker on his phone: no `worker.created`, no welcome, no grant; his first OTP
 *     sign-in activates the row and shows BadaBhai's own consent screen once;
 *   - origin `institute`/`rvm`, and his institute link by `student_ref` (course and branch are the
 *     link's display facts only: no trade comes from the course);
 *   - his Campus profile through the same field writer as a link (all fields are his to fill),
 *     with his match skills as `campus_form` rows (ADR-0072) and his reach rebuilt;
 *   - his Campus consent: the `campus_import:<text version>` row in `worker_consents` with the
 *     five imported purposes (Q5), and the `campus_form_consent_*` move consent (Q4);
 *   - visibility OFF (Q2): hidden from BadaBhai companies until an admin turns him on.
 * Returns his id and the fields written. Fails the line, writing nothing, when the phone or the
 * `student_ref` turns out to be someone else's since the run read them.
 */
async function createStudent(
  tx: Database,
  ctx: WriteContext,
  line: ParsedStudentLine,
  studentRef: string | null,
  consent: CampusConsent,
): Promise<{ workerId: string; fields: string[] }> {
  const s = line.student;
  if (studentRef !== null) await assertRefFree(tx, studentRef);

  const phoneE164 = `+91${s.phone.value!}`;
  const name = clean(s.name, 120);
  // The one race-safe worker insert. A row someone else created on this phone since the run read
  // it is not his to take: the line fails. No city yet: the field writer fills it and marks it.
  const { worker, created } = await new WorkersRepository(ctx.db).createOrGetByPhoneHash(
    {
      phoneE164: ctx.crypto.encrypt(phoneE164),
      phoneHash: ctx.crypto.hashPhone(phoneE164),
      fullName: name ? ctx.crypto.encrypt(name) : null,
      status: "pending",
    },
    tx,
  );
  if (!created) throw new ImportStepError("phone_race");
  const workerId = worker.id;

  await tx
    .insert(workerOrigins)
    .values({ workerId, kind: "institute", ref: "rvm" })
    .onConflictDoNothing();
  // No ref yet (Campus Q1, option b): no institute link until an export carries it.
  if (studentRef !== null) await insertInstituteLink(tx, ctx, workerId, studentRef, s, true);

  const mapped = mapCampusStudentProfile(s, ctx.mapping);
  const plan = await planFields(tx, ctx, workerId);
  const fields = await writeProfile(tx, ctx, workerId, line, mapped, plan);

  const imported = await recordImportedConsent(tx, workerId, {
    campusConsentVersion: consent.textVersion,
    campusConsentedAt: consent.givenAt,
  });
  await emitImportedConsentAccepted(tx, ctx, workerId, imported);
  await recordCampusMoveConsent(tx, workerId, consent);
  await tx
    .insert(studentVisibility)
    .values({ workerId, visible: false, batchId: ctx.batchId })
    .onConflictDoNothing();
  return { workerId, fields };
}

/**
 * The record of a consent row the import wrote (`consent.accepted`, system actor), as every consent
 * row has one. The admin candidate index re-reads the worker on it, so his employer-sharing state is
 * current there too.
 */
async function emitImportedConsentAccepted(
  tx: Database,
  ctx: WriteContext,
  workerId: string,
  row: WorkerConsent,
): Promise<void> {
  await ctx.events.emit({
    event_name: "consent.accepted",
    actor: { actor_type: "system", actor_id: null },
    subject: { subject_type: "consent", subject_id: row.id },
    payload: {
      worker_id: workerId,
      consent_id: row.id,
      consent_version: row.consentVersion,
      purposes: [...(row.purposes as string[])],
      accepted_at: row.acceptedAt.toISOString(),
    },
    idempotencyKey: `consent.accepted:${row.id}`,
    correlationId: ctx.correlationId,
    tx,
  });
}

/**
 * #3204 — HE CONSENTED ON CAMPUS AGAIN. A student the import created has his Campus consent as his
 * consent row (`campus_import:`); a Campus withdrawal revokes it. When a later export carries a
 * consent he gave AFTER that withdrawal (and the move acts on it), the row is written again, so he
 * has a live consent again (company search under his visibility; the Group 1 list once he also has
 * an active link).
 *
 * Only for a worker who has NEVER SIGNED IN (still `pending`, no PIN, no trusted device), and only when his LATEST consent row
 * (held FOR UPDATE; on a tie a row of his own, then a live row, sorts first, so a tie blocks) is a
 * REVOKED imported row, revoked before he gave the new consent. A worker who came to BadaBhai
 * himself has no imported row (Q4). Returns whether a row was written.
 */
async function restoreImportedConsent(
  tx: Database,
  ctx: WriteContext,
  workerId: string,
  consent: CampusConsent,
): Promise<boolean> {
  // NEVER SIGNED IN (security review of this fix, B1). A revoked `campus_import:` row does not say
  // who revoked it: BadaBhai's own withdrawal and its under-18 answer revoke the same row in place.
  // Both need a signed-in session, and the first sign-in activates a pending worker, so only a
  // worker still `pending` (held FOR SHARE: a sign-in now waits for this write) can have been
  // revoked by Campus alone. One who signed in agrees on BadaBhai's own consent screen instead.
  //
  // Not every session activates him: a PIN reset mints one for a pending worker (security
  // re-review). It writes his PIN first, so "never used" is the predicate Campus's DELETE already
  // trusts before deleting an account (`deleteLinkCreatedPendingWorker`): pending, no PIN, no
  // trusted device. Any session (OTP sign-in activates; PIN reset writes a PIN) breaks one of them.
  const standing = (await tx.execute(dsql`
    SELECT w.status,
           EXISTS (SELECT 1 FROM worker_credentials c WHERE c.worker_id = w.id) AS has_pin,
           EXISTS (SELECT 1 FROM worker_devices d WHERE d.worker_id = w.id) AS has_device
    FROM workers w WHERE w.id = ${workerId}::uuid FOR SHARE OF w
  `)) as unknown as { status?: unknown; has_pin?: unknown; has_device?: unknown }[];
  const w = standing[0];
  if (w?.status !== "pending" || w.has_pin !== false || w.has_device !== false) return false;
  const rows = (await tx.execute(dsql`
    SELECT consent_version, revoked_at FROM worker_consents
    WHERE worker_id = ${workerId}::uuid
    ORDER BY accepted_at DESC,
             starts_with(consent_version, ${IMPORTED_CONSENT_PREFIX}) ASC,
             (revoked_at IS NULL) DESC
    LIMIT 1
    FOR UPDATE
  `)) as unknown as { consent_version?: unknown; revoked_at?: unknown }[];
  const latest = rows[0];
  if (!latest || latest.revoked_at == null) return false;
  if (
    !isImportedConsent(typeof latest.consent_version === "string" ? latest.consent_version : null)
  ) {
    return false;
  }
  const revokedAt = new Date(latest.revoked_at as string | Date);
  if (Number.isNaN(revokedAt.getTime()) || consent.givenAt.getTime() <= revokedAt.getTime()) {
    return false;
  }
  const row = await recordImportedConsent(tx, workerId, {
    campusConsentVersion: consent.textVersion,
    campusConsentedAt: consent.givenAt,
  });
  await emitImportedConsentAccepted(tx, ctx, workerId, row);
  return true;
}

/** Takes Campus's per-reference lock for his link's ref, when he has a link (any status). */
async function lockLinkedRef(tx: Database, ctx: WriteContext, workerId: string): Promise<void> {
  const rows = (await tx.execute(dsql`
    SELECT student_ref FROM worker_institute_links WHERE worker_id = ${workerId}::uuid
  `)) as unknown as { student_ref?: unknown }[];
  const ref = rows[0]?.student_ref;
  if (typeof ref === "string") {
    await new InstituteLinkRepository(ctx.db).lockStudentRef(tx, "rvm", ref);
  }
}

/** A ref already linked to a worker (any status) is not his: the line fails, writing nothing. */
async function assertRefFree(tx: Database, studentRef: string): Promise<void> {
  const [refTaken] = await tx
    .select({ workerId: workerInstituteLinks.workerId })
    .from(workerInstituteLinks)
    .where(
      and(
        eq(workerInstituteLinks.instituteCode, "rvm"),
        eq(workerInstituteLinks.studentRef, studentRef),
      ),
    )
    .limit(1);
  if (refTaken) throw new ImportStepError("student_ref_linked_elsewhere");
}

/** His RVM institute link by `student_ref`; course and branch are the link's display facts. */
async function insertInstituteLink(
  tx: Database,
  ctx: WriteContext,
  workerId: string,
  studentRef: string,
  s: CampusStudentLine,
  workerCreated: boolean,
): Promise<void> {
  const studentStatus =
    s.rvm?.status === "current"
      ? "current_student"
      : s.rvm?.status === "alumnus"
        ? "alumnus"
        : null;
  await tx.insert(workerInstituteLinks).values({
    workerId,
    instituteCode: "rvm",
    studentRef,
    status: "active",
    studentStatus,
    course: clean(s.rvm?.course, 200),
    branch: clean(s.rvm?.branch?.name, 200),
    linkedAt: ctx.now,
    syncedAt: ctx.now,
  });
  // The same record every link writes (#2752): ids only, keyed on ids BadaBhai owns.
  const payload: PayloadInputOf<"worker.institute_linked"> = {
    worker_id: workerId,
    institute_code: "rvm",
    worker_created: workerCreated,
  };
  await ctx.events.emit({
    event_name: "worker.institute_linked",
    actor: { actor_type: "system", actor_id: null },
    subject: { subject_type: "worker", subject_id: workerId },
    payload,
    idempotencyKey: `worker.institute_linked:${workerId}:${ctx.now.toISOString()}`,
    correlationId: ctx.correlationId,
    tx,
  });
}

/**
 * #3204 (owner ruling 12 Dec 2026, Campus Q1 option b) — LINK THE REF LATER. A student the import
 * created without a `student_ref` (origin `institute`/`rvm` and no institute link row at all) gets
 * his link when an export carries a valid ref. Never onto a worker who already has a link row (an
 * active one stands; a withdrawn one means he left, and is never re-opened here), and never onto
 * a worker who came to BadaBhai himself (no institute origin): a link would hide him from company
 * search. A ref already someone else's fails the line. Returns whether a link was written.
 */
async function linkRefLater(
  tx: Database,
  ctx: WriteContext,
  workerId: string,
  s: CampusStudentLine,
): Promise<"linked" | "mismatch" | "none"> {
  const raw = s.student_ref;
  if (raw === null || raw === undefined || raw.trim() === "") return "none";
  const rows = (await tx.execute(dsql`
    SELECT EXISTS (SELECT 1 FROM worker_origins
                   WHERE worker_id = ${workerId}::uuid AND kind = 'institute' AND ref = 'rvm') AS created,
           (SELECT student_ref FROM worker_institute_links WHERE worker_id = ${workerId}::uuid) AS linked_ref
  `)) as unknown as { created?: unknown; linked_ref?: unknown }[];
  const ref = StudentRefSchema.safeParse(raw);
  const linkedRef = typeof rows[0]?.linked_ref === "string" ? rows[0].linked_ref : null;
  if (linkedRef !== null) {
    // Linked already: never moved here. A different or malformed ref is counted, nothing else.
    return !ref.success || ref.data !== linkedRef ? "mismatch" : "none";
  }
  // Only a student the import created; a worker who came himself is never linked (or failed).
  if (rows[0]?.created !== true) return "none";
  if (!ref.success) throw new ImportStepError("student_ref_invalid");
  await assertRefFree(tx, ref.data);
  await insertInstituteLink(tx, ctx, workerId, ref.data, s, false);
  return "linked";
}

/**
 * The marked withdrawal's writes, in one transaction: his Campus move consent stamped withdrawn,
 * the imported consent revoked, and one `consent.revoked` (system actor) when a row was live, keyed
 * like `InstituteLinkService.cancelCampusConsent`'s so the two paths record it once.
 */
async function cancelMarkedCampusConsent(
  ctx: WriteContext,
  workerId: string,
  withdrawnAt: Date,
): Promise<{ closed: number; revoked: number }> {
  return ctx.db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as Database;
    const closed = await withdrawCampusMoveConsents(tx, workerId, withdrawnAt);
    const revoked = await revokeImportedCampusConsents(tx, workerId, withdrawnAt);
    if (revoked.length > 0) {
      await ctx.events.emit({
        event_name: "consent.revoked",
        actor: { actor_type: "system", actor_id: null },
        subject: { subject_type: "consent", subject_id: workerId },
        payload: { worker_id: workerId, sessions_revoked: 0 },
        idempotencyKey: `consent.revoked:campus_import:${revoked[0]}`,
        correlationId: ctx.correlationId,
        tx,
      });
    }
    return { closed, revoked: revoked.length };
  });
}

/**
 * A linked or updated worker must be one who can take a write: not suspended, not scheduled for
 * deletion. His row is held FOR SHARE, so a suspension or a deletion request waits for this
 * transaction. Otherwise the line fails with a code and nothing is written.
 */
async function assertWorkerStanding(tx: Database, workerId: string): Promise<void> {
  const rows = (await tx.execute(dsql`
    SELECT status, deletion_scheduled_at FROM workers WHERE id = ${workerId}::uuid FOR SHARE
  `)) as unknown as { status?: unknown; deletion_scheduled_at?: unknown }[];
  const w = rows[0];
  if (!w) throw new ImportStepError("worker_missing");
  if (w.status === "suspended" || w.deletion_scheduled_at != null) {
    throw new ImportStepError("worker_unavailable");
  }
}

async function applyOne(
  ctx: WriteContext,
  line: ParsedStudentLine,
  decision: StudentDecision,
): Promise<StudentOutcome> {
  const sourceId = line.student.source_id;
  const candidateType = candidateTypeOf(line.student);
  if (decision.kind === "held" || decision.kind === "unchanged") {
    const o = plannedOutcome(sourceId, candidateType, decision);
    await ledgerRow(ctx.db, ctx.batchId, o);
    return o;
  }
  // #3204 B2: his consent on Campus, read again from the line (an RVM line's only).
  const campusConsent =
    candidateType === "rvm" && ctx.exportedAt
      ? campusConsentOf(line.student, ctx.exportedAt)
      : null;
  try {
    return await ctx.db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as Database;
      let workerId: string;
      let fields: string[];
      let refResult: "linked" | "mismatch" | "none" = "none";
      let consentRestored = false;
      if (decision.kind === "create") {
        if (!campusConsent) throw new ImportStepError("consent_withdrawn");
        ({ workerId, fields } = await createStudent(
          tx,
          ctx,
          line,
          decision.studentRef,
          campusConsent,
        ));
      } else {
        workerId = decision.workerId;
        // Never onto a worker who is suspended or leaving (security review of #3204 B2, 4).
        // The same per-reference lock as Campus's DELETE (`unlinkStudent`), taken FIRST as it does
        // (then the worker row), so the two never deadlock: a withdrawal arriving now waits for this
        // write, or this write sees it (re-consent fix, security review N2).
        await lockLinkedRef(tx, ctx, workerId);
        await assertWorkerStanding(tx, workerId);
        // A move on his Campus consent records it first (Q4), and only while it is still live
        // against every withdrawal of his, re-read here under lock (security review, 1 and 2).
        if (
          campusConsent &&
          campusConsentLive(campusConsent, await moveWithdrawnAtWithin(tx, workerId))
        ) {
          await recordCampusMoveConsent(tx, workerId, campusConsent);
          consentRestored = await restoreImportedConsent(tx, ctx, workerId, campusConsent);
        }
        if (!(await consentStillLive(tx, workerId, consentPathFor(candidateType)))) {
          throw new ImportStepError("consent_withdrawn");
        }
        // A student created without a ref gets his link once an export carries it (Campus Q1).
        if (decision.kind === "update") {
          refResult = await linkRefLater(tx, ctx, workerId, line.student);
        }
        const mapped = mapCampusStudentProfile(line.student, ctx.mapping);
        const plan = await planFields(tx, ctx, workerId);
        fields = await writeProfile(tx, ctx, workerId, line, mapped, plan);
      }
      await tx
        .insert(studentImportSubjects)
        .values({
          source: "campus",
          sourceId,
          workerId,
          firstBatchId: ctx.batchId,
          lastBatchId: ctx.batchId,
          contentHash: line.contentHash,
        })
        .onConflictDoUpdate({
          target: [studentImportSubjects.source, studentImportSubjects.sourceId],
          set: {
            lastBatchId: ctx.batchId,
            contentHash: line.contentHash,
            lastImportedAt: new Date(),
          },
        });
      // #3227 — his email for online interview invites, on the same transaction.
      if (ctx.recordStudentEmails) await writeStudentEmail(tx, ctx, workerId, line.student.email);
      const o: StudentOutcome = {
        sourceId,
        candidateType,
        action:
          decision.kind === "create" ? "created" : decision.kind === "link" ? "linked" : "updated",
        reason: null,
        workerId,
        fieldsWritten: fields,
        ...(refResult === "linked" ? { refLinked: true } : {}),
        ...(refResult === "mismatch" ? { refMismatch: true } : {}),
        ...(consentRestored ? { consentRestored: true } : {}),
      };
      await ledgerRow(tx, ctx.batchId, o);
      return o;
    });
  } catch (err) {
    const code = err instanceof ImportStepError ? err.code : "write_failed";
    // Ids and the code only: the error text may carry a value from the line.
    console.warn(
      `[student-import] ${sourceId} failed (${code}${
        err instanceof ImportStepError ? "" : `, ${err instanceof Error ? err.name : "unknown"}`
      })`,
    );
    const o: StudentOutcome = {
      sourceId,
      candidateType,
      action: "failed",
      reason: code,
      workerId: null,
      fieldsWritten: [],
    };
    await ledgerRow(ctx.db, ctx.batchId, o);
    return o;
  }
}

export interface RollbackReport {
  readonly batchId: string;
  readonly alreadyRolledBack: boolean;
  /** Created workers removed (never signed in). */
  readonly removed: number;
  /** Created workers kept because they signed in since (ids). */
  readonly keptSignedIn: readonly string[];
  /** Updated students: their changes are not reverted (ids). */
  readonly notReverted: readonly string[];
}

/**
 * Undoes one run as far as is safe: every worker THAT RUN CREATED who has still never signed in
 * (`pending`) is deleted (his profile, consent, markers, subject and visibility go with him).
 * A worker who signed in since is a person using BadaBhai and is kept; an updated or linked
 * student's changes are reported, not reverted. Between #3125 and #3204 B2 the import created no
 * worker; since B2 it creates one for a student who consented on Campus. Idempotent.
 */
export async function rollbackStudentImport(
  db: Database,
  batchId: string,
  events: Pick<EventsService, "emit">,
): Promise<RollbackReport> {
  if (!(await tablesPresent(db))) {
    throw new StudentImportRefused("the 0182 student-move tables are missing");
  }
  const [batch] = await db
    .select({ id: studentImportBatches.id, status: studentImportBatches.status })
    .from(studentImportBatches)
    .where(eq(studentImportBatches.id, batchId));
  if (!batch) throw new StudentImportRefused(`no import batch ${batchId}`);
  if (batch.status === "rolled_back") {
    return { batchId, alreadyRolledBack: true, removed: 0, keptSignedIn: [], notReverted: [] };
  }
  const rows = await db
    .select({
      id: studentImportRows.id,
      workerId: studentImportRows.workerId,
      action: studentImportRows.action,
      workerCreated: studentImportRows.workerCreated,
    })
    .from(studentImportRows)
    .where(eq(studentImportRows.batchId, batchId));

  const deleter = new StudentImportRepository();
  let removed = 0;
  const keptSignedIn: string[] = [];
  const notReverted: string[] = [];
  for (const row of rows) {
    if (row.action === "updated" && row.workerId) notReverted.push(row.workerId);
    if (!(row.action === "created" && row.workerCreated && row.workerId)) continue;
    const workerId = row.workerId;
    const gone = await db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as Database;
      const [w] = await tx
        .select({ status: workers.status })
        .from(workers)
        .where(eq(workers.id, workerId))
        .for("update");
      if (!w) return true;
      if (!(await deleter.deleteImportCreatedPendingWorker(tx, workerId, batchId))) return false;
      // #2753 item 13 — every path that erases a workers row writes ONE `worker.account_deleted`,
      // on the delete's own transaction. Counts are the deleter's own predicate: no PIN, no
      // device, and a never-used row has no session or file.
      await events.emit({
        event_name: "worker.account_deleted",
        actor: { actor_type: "system", actor_id: null },
        subject: { subject_type: "worker", subject_id: workerId },
        payload: {
          worker_id: workerId,
          sessions_revoked: 0,
          devices_revoked: 0,
          storage_objects_deleted: 0,
          storage_objects_failed: 0,
          had_pin: false,
        },
        idempotencyKey: `worker.account_deleted:${workerId}`,
        correlationId: randomUUID(),
        tx,
      });
      return true;
    });
    if (gone) {
      removed += 1;
      await db
        .update(studentImportRows)
        .set({ action: "rolled_back" })
        .where(eq(studentImportRows.id, row.id));
    } else {
      keptSignedIn.push(workerId);
    }
  }
  await db
    .update(studentImportBatches)
    .set({ status: "rolled_back", rolledBackAt: new Date() })
    .where(eq(studentImportBatches.id, batchId));
  return { batchId, alreadyRolledBack: false, removed, keptSignedIn, notReverted };
}
