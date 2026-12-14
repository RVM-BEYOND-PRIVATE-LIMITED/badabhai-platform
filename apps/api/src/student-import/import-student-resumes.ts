import { randomUUID } from "node:crypto";
import { eq, inArray, sql as dsql } from "drizzle-orm";
import {
  studentImportBatches,
  studentResumeImports,
  workerResumeImports,
  type Database,
} from "@badabhai/db";
import {
  RESUME_UPLOAD_MIME_TYPES,
  WORKER_RESUME_UPLOAD_PREFIX,
  type ResumeUploadMimeName,
} from "@badabhai/types";
import type { EventsService } from "../events/events.service";
import { extensionForResumeMime } from "../profiling/resume-import/resume-import.dto";
import type { CampusStudentBundle } from "./campus-student-bundle";
import {
  candidateTypeOf,
  consentPathFor,
  consentStillLive,
  type StudentOutcome,
} from "./import-campus-students";

/**
 * #3125 item 4 — the student's own Campus résumé becomes HIS résumé import (owner ruling,
 * 7 Dec 2026). No second pipeline: the file goes where a worker's own upload goes (the private
 * résumé bucket, `resume-uploads/<worker>/<uuid>.<ext>`), as a `worker_resume_import` row at
 * `uploaded`, and ADR-0041's parse, identity summary, option map and suggestions run on it exactly
 * as they do on his own upload. The CLI cannot reach production's queue, so the API's sweep
 * (`StudentResumeParseSweep`) queues the parse.
 *
 * WHO. Only a student this run linked, updated or found unchanged, which means he signed in on his
 * own phone and agreed to the move (`student_move_v1` / `campus_candidate_v1`, whose text promises
 * exactly this). His consent is read again on the write's own transaction. A held student's file
 * is never touched: it stays in the bundle.
 *
 * ONCE PER STUDENT. If he already has a résumé import of his own, his own is kept
 * (`resume_own_kept`): after the move his BadaBhai profile wins. A Campus résumé already imported
 * is not replaced (`resume_already_imported`).
 *
 * AFTER HIS PROFILE STEP. This runs once the main loop has committed every student, so a storage
 * or résumé problem never fails his move; a failed upload is retried on the next run, because an
 * unchanged line still reaches this step.
 *
 * NEVER LOGGED: the file, its name, its text. Ids, a closed mime and a size only.
 */

/** What happened to one student's résumé. */
export const RESUME_STEP_OUTCOMES = [
  "resume_imported",
  "resume_own_kept",
  "resume_already_imported",
  "resume_skipped",
  "resume_missing",
  "resume_failed",
  "resume_switch_off",
] as const;
export type ResumeStepOutcome = (typeof RESUME_STEP_OUTCOMES)[number];

export interface ResumeStepDeps {
  /** STUDENT_RESUME_IMPORT_ENABLED, read by the caller. Off: every résumé counts `resume_switch_off`. */
  readonly enabled: boolean;
  /** RESUME_UPLOADS_BUCKET. Required with the switch on and `--apply` (the CLI refuses otherwise). */
  readonly bucket: string | null;
  /** RESUME_UPLOAD_MAX_BYTES: BadaBhai's own limit, never Campus's. */
  readonly maxBytes: number;
  readonly upload: (
    key: string,
    bytes: Buffer,
    contentType: string,
    bucket: string,
  ) => Promise<void>;
  readonly events: Pick<EventsService, "emit">;
}

export interface ResumeStepOptions {
  readonly apply: boolean;
  readonly batchId: string | null;
}

export interface ResumeStepReport {
  readonly counts: Record<ResumeStepOutcome, number>;
  /** Ids only. */
  readonly students: readonly { readonly sourceId: string; readonly outcome: ResumeStepOutcome }[];
}

/** A student who reached the résumé step: moved now or before, consent live. */
const REACHES_RESUME_STEP: ReadonlySet<StudentOutcome["action"]> = new Set([
  // #3204 B2: a worker created on his Campus consent, which names AI résumé writing.
  "created",
  "linked",
  "updated",
  "unchanged",
]);

