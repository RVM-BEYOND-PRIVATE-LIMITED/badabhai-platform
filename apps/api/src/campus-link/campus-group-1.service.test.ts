import { describe, expect, it } from "vitest";
import { DEFAULT_MATCH_CONFIG } from "@badabhai/match-engine";
import { relatedMatchSkills } from "@badabhai/taxonomy";
import type { MatchConfigService } from "../match/match-config.service";
import type { WorkerSkillsRepository } from "../match/worker-skills.repository";
import { CampusRefusal } from "./campus-errors";
import { CampusGroup1PageSchema } from "./campus-link.contract";
import type {
  CampusGroup1Repository,
  Group1Posting,
  Group1SkillRow,
} from "./campus-group-1.repository";
import {
  CampusGroup1Service,
  decodeGroup1Cursor,
  encodeGroup1Cursor,
  group1Refs,
  isGroup1,
  MIN_GROUP1_BATCH,
} from "./campus-group-1.service";

/** #3204 B5 — Group 1 is the rank key's tier with its 36-month floor, and nothing leaves but refs. */

const TURNER = "mskill_cnc_turner";
const RELATED = relatedMatchSkills(TURNER)[0]!; // a curated related skill of the turner
const OTHER = "mskill_welder_arc";
const IND = "ind_industrial_manufacturing";
const FLOOR = DEFAULT_MATCH_CONFIG.tierFloorMonths;
const POSTING = { matchSkillIds: [TURNER], reachSkillIds: [TURNER, RELATED] };

const row = (skillId: string, months: number, wants = true) => ({
  skillId,
  industryId: IND,
  monthsBucketed: months,
  wants,
});
const refOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const rowsOf = (n: number, rows: ReturnType<typeof row>[]): Group1SkillRow[] =>
  rows.map((r) => ({ ...r, studentRef: refOf(n) }));

describe("isGroup1: the rank key's tier with its floor", () => {
  it("the exact posted skill is Group 1, at any months", () => {
    expect(isGroup1([row(TURNER, 0)], POSTING, FLOOR)).toBe(true);
  });

  it("a related skill counts from the floor (36 months) up, not below it", () => {
    expect(FLOOR).toBe(36);
    expect(isGroup1([row(RELATED, 36)], POSTING, FLOOR)).toBe(true);
    expect(isGroup1([row(RELATED, 30)], POSTING, FLOOR)).toBe(false);
  });

  it("a skill he does not want reaches nothing, however long he has done it", () => {
    expect(isGroup1([row(TURNER, 120, false)], POSTING, FLOOR)).toBe(false);
    expect(isGroup1([row(RELATED, 120, false)], POSTING, FLOOR)).toBe(false);
  });

  it("a related skill the company unticked is outside the reach set: no match", () => {
    const unticked = { matchSkillIds: [TURNER], reachSkillIds: [TURNER] };
    expect(isGroup1([row(RELATED, 120)], unticked, FLOOR)).toBe(false);
  });

  it("an unrelated skill is no match; no rows is no match", () => {
    expect(isGroup1([row(OTHER, 120)], POSTING, FLOOR)).toBe(false);
    expect(isGroup1([], POSTING, FLOOR)).toBe(false);
  });

  it("months on the same related skill in two industries add up (E7), as at apply", () => {
    const twoIndustries = [row(RELATED, 18), { ...row(RELATED, 18), industryId: "ind_auto" }];
    expect(isGroup1(twoIndustries, POSTING, FLOOR)).toBe(true);
  });
});

describe("group1Refs", () => {
  it("decides per student over adjacent rows and keeps the order", () => {
    const rows = [
      ...rowsOf(1, [row(TURNER, 0)]),
      ...rowsOf(2, [row(RELATED, 30), row(OTHER, 120)]),
      ...rowsOf(3, [row(OTHER, 6), row(RELATED, 48)]),
    ];
    expect(group1Refs(rows, POSTING, FLOOR)).toEqual([refOf(1), refOf(3)]);
  });
});

describe("the cursor", () => {
  it("round-trips a ref and refuses anything else with 400 VALIDATION_FAILED", () => {
    expect(decodeGroup1Cursor(encodeGroup1Cursor(refOf(7)))).toBe(refOf(7));
    for (const bad of ["", "not-base64!", Buffer.from('["x","y"]').toString("base64url")]) {
      expect(() => decodeGroup1Cursor(bad)).toThrow(/cursor is not valid/);
    }
  });
});

