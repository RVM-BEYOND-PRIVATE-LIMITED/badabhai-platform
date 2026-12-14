import { Inject, Injectable } from "@nestjs/common";
import { sql } from "drizzle-orm";
import {
  approvedForRvmStudents,
  notHiddenStudent,
  reachesBadaBhaiWorkers,
  reachesRvmStudents,
  studentVisibilityPresent,
  type Database,
  type InstituteCode,
} from "@badabhai/db";
import { DATABASE } from "../database/database.module";

const RVM: InstituteCode = "rvm";

/** What the Group 1 list needs to know about one posting. */
export interface Group1Posting {
  readonly status: string;
  readonly hidden: boolean;
  /** The audience has an RVM part (`reachesRvmStudents`). */
  readonly reachesRvm: boolean;
  /** BadaBhai workers see it (`reachesBadaBhaiWorkers`: the audience and no Campus hold). */
  readonly reachesBadaBhai: boolean;
  /** Approved by the placement team for the content it has now (`approvedForRvmStudents`). */
  readonly approved: boolean;
  /** The posted skills: tier 1 is holding one of these. */
  readonly matchSkillIds: readonly string[];
  /** The stored reach set (posted + related, less the company's unticks). */
  readonly reachSkillIds: readonly string[];
}

/** One `worker_skill` row of a candidate student, keyed by his `student_ref`. */
export interface Group1SkillRow {
  readonly studentRef: string;
  readonly skillId: string;
  readonly industryId: string;
  readonly monthsBucketed: number;
  readonly wants: boolean;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/**
 * #3204 B5 — database access for `GET job-postings/:id/group-1-students`. Reads only; the Group 1
 * decision is `CampusGroup1Service`'s, with the match engine's own functions.
 */
@Injectable()
export class CampusGroup1Repository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** The posting's gate facts and skill sets, or undefined for an unknown id. */
  async posting(postingId: string): Promise<Group1Posting | undefined> {
    const rows = (await this.db.execute(sql`
      SELECT jp.status, (jp.hidden_at IS NOT NULL) AS hidden,
             ${reachesRvmStudents(sql`jp.audience`)} AS reaches_rvm,
             ${reachesBadaBhaiWorkers("jp")} AS reaches_badabhai,
             ${approvedForRvmStudents("jp")} AS approved,
             jp.match_skill_ids, jp.reach_skill_ids
      FROM job_postings jp
      WHERE jp.id = ${postingId}::uuid
    `)) as unknown as {
      status: string;
      hidden: boolean;
      reaches_rvm: boolean;
      reaches_badabhai: boolean;
      approved: boolean;
      match_skill_ids: unknown;
      reach_skill_ids: unknown;
    }[];
    const row = rows[0];
    if (!row) return undefined;
    return {
      status: row.status,
      hidden: row.hidden === true,
      reachesRvm: row.reaches_rvm === true,
      // Only an explicit true reaches BadaBhai: anything else keeps hidden students listed only
      // where the job is Campus-only, never the other way round.
      reachesBadaBhai: row.reaches_badabhai !== false,
      approved: row.approved === true,
      matchSkillIds: stringList(row.match_skill_ids),
      reachSkillIds: stringList(row.reach_skill_ids),
    };
  }

  /**
   * ONE STATEMENT per batch: the next `maxStudents` candidate students after `afterRef` (byte
   * order, the cursor's order), and every skill row of each (all of them: `skillMonthsFor` reads
   * his full rows, as at apply). A candidate student
   *   - has an ACTIVE RVM link (his `student_ref`);
   *   - is not suspended and not scheduled for deletion;
   *   - holds a live BadaBhai consent: his LATEST `worker_consents` row exists and is not revoked
   *     (`hasActiveConsent`'s rule; owner ruling 12 Dec 2026). No row is no consent; on a tie a
   *     revoked row sorts first, so a tie never reads as consent;
   *   - WANTS at least one skill in the posting's reach set (reach's own rule);
   *   - is not a hidden moved student, unless `includeHidden` (Q2).
   * The candidates are chosen and limited first, so each test runs once per student and a batch
   * reads at most `maxStudents` students' rows. A student's rows are adjacent in the answer.
   */
  async candidateSkillRows(input: {
    reachSkillIds: readonly string[];
    afterRef: string | null;
    includeHidden: boolean;
    maxStudents: number;
  }): Promise<Group1SkillRow[]> {
    if (input.reachSkillIds.length === 0 || input.maxStudents < 1) return [];
    const reach = sql.param([...input.reachSkillIds]);
    const hidden =
      input.includeHidden || !(await studentVisibilityPresent(this.db))
        ? sql``
        : sql`AND ${notHiddenStudent(sql`wil.worker_id`)}`;
    const after =
      input.afterRef === null ? sql`` : sql`AND wil.student_ref COLLATE "C" > ${input.afterRef}`;
    const rows = (await this.db.execute(sql`
      WITH candidate AS (
        SELECT wil.worker_id, wil.student_ref
        FROM worker_institute_links wil
        JOIN workers w ON w.id = wil.worker_id
        WHERE wil.institute_code = ${RVM}
          AND wil.status = 'active'
          ${after}
          AND w.status <> 'suspended'
          AND w.deletion_scheduled_at IS NULL
          AND (SELECT wc.revoked_at IS NULL FROM worker_consents wc
               WHERE wc.worker_id = wil.worker_id
               ORDER BY wc.accepted_at DESC, (wc.revoked_at IS NULL) ASC
               LIMIT 1) IS TRUE
          AND EXISTS (SELECT 1 FROM worker_skill r
                      WHERE r.worker_id = wil.worker_id AND r.wants
                        AND r.skill_id = ANY(${reach}::text[]))
          ${hidden}
        ORDER BY wil.student_ref COLLATE "C"
        LIMIT ${input.maxStudents}
      )
      SELECT c.student_ref, ws.skill_id, ws.industry_id, ws.months_bucketed, ws.wants
      FROM candidate c
      JOIN worker_skill ws ON ws.worker_id = c.worker_id
      ORDER BY c.student_ref COLLATE "C", ws.skill_id, ws.industry_id
    `)) as unknown as {
      student_ref: string;
      skill_id: string;
      industry_id: string;
      months_bucketed: number;
      wants: boolean;
    }[];
    return rows.map((r) => ({
      studentRef: r.student_ref,
      skillId: r.skill_id,
      industryId: r.industry_id,
      monthsBucketed: Number(r.months_bucketed),
      wants: r.wants === true,
    }));
  }
}