function isAllowedMime(type: string): type is ResumeUploadMimeName {
  return (RESUME_UPLOAD_MIME_TYPES as readonly string[]).includes(type);
}

/** Whether `student_resume_imports` exists (migration 0204). Missing: nothing is written. */
export async function studentResumeImportsPresent(db: Database): Promise<boolean> {
  const rows = (await db.execute(
    dsql`SELECT to_regclass('public.student_resume_imports') IS NOT NULL AS present`,
  )) as unknown as { present?: boolean }[];
  return rows[0]?.present === true;
}

/** The workers among `ids` with any résumé import, and those whose Campus résumé is already in. */
async function existingImports(
  db: Database,
  ids: readonly string[],
): Promise<{ own: Set<string>; campus: Set<string> }> {
  const own = new Set<string>();
  const campus = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const anyImport = await db
      .select({ workerId: workerResumeImports.workerId })
      .from(workerResumeImports)
      .where(inArray(workerResumeImports.workerId, chunk));
    for (const r of anyImport) own.add(r.workerId);
    const fromCampus = await db
      .select({ workerId: studentResumeImports.workerId })
      .from(studentResumeImports)
      .where(inArray(studentResumeImports.workerId, chunk));
    for (const r of fromCampus) campus.add(r.workerId);
  }
  // A Campus import is also a résumé import: it is "already imported", never "his own".
  for (const w of campus) own.delete(w);
  return { own, campus };
}

class ResumeStepError extends Error {
  constructor(readonly outcome: ResumeStepOutcome) {
    super(outcome);
    this.name = "ResumeStepError";
  }
}

export async function importStudentResumes(
  db: Database,
  bundle: CampusStudentBundle,
  outcomes: readonly StudentOutcome[],
  deps: ResumeStepDeps,
  opts: ResumeStepOptions,
): Promise<ResumeStepReport> {
  const counts = Object.fromEntries(RESUME_STEP_OUTCOMES.map((o) => [o, 0])) as Record<
    ResumeStepOutcome,
    number
  >;
  const students: { sourceId: string; outcome: ResumeStepOutcome }[] = [];
  const record = (sourceId: string, outcome: ResumeStepOutcome) => {
    counts[outcome] += 1;
    students.push({ sourceId, outcome });
  };

  const lineById = new Map(bundle.students.map((l) => [l.student.source_id, l]));
  const reached = outcomes.filter((o) => REACHES_RESUME_STEP.has(o.action) && o.workerId !== null);
  if (reached.length === 0) return { counts, students };

  const tablePresent = deps.enabled ? await studentResumeImportsPresent(db) : false;
  const existing =
    deps.enabled && tablePresent
      ? await existingImports(
          db,
          reached.map((o) => o.workerId!),
        )
      : { own: new Set<string>(), campus: new Set<string>() };

  for (const o of reached) {
    const workerId = o.workerId!;
    const line = lineById.get(o.sourceId);
    const file = line?.student.profile?.resume_file ?? null;
    if (!line || !file || !bundle.resumes.has(o.sourceId)) {
      record(o.sourceId, "resume_missing");
      continue;
    }
    if (!deps.enabled) {
      record(o.sourceId, "resume_switch_off");
      continue;
    }
    if (!tablePresent) {
      record(o.sourceId, "resume_failed");
      continue;
    }
    if (existing.campus.has(workerId)) {
      record(o.sourceId, "resume_already_imported");
      continue;
    }
    if (existing.own.has(workerId)) {
      record(o.sourceId, "resume_own_kept");
      continue;
    }
    if (!isAllowedMime(file.content_type) || file.size_bytes > deps.maxBytes) {
      record(o.sourceId, "resume_skipped");
      continue;
    }
    if (!opts.apply) {
      record(o.sourceId, "resume_imported"); // planned
      continue;
    }

    try {
      record(
        o.sourceId,
        await importOne(db, bundle, deps, opts.batchId!, {
          sourceId: o.sourceId,
          workerId,
          mime: file.content_type,
          sha256: file.sha256,
          candidatePath: consentPathFor(candidateTypeOf(line.student)),
        }),
      );
    } catch (err) {
      // Ids and a code only: never the bytes, the key or a storage message.
      console.warn(
        `[student-import] résumé for ${o.sourceId} failed (${
          err instanceof ResumeStepError ? err.outcome : err instanceof Error ? err.name : "unknown"
        })`,
      );
      record(o.sourceId, err instanceof ResumeStepError ? err.outcome : "resume_failed");
    }
  }
  return { counts, students };
}

