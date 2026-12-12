import { and, eq, inArray, isNull, sql as dsql, type SQL } from "drizzle-orm";
import { studentMoveConsents, type Database } from "@badabhai/db";
import type { CampusStudentLine } from "./campus-student-bundle";
import { STUDENT_MOVE_CONSENT_VERSIONS } from "../student-move/student-move-consent";

/**
 * #3204 B2 — the student's consent taken ON CAMPUS (ADR-0067 amendment of 11 Dec 2026, D2; owner
 * rulings Q4 and Q5). It names BadaBhai, sharing with employers, AI résumé writing and job
 * notifications, and it is what lets the import create or link a NEW student's worker.
 *
 * WHICH RECORD COUNTS (BadaBhai's proposal for Campus's export, owner ruling Q8). A line's
 * `consent.campus_records[]` entry with `purpose` {@link CAMPUS_CONSENT_PURPOSE}, a `text_version`
 * in {@link CAMPUS_CONSENT_V2_TEXT_VERSIONS} and a `given_at` that is a real time no later than the
 * export. Campus's older consents (`rvm_jobs_access`, the first `badabhai_profile_share` text) do
 * not name what this one names, so they never count: a line without it follows the 3 Dec route
 * (the student's own move consent in the worker app) until Phase 2. Nothing is guessed: no record,
 * no Campus consent.
 *
 * WHERE IT IS KEPT (Q4). Every move on it is recorded in `student_move_consents` as text
 * `campus_form_consent_<text version>`, with `accepted_at` = his Campus consent time. Only a worker
 * the import CREATES also gets the `campus_import:` row in `worker_consents`
 * (`recordImportedConsent`); a linked worker's own latest consent row is never replaced.
 */

/** The Campus consent purpose that carries the new text. */
export const CAMPUS_CONSENT_PURPOSE = "badabhai_profile_share";

/**
 * The Campus text versions that name BadaBhai, employers, AI résumé writing and job notifications
 * (Campus item C8). A new Campus text is a new version appended here, after its wording is checked.
 */
export const CAMPUS_CONSENT_V2_TEXT_VERSIONS = ["badabhai_v2"] as const;

/**
 * The prefix of a Campus consent's row in `student_move_consents`. Not `campus_`: the outside
 * candidate's own text is `campus_candidate_v1` (#3127), and the two must never be confused.
 */
export const CAMPUS_MOVE_CONSENT_PREFIX = "campus_form_consent_";

/** A row of a Campus consent: an exact prefix test (`LIKE` would read `_` as a wildcard). */
function isCampusFormConsent(): SQL {
  return dsql`starts_with(${studentMoveConsents.textVersion}, ${CAMPUS_MOVE_CONSENT_PREFIX})`;
}

/** A Campus consent the import may act on. */
export interface CampusConsent {
  /** Campus's text version (one of {@link CAMPUS_CONSENT_V2_TEXT_VERSIONS}). */
  readonly textVersion: string;
  /** When he gave it on Campus. */
  readonly givenAt: Date;
}

/**
 * The newest qualifying Campus consent on the line, or null. `notAfter` is the export's own time:
 * a consent stamped later than the export that carries it is not believed.
 */
export function campusConsentOf(student: CampusStudentLine, notAfter: Date): CampusConsent | null {
  let best: CampusConsent | null = null;
  for (const r of student.consent?.campus_records ?? []) {
    if (r.purpose !== CAMPUS_CONSENT_PURPOSE) continue;
    const version = typeof r.text_version === "string" ? r.text_version.trim() : "";
    if (!(CAMPUS_CONSENT_V2_TEXT_VERSIONS as readonly string[]).includes(version)) continue;
    const at = typeof r.given_at === "string" ? new Date(r.given_at) : null;
    if (!at || Number.isNaN(at.getTime()) || at.getTime() > notAfter.getTime()) continue;
    if (!best || at.getTime() > best.givenAt.getTime())
      best = { textVersion: version, givenAt: at };
  }
  return best;
}

/** The `campus_form_consent_<version>` text, within the table's 64-character check. */
export function campusMoveConsentVersion(textVersion: string): string {
  const v = textVersion.toLowerCase().replace(/[^a-z0-9_]/g, "_");
  return `${CAMPUS_MOVE_CONSENT_PREFIX}${v}`.slice(0, 64);
}

/** Whether a stored move-consent text is a Campus consent's. */
export function isCampusMoveConsentVersion(textVersion: string): boolean {
  return textVersion.startsWith(CAMPUS_MOVE_CONSENT_PREFIX);
}

