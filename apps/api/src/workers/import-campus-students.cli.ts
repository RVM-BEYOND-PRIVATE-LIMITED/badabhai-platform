/**
 * #2887 — move RVM students from Campus's export into BadaBhai (ADR-0067; how to run it:
 * docs/api/student-import-cli.md).
 *
 *   Dry run (the default; reads, writes nothing, prints the report), after a build:
 *     CAMPUS_EXPORT_PASSPHRASE=… node apps/api/dist/workers/import-campus-students.cli.js
 *       --bundle <folder> [--report out.json]
 *   Apply:      … --bundle <folder> --apply --batch "bulk move 1"
 *   Nightly:    … --bundle <since-folder> --since --apply --batch "nightly 2026-11-18"
 *   Roll back:  … --rollback <batch id>
 *
 * Writing (--apply, --rollback) needs STUDENT_MOVE_ENABLED=true and the 0182 tables, and against
 * production the ops guard's flag + env pair. --apply also needs the `student_move_consents` table
 * (#3125): it moves only students who signed in on their own phone and agreed to the move, and
 * LINKS each to the worker he already is (it creates no worker). Outside candidates (#3127, a line
 * marked `candidate_student_type: "external"`) move only with CAMPUS_CANDIDATE_MOVE_ENABLED=true in
 * this shell, and only with their own outside-candidate consent. The export passphrase comes ONLY
 * from the environment and is never printed.
 *
 * #3125 item 4 — a version 2 bundle carries each student's own résumé. With
 * STUDENT_RESUME_IMPORT_ENABLED=true in this shell (and the 0204 table), --apply registers the
 * résumé of each moved student as HIS résumé import, once, unless he has one of his own; the API's
 * résumé sweep then queues the parse. That write needs the full server config (RESUME_UPLOADS_BUCKET,
 * the storage keys), so it runs where the company import runs. Off, it only counts.
 */
import { writeFile } from "node:fs/promises";
import { loadServerConfig, type ServerConfig } from "@badabhai/config";
import { createDbClient, enforceOpsGuard } from "@badabhai/db";
import { PiiCryptoService } from "../common/pii-crypto.service";
import { isFeatureLiveInEnv } from "../feature-rollout/feature-rollout.keys";
import { EventsRepository } from "../events/events.repository";
import { EventsService } from "../events/events.service";
import { readCampusStudentBundle } from "../student-import/campus-student-bundle";
import {
  campusCandidateMoveEnabledFromEnv,
  campusCreateWithoutRefEnabledFromEnv,
  studentResumeImportEnabledFromEnv,
} from "../student-move/student-move.flag";
import { StorageService } from "../storage/storage.service";
import {
  importStudentResumes,
  recordResumeCounts,
  type ResumeStepDeps,
} from "../student-import/import-student-resumes";
import { parseImportCampusStudentsArgs } from "../student-import/import-campus-students.args";
import {
  importCampusStudents,
  rollbackStudentImport,
  StudentImportRefused,
} from "../student-import/import-campus-students";

export const IMPORT_CAMPUS_STUDENTS_SCRIPT = "import-campus-students";

