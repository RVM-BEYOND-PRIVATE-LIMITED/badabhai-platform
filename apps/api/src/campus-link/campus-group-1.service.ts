import { BadRequestException, Injectable, Optional } from "@nestjs/common";
import { effectiveTier, skillMonthsFor, type WorkerSkillRow } from "@badabhai/match-engine";
import { CompanyApprovalService } from "../company-approval/company-approval.service";
import { MatchConfigService } from "../match/match-config.service";
import { WorkerSkillsRepository } from "../match/worker-skills.repository";
import { CampusRefusal } from "./campus-errors";
import { StudentRefSchema } from "./campus-link.contract";
import { CampusGroup1Repository, type Group1SkillRow } from "./campus-group-1.repository";

/** One page of the Group 1 list, as the contract's `CampusGroup1PageSchema`. */
export interface CampusGroup1Page {
  job_posting_id: string;
  computed_at: string;
  student_refs: string[];
  next_cursor: string | null;
}

/** The skill rows of one student, as the engine reads them. */
type StudentRow = Pick<Group1SkillRow, "skillId" | "industryId" | "monthsBucketed" | "wants">;

/**
 * Is this student in GROUP 1 for the posting (ADR-0067 amendment of 11 Dec 2026, D7)? Exactly the
 * rule BadaBhai's applicant list ranks by, so the two never disagree:
 *   1. REACH: he wants a skill in the stored reach set; otherwise he is no candidate at all.
 *   2. TIER, as reach materialises it: 1 when a wanted reach skill is a POSTED skill, else 2.
 *   3. MONTHS, as apply snapshots them: `skillMonthsFor` over ALL his rows (the posted skills' for
 *      tier 1, the related skills' for tier 2).
 *   4. GROUP 1 = `effectiveTier` 1: tier 1, or tier 2 with `tierFloorMonths` (36) or more months.
 * Pure: exported for the tests.
 */
export function isGroup1(
  rows: readonly StudentRow[],
  posting: { matchSkillIds: readonly string[]; reachSkillIds: readonly string[] },
  tierFloorMonths: number,
): boolean {
  const reach = new Set(posting.reachSkillIds);
  const posted = new Set(posting.matchSkillIds);
  const reached = rows.filter((r) => r.wants && reach.has(r.skillId));
  if (reached.length === 0) return false;
  const matchTier: 1 | 2 = reached.some((r) => posted.has(r.skillId)) ? 1 : 2;
  const workerRows: WorkerSkillRow[] = rows.map((r) => ({
    skillId: r.skillId as WorkerSkillRow["skillId"],
    industryId: r.industryId as WorkerSkillRow["industryId"],
    monthsBucketed: r.monthsBucketed,
    wants: r.wants,
    startedAt: null,
    endedAt: null,
  }));
  const skillMonths = skillMonthsFor({
    workerRows,
    postedSkillIds: [...posting.matchSkillIds],
    matchedTier: matchTier,
  });
  return effectiveTier(matchTier, skillMonths, tierFloorMonths) === 1;
}

/**
 * The Group 1 refs among candidate rows already ordered by `student_ref` (a student's rows
 * adjacent), in that order. Pure: exported for the tests.
 */
export function group1Refs(
  rows: readonly Group1SkillRow[],
  posting: { matchSkillIds: readonly string[]; reachSkillIds: readonly string[] },
  tierFloorMonths: number,
): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < rows.length) {
    const ref = rows[i]!.studentRef;
    let j = i;
    while (j < rows.length && rows[j]!.studentRef === ref) j += 1;
    if (isGroup1(rows.slice(i, j), posting, tierFloorMonths)) out.push(ref);
    i = j;
  }
  return out;
}

const CURSOR_TAG = "g1";

/**
 * The fewest students one batch reads, whatever the `limit`: a small page must not turn one call
 * into many small statements (only `limit` refs are answered either way).
 */
export const MIN_GROUP1_BATCH = 500;

/** An opaque cursor: the last ref of the page. */
export function encodeGroup1Cursor(studentRef: string): string {
  return Buffer.from(JSON.stringify([CURSOR_TAG, studentRef])).toString("base64url");
}