/**
 * A withdrawal that ends an RVM student's move: of the worker app's own texts
 * (`STUDENT_MOVE_CONSENT_VERSIONS`) or of a Campus consent's row. The worker app's withdrawal
 * stamps every live row and a Campus withdrawal stamps the Campus rows, so either stops a Campus
 * consent given before it (security review of #3204 B2, findings 1 and 2).
 */
function isRvmMoveConsent(): SQL {
  return dsql`(${studentMoveConsents.textVersion} = ANY(${dsql.param([...STUDENT_MOVE_CONSENT_VERSIONS])}::text[]) OR ${isCampusFormConsent()})`;
}

/**
 * The newest time each worker WITHDREW an RVM student's move consent on BadaBhai (the worker
 * app's own text or a Campus consent's row). A Campus consent given before that time is not acted
 * on again. The plan-time read; the write re-reads it under lock ({@link moveWithdrawnAtWithin}).
 */
export async function moveWithdrawnAtOf(
  db: Database,
  workerIds: readonly string[],
): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  const ids = [...new Set(workerIds)];
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await db
      .select({
        workerId: studentMoveConsents.workerId,
        at: dsql<string | null>`max(${studentMoveConsents.withdrawnAt})`,
      })
      .from(studentMoveConsents)
      .where(and(inArray(studentMoveConsents.workerId, ids.slice(i, i + 500)), isRvmMoveConsent()))
      .groupBy(studentMoveConsents.workerId);
    for (const r of rows) if (r.at) out.set(r.workerId, new Date(r.at));
  }
  return out;
}

/**
 * The same, for one worker on the write's own transaction, with EVERY one of his move-consent rows
 * (withdrawn ones included) held FOR SHARE: a withdrawal arriving now waits for this transaction,
 * and one that landed since the run read the state is seen here.
 */
export async function moveWithdrawnAtWithin(
  tx: Database,
  workerId: string,
): Promise<Date | undefined> {
  const rows = (await tx.execute(dsql`
    SELECT withdrawn_at FROM student_move_consents
    WHERE worker_id = ${workerId}::uuid AND ${isRvmMoveConsent()}
    FOR SHARE
  `)) as unknown as { withdrawn_at?: unknown }[];
  let latest: Date | undefined;
  for (const r of rows) {
    if (r.withdrawn_at == null) continue;
    const at = new Date(r.withdrawn_at as string | Date);
    if (!Number.isNaN(at.getTime()) && (latest === undefined || at > latest)) latest = at;
  }
  return latest;
}

/** Whether a Campus consent is still one to act on, given his last withdrawal on BadaBhai. */
export function campusConsentLive(
  consent: CampusConsent | null,
  withdrawnAt: Date | undefined,
): boolean {
  return consent !== null && (withdrawnAt === undefined || consent.givenAt > withdrawnAt);
}

/**
 * Records the Campus consent on the import's transaction, once: a live row of the same text is
 * kept as it is (the same consent seen again by a later run).
 */
export async function recordCampusMoveConsent(
  tx: Database,
  workerId: string,
  consent: CampusConsent,
): Promise<void> {
  const textVersion = campusMoveConsentVersion(consent.textVersion);
  const [live] = await tx
    .select({ id: studentMoveConsents.id })
    .from(studentMoveConsents)
    .where(
      and(
        eq(studentMoveConsents.workerId, workerId),
        eq(studentMoveConsents.textVersion, textVersion),
        isNull(studentMoveConsents.withdrawnAt),
      ),
    )
    .limit(1);
  if (live) return;
  await tx.insert(studentMoveConsents).values({
    workerId,
    textVersion,
    acceptedAt: consent.givenAt,
    ipHash: null,
    userAgent: null,
  });
}

/** Q3 — a Campus withdrawal stamps his live Campus consent rows withdrawn. Returns how many. */
export async function withdrawCampusMoveConsents(tx: Database, workerId: string): Promise<number> {
  const rows = await tx
    .update(studentMoveConsents)
    .set({ withdrawnAt: dsql`greatest(now(), ${studentMoveConsents.acceptedAt})` })
    .where(
      and(
        eq(studentMoveConsents.workerId, workerId),
        isNull(studentMoveConsents.withdrawnAt),
        isCampusFormConsent(),
      ),
    )
    .returning({ id: studentMoveConsents.id });
  return rows.length;
}
