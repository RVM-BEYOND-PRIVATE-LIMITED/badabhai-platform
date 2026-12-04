import { describe, expect, it, vi } from "vitest";
import type { ServerConfig } from "@badabhai/config";
import type { RvmCampusJobRow, RvmCampusJobsRepository } from "./rvm-campus-jobs.repository";
import { RvmCampusJobsQuerySchema } from "./rvm-campus-jobs.dto";
import {
  RVM_CAMPUS_ONLY_MESSAGE,
  RVM_STUDENT_MESSAGE,
  RvmCampusJobsService,
} from "./rvm-campus-jobs.service";

/** #3119 — greyed Campus-only cards: the course pitch for a worker, "Apply on Campus" for a student. */

const WORKER = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";

const row: RvmCampusJobRow = {
  id: JOB,
  roleTitle: "CNC Turner",
  roleKind: "cnc_turner",
  city: "Faridabad",
  state: "Haryana",
  payMin: 16000,
  payMax: 22000,
  payType: "in_hand",
  publishedAt: new Date("2026-12-01T05:30:00Z"),
};

function build(student: boolean, rows: RvmCampusJobRow[] = [row]) {
  const repo = {
    isRvmStudent: vi.fn(async () => student),
    listOpen: vi.fn(async () => rows),
  };
  const config = {
    RVM_COURSE_URL: "https://rvmcad.org",
    CAMPUS_JOBS_BASE_URL: "https://jobs.rvmcad.org/",
  } as ServerConfig;
  return { service: new RvmCampusJobsService(repo as unknown as RvmCampusJobsRepository, config), repo };
}

describe("RvmCampusJobsService.list", () => {
  it("a BadaBhai worker gets greyed cards with the course pitch, and nothing that names the company", async () => {
    const { service, repo } = build(false);
    const out = await service.list(WORKER, RvmCampusJobsQuerySchema.parse({}));
    expect(repo.listOpen).toHaveBeenCalledWith({ city: undefined, limit: 20 });
    expect(out.viewer).toBe("worker");
    expect(out.jobs).toEqual([
      {
        id: JOB,
        title: "CNC Turner",
        role_kind: "cnc_turner",
        city: "Faridabad",
        state: "Haryana",
        pay: { min: 16000, max: 22000, type: "in_hand" },
        published_at: "2026-12-01T05:30:00.000Z",
        campus_only: true,
        message: RVM_CAMPUS_ONLY_MESSAGE,
        action: { kind: "take_course", label: "Take our course", url: "https://rvmcad.org" },
      },
    ]);
    const keys = Object.keys(out.jobs[0]!);
    for (const banned of ["company", "org_label", "payer_id", "description", "interview"]) {
      expect(keys).not.toContain(banned);
    }
  });

  it("an RVM student gets 'Apply on Campus' to Campus's redirect for the job instead", async () => {
    const { service } = build(true);
    const out = await service.list(WORKER, RvmCampusJobsQuerySchema.parse({ city: "Pune" }));
    expect(out.viewer).toBe("rvm_student");
    expect(out.jobs[0]!.message).toBe(RVM_STUDENT_MESSAGE);
    expect(out.jobs[0]!.action).toEqual({
      kind: "apply_on_campus",
      label: "Apply on Campus",
      url: `https://jobs.rvmcad.org/jobs/badabhai/${JOB}`,
    });
  });

  it("no Campus-only jobs is an empty list, not an error", async () => {
    const { service } = build(false, []);
    expect((await service.list(WORKER, RvmCampusJobsQuerySchema.parse({}))).jobs).toEqual([]);
  });

  it("the query is strict and bounded", () => {
    expect(RvmCampusJobsQuerySchema.safeParse({ limit: "51" }).success).toBe(false);
    expect(RvmCampusJobsQuerySchema.safeParse({ worker_id: WORKER }).success).toBe(false);
  });
});