describe("CampusGroup1Service.list", () => {
  const POSTING_ID = "b2c4e6f8-1a3b-4c5d-8e7f-90a1b2c3d4e5";
  /** The posting, and whether BadaBhai workers see it (the match module's answer, Q2). */
  type TestPosting = Group1Posting & { reachesBadaBhai?: boolean };
  const open: TestPosting = {
    status: "open",
    hidden: false,
    reachesRvm: true,
    reachesBadaBhai: false,
    approved: true,
    ...POSTING,
  };

  function service(posting: TestPosting | undefined, rows: Group1SkillRow[] = []) {
    const calls: unknown[] = [];
    // Like the statement: the first `maxStudents` students after `afterRef`, all their rows.
    const repo = {
      posting: async () => posting,
      candidateSkillRows: async (input: { afterRef: string | null; maxStudents: number }) => {
        calls.push(input);
        const after = rows.filter((r) => input.afterRef === null || r.studentRef > input.afterRef);
        const refs = [...new Set(after.map((r) => r.studentRef))].slice(0, input.maxStudents);
        return after.filter((r) => refs.includes(r.studentRef));
      },
    } as unknown as CampusGroup1Repository;
    const skills = {
      findPostingSkillSets: async () =>
        posting ? { reachesBadaBhaiWorkers: posting.reachesBadaBhai ?? true } : undefined,
    } as unknown as WorkerSkillsRepository;
    const config = { get: async () => DEFAULT_MATCH_CONFIG } as unknown as MatchConfigService;
    return { svc: new CampusGroup1Service(repo, skills, config), calls };
  }

  const refusal = async (p: Promise<unknown>) => {
    const err = await p.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CampusRefusal);
    return { code: (err as CampusRefusal).code, status: (err as CampusRefusal).status };
  };

  it("an unknown job or one with no RVM part is the neutral 404", async () => {
    expect((await refusal(service(undefined).svc.list(POSTING_ID, { limit: 500 }))).status).toBe(
      404,
    );
    const badabhaiOnly = { ...open, reachesRvm: false, reachesBadaBhai: true };
    expect((await refusal(service(badabhaiOnly).svc.list(POSTING_ID, { limit: 500 }))).status).toBe(
      404,
    );
  });

  it("a closed, paused or hidden job is 409 POSTING_NOT_OPEN; an unapproved one 409 POSTING_NOT_APPROVED", async () => {
    for (const p of [
      { ...open, status: "closed" },
      { ...open, status: "paused" },
      { ...open, hidden: true },
    ]) {
      expect(await refusal(service(p).svc.list(POSTING_ID, { limit: 500 }))).toEqual({
        code: "POSTING_NOT_OPEN",
        status: 409,
      });
    }
    expect(
      await refusal(service({ ...open, approved: false }).svc.list(POSTING_ID, { limit: 500 })),
    ).toEqual({
      code: "POSTING_NOT_APPROVED",
      status: 409,
    });
  });

  it("hidden students are asked for only where BadaBhai workers do not see the job (Q2)", async () => {
    const campusOnly = service(open);
    await campusOnly.svc.list(POSTING_ID, { limit: 500 });
    expect(campusOnly.calls).toEqual([
      {
        reachSkillIds: POSTING.reachSkillIds,
        afterRef: null,
        includeHidden: true,
        maxStudents: MIN_GROUP1_BATCH + 1,
      },
    ]);
    const both = service({ ...open, reachesBadaBhai: true });
    await both.svc.list(POSTING_ID, { limit: 500 });
    expect(both.calls).toEqual([
      {
        reachSkillIds: POSTING.reachSkillIds,
        afterRef: null,
        includeHidden: false,
        maxStudents: MIN_GROUP1_BATCH + 1,
      },
    ]);
  });

  it("answers refs only, pages them with ONE read per page, and resumes after the cursor", async () => {
    const rows = [1, 2, 3].flatMap((n) => rowsOf(n, [row(TURNER, 0)]));
    const first = service(open, rows);
    const page = await first.svc.list(POSTING_ID, { limit: 2 });
    expect(CampusGroup1PageSchema.strict().safeParse(page).success).toBe(true);
    expect(page.student_refs).toEqual([refOf(1), refOf(2)]);
    expect(page.next_cursor).not.toBeNull();
    expect(first.calls).toHaveLength(1);

    const second = service(open, rows);
    const next = await second.svc.list(POSTING_ID, { limit: 2, cursor: page.next_cursor! });
    expect(second.calls).toEqual([
      {
        reachSkillIds: POSTING.reachSkillIds,
        afterRef: refOf(2),
        includeHidden: true,
        maxStudents: MIN_GROUP1_BATCH,
      },
    ]);
    expect(next).toMatchObject({ student_refs: [refOf(3)], next_cursor: null });
  });

  it("reads another bounded batch only while students below the floor thin the page out", async () => {
    // A whole first batch of students related at 30 months (no), then two exact (yes): a page of
    // 2 needs a second batch.
    const thin = Array.from({ length: MIN_GROUP1_BATCH }, (_, i) => i + 1);
    const [a, b] = [MIN_GROUP1_BATCH + 1, MIN_GROUP1_BATCH + 2];
    const rows = [
      ...thin.flatMap((n) => rowsOf(n, [row(RELATED, 30)])),
      ...[a, b].flatMap((n) => rowsOf(n, [row(TURNER, 0)])),
    ];
    const { svc, calls } = service(open, rows);
    const page = await svc.list(POSTING_ID, { limit: 2 });
    expect(page.student_refs).toEqual([refOf(a), refOf(b)]);
    expect(page.next_cursor).toBeNull();
    expect(calls).toEqual([
      {
        reachSkillIds: POSTING.reachSkillIds,
        afterRef: null,
        includeHidden: true,
        maxStudents: MIN_GROUP1_BATCH,
      },
      {
        reachSkillIds: POSTING.reachSkillIds,
        afterRef: refOf(MIN_GROUP1_BATCH),
        includeHidden: true,
        maxStudents: MIN_GROUP1_BATCH,
      },
    ]);
  });

  it("a bad cursor is refused before anything is read", async () => {
    const { svc, calls } = service(open);
    await expect(svc.list(POSTING_ID, { limit: 500, cursor: "nope" })).rejects.toThrow(
      /cursor is not valid/,
    );
    expect(calls).toEqual([]);
  });
});