async function main(): Promise<void> {
  const args = parseImportCampusStudentsArgs(process.argv.slice(2));
  const mutating = args.kind === "rollback" || args.apply;
  const DATABASE_URL = process.env.DATABASE_URL;
  enforceOpsGuard({
    script: IMPORT_CAMPUS_STUDENTS_SCRIPT,
    env: process.env,
    connectionString: DATABASE_URL,
    argv: process.argv.slice(2),
    mutating,
  });
  if (!DATABASE_URL) throw new Error("DATABASE_URL is not set");
  if (mutating && process.env.STUDENT_MOVE_ENABLED !== "true") {
    throw new StudentImportRefused(
      "STUDENT_MOVE_ENABLED is not true: turn the switch on before writing (a dry run needs no switch)",
    );
  }
  const client = createDbClient(DATABASE_URL, { max: 4 });
  try {
    // The pattern of the other ops CLIs: the envelope's environment from NODE_ENV.
    const events = new EventsService(new EventsRepository(client.db), {
      NODE_ENV: process.env.NODE_ENV ?? "development",
    } as ServerConfig);
    if (args.kind === "rollback") {
      const report = await rollbackStudentImport(client.db, args.batchId, events);
      console.log(JSON.stringify(report, null, 2));
      if (args.report) await writeFile(args.report, JSON.stringify(report, null, 2));
      return;
    }
    const passphrase = process.env.CAMPUS_EXPORT_PASSPHRASE ?? "";
    if (passphrase === "") throw new StudentImportRefused("CAMPUS_EXPORT_PASSPHRASE is not set");
    const crypto = new PiiCryptoService(process.env as unknown as ServerConfig);
    // Decided before anything is read or written: a résumé write with no bucket is refused now.
    const resumeDeps = resumeStepDeps(client.db, args.apply);
    const bundle = await readCampusStudentBundle(args.bundle, passphrase);
    const report = await importCampusStudents(client.db, crypto, bundle, {
      apply: args.apply,
      batchLabel: args.batch,
      since: args.since,
      // #3127 — outside candidates move only with the switch on (off: held candidate_move_off).
      candidateMoveEnabled: campusCandidateMoveEnabledFromEnv(process.env),
      // #3204 (Campus Q1) — a marked withdrawal revokes the imported consent with consent.revoked.
      events,
      // #3204 (Campus Q1) — off: a student without a student_ref is held student_ref_missing.
      createWithoutRef: campusCreateWithoutRefEnabledFromEnv(process.env),
      // #3227 — keep each moved student's email for online interviews, only while that switch is
      // pilot or on (ADR-0073).
      recordStudentEmails: onlineInterviewsLiveFromEnv(process.env),
      ...(args.limit !== null ? { limit: args.limit } : {}),
    });
    // The summary on stdout; the per-student list (ids only) in the report file.
    const resumes = await importStudentResumes(client.db, bundle, report.students, resumeDeps, {
      apply: args.apply,
      batchId: report.batchId,
    });
    if (report.batchId) await recordResumeCounts(client.db, report.batchId, resumes.counts);
    const { students, ...summary } = report;
    console.log(
      JSON.stringify(
        { ...summary, studentsListed: students.length, resumes: resumes.counts },
        null,
        2,
      ),
    );
    if (args.report) {
      await writeFile(args.report, JSON.stringify({ ...report, resumes }, null, 2));
    }
  } finally {
    await client.sql.end({ timeout: 5 });
  }
}

/**
 * #3125 item 4 — what the résumé step may use. Only a WRITE (switch on and --apply) loads the full
 * server config and needs RESUME_UPLOADS_BUCKET; a dry run, or the switch off, only counts.
 */
function resumeStepDeps(
  db: Parameters<typeof importStudentResumes>[0],
  apply: boolean,
): ResumeStepDeps {
  const enabled = studentResumeImportEnabledFromEnv(process.env);
  if (!enabled || !apply) {
    const refuse = async (): Promise<never> => {
      throw new Error("the résumé step does not write on a dry run or with the switch off");
    };
    return {
      enabled,
      bucket: null,
      maxBytes: Number(process.env.RESUME_UPLOAD_MAX_BYTES) || 10 * 1024 * 1024,
      upload: refuse,
      events: { emit: refuse },
    };
  }
  const config = loadServerConfig();
  if (!config.RESUME_UPLOADS_BUCKET) {
    throw new StudentImportRefused(
      "STUDENT_RESUME_IMPORT_ENABLED is on but RESUME_UPLOADS_BUCKET is not set on this box",
    );
  }
  const storage = new StorageService(config);
  return {
    enabled: true,
    bucket: config.RESUME_UPLOADS_BUCKET,
    maxBytes: config.RESUME_UPLOAD_MAX_BYTES,
    upload: (key, bytes, type, bucket) => storage.uploadObject(key, bytes, type, bucket),
    events: new EventsService(new EventsRepository(db), config),
  };
}

main().catch((err: unknown) => {
  console.error(
    `[student-import] ${err instanceof Error ? `${err.name}: ${err.message}` : "failed"}`,
  );
  process.exitCode = 1;
});

/**
 * #3227 — the online-interviews switch is `pilot` or `on` (empty or anything else: off). The
 * variable's name comes from the keys file, its one place (`FEATURE_ROLLOUT_CONFIG`).
 */
export function onlineInterviewsLiveFromEnv(env: Record<string, string | undefined>): boolean {
  return isFeatureLiveInEnv("online_interviews", env);
}