export function decodeGroup1Cursor(cursor: string): string {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (!Array.isArray(parsed) || parsed.length !== 2 || parsed[0] !== CURSOR_TAG) {
      throw new Error("shape");
    }
    return StudentRefSchema.parse(parsed[1]);
  } catch {
    throw new BadRequestException({ code: "VALIDATION_FAILED", message: "cursor is not valid" });
  }
}

/**
 * #3204 B5 — `GET job-postings/:id/group-1-students` (owner rulings Q1, Q2 of 11 Dec 2026; the
 * consent rule of 12 Dec 2026). Computed on every call from `worker_skill` and the posting's stored
 * skill sets; stored nowhere, no `job_reach` row, no event (a read, audited by the guard).
 *
 * WHICH JOBS ANSWER, in this order:
 *   - unknown, or no RVM part in the audience → the neutral 404 (no probing of other jobs);
 *   - not open, or hidden by an admin → 409 `POSTING_NOT_OPEN`;
 *   - not approved for its content now → 409 `POSTING_NOT_APPROVED`.
 *
 * HIDDEN STUDENTS (Q2): a moved student whose visibility is off is listed for a job BadaBhai
 * workers do not see (`rvm_students`, or a `both` job under a Campus hold), and left out of a job
 * they do see, as he is from every BadaBhai match.
 */
@Injectable()
export class CampusGroup1Service {
  constructor(
    private readonly repo: CampusGroup1Repository,
    private readonly skills: WorkerSkillsRepository,
    private readonly config: MatchConfigService,
    // #3285 — whether a rejected or suspended company's jobs are hidden (@Global module). Optional
    // only so hand-built instances compile (absent: today's read); Nest always injects it.
    @Optional() private readonly companyApproval?: CompanyApprovalService,
  ) {}

  async list(
    postingId: string,
    query: { cursor?: string; limit: number },
  ): Promise<CampusGroup1Page> {
    const afterRef = query.cursor === undefined ? null : decodeGroup1Cursor(query.cursor);
    const posting = await this.repo.posting(postingId, this.companyApproval?.jobsVisibility());
    if (!posting || !posting.reachesRvm) throw new CampusRefusal("POSTING_NOT_OPEN", 404);
    if (posting.status !== "open" || posting.hidden) {
      throw new CampusRefusal("POSTING_NOT_OPEN", 409);
    }
    if (!posting.approved) throw new CampusRefusal("POSTING_NOT_APPROVED", 409);

    // Q2 — does BadaBhai see this job (its audience, and no Campus hold)? Asked of the match
    // module's posting read, which owns the worker-side fragment (a Campus read never spells it,
    // job-visibility.static.test.ts). Anything but an explicit "no" leaves hidden students out.
    const sets = await this.skills.findPostingSkillSets(postingId);
    const includeHidden = sets?.reachesBadaBhaiWorkers === false;

    const computedAt = new Date();
    const { tierFloorMonths } = await this.config.get();
    // Candidates in batches of at least `limit + 1` students: nearly every candidate already reaches the
    // job, so one batch fills the page almost always; the loop only runs on while related students
    // under the floor thin a batch out. Each read is bounded; nothing is read past the page.
    const batch = Math.max(query.limit + 1, MIN_GROUP1_BATCH);
    const refs: string[] = [];
    let after = afterRef;
    for (;;) {
      const rows = await this.repo.candidateSkillRows({
        reachSkillIds: posting.reachSkillIds,
        afterRef: after,
        includeHidden,
        maxStudents: batch,
      });
      refs.push(...group1Refs(rows, posting, tierFloorMonths));
      const students = new Set(rows.map((r) => r.studentRef)).size;
      if (refs.length > query.limit || students < batch) break;
      after = rows[rows.length - 1]!.studentRef;
    }
    const page = refs.slice(0, query.limit);
    return {
      job_posting_id: postingId,
      computed_at: computedAt.toISOString(),
      student_refs: page,
      next_cursor: refs.length > query.limit ? encodeGroup1Cursor(page[page.length - 1]!) : null,
    };
  }
}
