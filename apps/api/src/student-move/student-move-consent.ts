import { Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, inArray, isNull, sql as dsql } from "drizzle-orm";
import { studentImportSubjects, studentMoveConsents, type Database } from "@badabhai/db";
import { DATABASE } from "../database/database.module";

/**
 * #3125 — the student's own consent to the move (ADR-0067 amendment, 3 Dec 2026): "nothing moves
 * and no AI runs without the student's consent, which is stored on BadaBhai (who, when, text
 * version)".
 *
 * WHO: the signed-in worker. His OTP proved the phone, and the import matches a Campus student to
 * a worker by that phone, so the consent and the Campus record meet on the same person.
 * WHEN: `accepted_at`. WHICH TEXT: `text_version`, one of {@link STUDENT_MOVE_CONSENT_VERSIONS}
 * (an RVM student's move) or {@link CAMPUS_CANDIDATE_CONSENT_VERSIONS} (an outside Campus
 * candidate's, #3127). The text names the path, and each path reads only its own texts.
 *
 * Its own table, never `worker_consents`: that table's latest row is the worker's BadaBhai
 * consent, so a move consent there would replace a linked worker's own notice acceptance.
 * Append-only: each Agree is a row; a withdrawal stamps `withdrawn_at` on every live row.
 */

/**
 * The text versions the API accepts for an RVM student's move. The newest is what the worker app
 * shows. A new text is a new version appended here (the old rows keep naming the text their
 * student saw).
 */
export const STUDENT_MOVE_CONSENT_VERSIONS = ["student_move_v1"] as const;
export const CURRENT_STUDENT_MOVE_CONSENT_VERSION =
  STUDENT_MOVE_CONSENT_VERSIONS[STUDENT_MOVE_CONSENT_VERSIONS.length - 1]!;

/**
 * #3127 — the text versions for a Campus candidate who is NOT an RVM student (switch-over phase 8).
 * Its own text: he is not told he is moving as an RVM student. Same table, same rules.
 */
export const CAMPUS_CANDIDATE_CONSENT_VERSIONS = ["campus_candidate_v1"] as const;
export const CURRENT_CAMPUS_CANDIDATE_CONSENT_VERSION =
  CAMPUS_CANDIDATE_CONSENT_VERSIONS[CAMPUS_CANDIDATE_CONSENT_VERSIONS.length - 1]!;

export type StudentMoveConsentVersion =
  | (typeof STUDENT_MOVE_CONSENT_VERSIONS)[number]
  | (typeof CAMPUS_CANDIDATE_CONSENT_VERSIONS)[number];

/**
 * Which move a consent is for. An RVM student's consent never moves him as an outside candidate,
 * and the other way round: each path reads only its own texts.
 */
export const MOVE_CONSENT_PATHS = ["rvm_student", "campus_candidate"] as const;
export type MoveConsentPath = (typeof MOVE_CONSENT_PATHS)[number];

export const MOVE_CONSENT_VERSIONS_BY_PATH: Record<MoveConsentPath, readonly string[]> = {
  rvm_student: STUDENT_MOVE_CONSENT_VERSIONS,
  campus_candidate: CAMPUS_CANDIDATE_CONSENT_VERSIONS,
};

export const CURRENT_CONSENT_VERSION_BY_PATH: Record<MoveConsentPath, StudentMoveConsentVersion> = {
  rvm_student: CURRENT_STUDENT_MOVE_CONSENT_VERSION,
  campus_candidate: CURRENT_CAMPUS_CANDIDATE_CONSENT_VERSION,
};

/** The path a stored text version belongs to, or null (a text no path accepts). */
export function consentPathOf(textVersion: string): MoveConsentPath | null {
  for (const path of MOVE_CONSENT_PATHS) {
    if (MOVE_CONSENT_VERSIONS_BY_PATH[path].includes(textVersion)) return path;
  }
  return null;
}

/** A worker's live move consent. */
export interface LiveMoveConsent {
  readonly id: string;
  readonly textVersion: string;
  readonly acceptedAt: Date;
}