/** Adds the résumé counts to the batch's own counts (`counts.resumes`), so the ledger has them. */
export async function recordResumeCounts(
  db: Database,
  batchId: string,
  counts: Record<ResumeStepOutcome, number>,
): Promise<void> {
  await db
    .update(studentImportBatches)
    .set({
      counts: dsql`coalesce(${studentImportBatches.counts}, '{}'::jsonb) || jsonb_build_object('resumes', ${JSON.stringify(counts)}::jsonb)`,
    })
    .where(eq(studentImportBatches.id, batchId));
}

async function importOne(
  db: Database,
  bundle: CampusStudentBundle,
  deps: ResumeStepDeps,
  batchId: string,
  s: {
    sourceId: string;
    workerId: string;
    mime: ResumeUploadMimeName;
    sha256: string;
    candidatePath: ReturnType<typeof consentPathFor>;
  },
): Promise<ResumeStepOutcome> {
  // Verified again against the manifest as it is read (the folder could have changed).
  const bytes = await bundle.resumes.read(s.sourceId);
  if (bytes.length === 0 || bytes.length > deps.maxBytes) return "resume_skipped";

  // The same server-made key shape as his own upload: his prefix, an opaque UUID, the extension.
  const key = `${WORKER_RESUME_UPLOAD_PREFIX}/${s.workerId}/${randomUUID()}.${extensionForResumeMime(s.mime)}`;
  await deps.upload(key, bytes, s.mime, deps.bucket!);

  return db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as Database;
    if (!(await consentStillLive(tx, s.workerId, s.candidatePath))) {
      // The object is under his own prefix, which account deletion sweeps; it is never parsed.
      throw new ResumeStepError("resume_failed");
    }
    // Checked again on the write's own transaction: an upload of his own since the run read
    // wins, and the unique index stops a second Campus import.
    const [own] = await tx
      .select({ id: workerResumeImports.id })
      .from(workerResumeImports)
      .where(eq(workerResumeImports.workerId, s.workerId))
      .limit(1);
    if (own) throw new ResumeStepError("resume_own_kept");

    const [row] = await tx
      .insert(workerResumeImports)
      .values({
        workerId: s.workerId,
        storageKey: key,
        mime: s.mime,
        byteSize: bytes.length,
        status: "uploaded",
      })
      .returning({ id: workerResumeImports.id });
    await tx.insert(studentResumeImports).values({
      importId: row!.id,
      workerId: s.workerId,
      sourceId: s.sourceId,
      sha256: s.sha256,
      batchId,
    });
    // The same fact as his own upload (ADR-0041 RI-1), so every consumer of it sees the import;
    // the import, not the worker, did it. Ids, a closed mime and a size: never a filename.
    await deps.events.emit({
      event_name: "profile.resume_imported",
      actor: { actor_type: "system", actor_id: null },
      subject: { subject_type: "worker", subject_id: s.workerId },
      payload: {
        worker_id: s.workerId,
        import_id: row!.id,
        mime: s.mime,
        byte_size: bytes.length,
      },
      idempotencyKey: `profile.resume_imported:${row!.id}`,
      correlationId: randomUUID(),
      tx,
    });
    return "resume_imported" as const;
  });
}
