import { and, eq, inArray, isNull, sql as dsql, type SQL } from "drizzle-orm";
import { studentMoveConsents, workerConsents, type Database } from "@badabhai/db";
import type { CampusStudentLine } from "./campus-student-bundle";
import { IMPORTED_CONSENT_PREFIX } from "../student-move/imported-consent";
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
 * The time standing in for a withdrawal whose `withdrawn_at` cannot be read: later than every
 * consent, so an unreadable marker withdraws them all (fail closed). Never stored as it is: the
 * stamp is capped at the write's own time ({@link withdrawCampusMoveConsents}).
 */
export const UNREADABLE_CAMPUS_WITHDRAWAL = new Date(8.64e15);

/** Whether a time is the unreadable marker's stand-in (by value: a copy is the same). */
function isUnreadableWithdrawal(at: Date): boolean {
  return at.getTime() === UNREADABLE_CAMPUS_WITHDRAWAL.getTime();
}

/**
 * The only accepted form of a Campus consent time (`given_at`, `withdrawn_at`): ISO 8601 with a
 * date, a time and an explicit offset (`Z` or `±hh:mm`). Not `Date`'s own parsing, which reads
 * "0" or "12/31/1999" as times and a time without an offset in the host's zone, so the same line
 * would read differently on the box and on a laptop (security review of R90, B1 and its re-review).
 */
const STRICT_ISO_INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** A Campus consent time in {@link STRICT_ISO_INSTANT}'s form, or null. */
function strictInstant(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!STRICT_ISO_INSTANT.test(raw)) return null;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** Whether a record carries a withdrawal marker: any value but absent, null or blank text. */
function isMarked(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  return typeof value !== "string" || value.trim() !== "";
}

/**
 * #3204 R90 (owner ruling 12 Dec 2026, option a) — the newest time he WITHDREW a Campus consent
 * of purpose {@link CAMPUS_CONSENT_PURPOSE} (any text version), as Campus marks it on the record
 * (`withdrawn_at`), or null when no record is marked. A marker later than the export is still
 * believed: a withdrawal is never doubted. It reads as {@link UNREADABLE_CAMPUS_WITHDRAWAL}
 * (every consent withdrawn) when it is not text in {@link STRICT_ISO_INSTANT}'s form, or is
 * earlier than its own record's `given_at`, or that `given_at` cannot be read: a withdrawal
 * whose time is doubtful must not leave the consent it withdrew live.
 */
export function campusWithdrawalOf(student: CampusStudentLine): Date | null {
  let latest: Date | null = null;
  for (const r of student.consent?.campus_records ?? []) {
    if (r.purpose !== CAMPUS_CONSENT_PURPOSE || !isMarked(r.withdrawn_at)) continue;
    const parsed = strictInstant(r.withdrawn_at);
    const given = strictInstant(r.given_at);
    if (!parsed || !given || parsed.getTime() < given.getTime()) {
      return UNREADABLE_CAMPUS_WITHDRAWAL;
    }
    if (!latest || parsed.getTime() > latest.getTime()) latest = parsed;
  }
  return latest;
}

/**
 * The newest qualifying Campus consent on the line, or null. `notAfter` is the export's own time:
 * a consent stamped later than the export that carries it is not believed. A withdrawn record
 * never counts, and no consent given at or before his newest Campus withdrawal
 * ({@link campusWithdrawalOf}) counts either: only one he gave again after it.
 */
export function campusConsentOf(student: CampusStudentLine, notAfter: Date): CampusConsent | null {
  const withdrawnAt = campusWithdrawalOf(student);
  let best: CampusConsent | null = null;
  for (const r of student.consent?.campus_records ?? []) {
    if (r.purpose !== CAMPUS_CONSENT_PURPOSE) continue;
    if (isMarked(r.withdrawn_at)) continue;
    const version = typeof r.text_version === "string" ? r.text_version.trim() : "";
    if (!(CAMPUS_CONSENT_V2_TEXT_VERSIONS as readonly string[]).includes(version)) continue;
    const at = strictInstant(r.given_at);
    if (!at || at.getTime() > notAfter.getTime()) continue;
    if (withdrawnAt && at.getTime() <= withdrawnAt.getTime()) continue;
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

/**
 * The time a marked withdrawal cuts at, as ISO text: capped at now, so the unreadable marker's
 * far-future stand-in never reaches SQL. Null for no marker or an unreadable one: every live row.
 */
function withdrawalCut(asOf: Date | undefined): string | null {
  return asOf && !isUnreadableWithdrawal(asOf)
    ? new Date(Math.min(asOf.getTime(), Date.now())).toISOString()
    : null;
}

/**
 * #3204 (owner ruling 12 Dec 2026, Campus Q1 option b) — a withdrawal Campus marked in its export
 * revokes the consent carried over from Campus (`campus_import:` rows in `worker_consents`), as
 * Campus's DELETE call does (`InstituteLinkRepository.revokeImportedConsents`): a student created
 * without a `student_ref` cannot be reached by that call. Only rows accepted at or before the
 * marked time (all live rows for an unreadable marker), stamped at that time; a newer consent of
 * his own stands. Returns
 * the revoked row ids, for the caller's one `consent.revoked`.
 */
export async function revokeImportedCampusConsents(
  tx: Database,
  workerId: string,
  asOf?: Date,
): Promise<string[]> {
  const cut = withdrawalCut(asOf);
  const rows = await tx
    .update(workerConsents)
    // The marked time (capped at now, never before the row's own consent), as for the move rows:
    // a consent he gave again after his withdrawal is then newer than it, even in the same export.
    .set({
      revokedAt: cut
        ? dsql`greatest(least(${cut}::timestamptz, now()), ${workerConsents.acceptedAt})`
        : dsql`now()`,
    })
    .where(
      and(
        eq(workerConsents.workerId, workerId),
        isNull(workerConsents.revokedAt),
        dsql`starts_with(${workerConsents.consentVersion}, ${IMPORTED_CONSENT_PREFIX})`,
        cut ? dsql`${workerConsents.acceptedAt} <= ${cut}::timestamptz` : undefined,
      ),
    )
    .returning({ id: workerConsents.id });
  return rows.map((r) => r.id);
}

/**
 * Q3 — a Campus withdrawal stamps his live Campus consent rows withdrawn. Returns how many.
 *
 * `asOf` (#3204 R90): a withdrawal Campus marked in its export, at that time. Only rows he gave
 * at or before it are stamped (a consent given after it is a new one), and the stamp is that
 * time, capped at now and never before the row's own consent. Without it, or with
 * {@link UNREADABLE_CAMPUS_WITHDRAWAL}: every live row, now.
 */
export async function withdrawCampusMoveConsents(
  tx: Database,
  workerId: string,
  asOf?: Date,
): Promise<number> {
  const cut = withdrawalCut(asOf);
  const at = cut ? dsql`least(${cut}::timestamptz, now())` : dsql`now()`;
  const rows = await tx
    .update(studentMoveConsents)
    .set({ withdrawnAt: dsql`greatest(${at}, ${studentMoveConsents.acceptedAt})` })
    .where(
      and(
        eq(studentMoveConsents.workerId, workerId),
        isNull(studentMoveConsents.withdrawnAt),
        isCampusFormConsent(),
        cut ? dsql`${studentMoveConsents.acceptedAt} <= ${cut}::timestamptz` : undefined,
      ),
    )
    .returning({ id: studentMoveConsents.id });
  return rows.length;
}