/**
 * Is `student_move_consents` there? The switch can be on before the migration, and the import CLI
 * runs whatever the switch says; a statement naming a missing table fails its transaction (42P01).
 */
export async function studentMoveConsentsPresent(
  executor: Pick<Database, "execute">,
): Promise<boolean> {
  const rows = (await executor.execute(
    dsql`SELECT to_regclass('public.student_move_consents') IS NOT NULL AS present`,
  )) as unknown as { present?: unknown }[];
  return rows[0]?.present === true;
}

/**
 * The live move consent of each worker in `workerIds` (the newest live row), counting only the
 * texts of `path` when one is given (#3127). A worker with none is absent from the map. The caller
 * checks the table is there first.
 */
export async function liveMoveConsentsOf(
  executor: Database,
  workerIds: readonly string[],
  path?: MoveConsentPath,
): Promise<Map<string, LiveMoveConsent>> {
  const out = new Map<string, LiveMoveConsent>();
  const ids = [...new Set(workerIds)];
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await executor
      .select({
        id: studentMoveConsents.id,
        workerId: studentMoveConsents.workerId,
        textVersion: studentMoveConsents.textVersion,
        acceptedAt: studentMoveConsents.acceptedAt,
      })
      .from(studentMoveConsents)
      .where(
        and(
          inArray(studentMoveConsents.workerId, ids.slice(i, i + 500)),
          isNull(studentMoveConsents.withdrawnAt),
          path
            ? inArray(studentMoveConsents.textVersion, [...MOVE_CONSENT_VERSIONS_BY_PATH[path]])
            : undefined,
        ),
      )
      .orderBy(desc(studentMoveConsents.acceptedAt));
    for (const r of rows) {
      if (!out.has(r.workerId)) {
        out.set(r.workerId, { id: r.id, textVersion: r.textVersion, acceptedAt: r.acceptedAt });
      }
    }
  }
  return out;
}

/** Data access for the worker routes. */
@Injectable()
export class StudentMoveConsentRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** His live consent for one path: an RVM student's consent is not an outside candidate's. */
  async live(workerId: string, path: MoveConsentPath): Promise<LiveMoveConsent | null> {
    return (await liveMoveConsentsOf(this.db, [workerId], path)).get(workerId) ?? null;
  }

  async record(input: {
    readonly workerId: string;
    readonly textVersion: StudentMoveConsentVersion;
    readonly ipHash: string | null;
    readonly userAgent: string | null;
  }): Promise<LiveMoveConsent> {
    const [row] = await this.db
      .insert(studentMoveConsents)
      .values({
        workerId: input.workerId,
        textVersion: input.textVersion,
        ipHash: input.ipHash,
        userAgent: input.userAgent?.slice(0, 512) ?? null,
      })
      .returning({
        id: studentMoveConsents.id,
        textVersion: studentMoveConsents.textVersion,
        acceptedAt: studentMoveConsents.acceptedAt,
      });
    if (!row) throw new Error("student_move_consents: the row was not written");
    return row;
  }

  /**
   * Stamps every live row, of either path: withdrawing stops every move. Returns how many were
   * live (0: nothing to withdraw).
   */
  async withdraw(workerId: string): Promise<number> {
    const rows = await this.db
      .update(studentMoveConsents)
      .set({ withdrawnAt: dsql`greatest(now(), ${studentMoveConsents.acceptedAt})` })
      .where(
        and(eq(studentMoveConsents.workerId, workerId), isNull(studentMoveConsents.withdrawnAt)),
      )
      .returning({ id: studentMoveConsents.id });
    return rows.length;
  }

  /**
   * When his Campus record was first linked to this worker, or null (not linked yet). Reads the
   * 0182 ledger, which exists wherever this table does (0182 is the older migration).
   */
  async linkedAt(workerId: string): Promise<Date | null> {
    const [row] = await this.db
      .select({ at: studentImportSubjects.firstImportedAt })
      .from(studentImportSubjects)
      .where(eq(studentImportSubjects.workerId, workerId))
      .limit(1);
    return row?.at ?? null;
  }
}
