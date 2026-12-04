import { describe, expect, it } from "vitest";
import { GENERAL_CNC_SKILL_ID } from "@badabhai/taxonomy";
import type { CampusJob } from "./bundle.schema";
import { decideJob } from "./mapping";
import {
  alreadyOnBadaBhai,
  courseNamesOf,
  employmentTypeOf,
  interviewOf,
  tradeOf,
} from "./job-final-design";

/** #3121 — a Campus job in BadaBhai's final job design (ADR-0071 §2.3). */

const NOW = new Date("2026-12-04T00:00:00Z");

function job(over: Partial<CampusJob> = {}): CampusJob {
  return {
    source_id: "11111111-1111-4111-8111-111111111111",
    company_source_id: "22222222-2222-4222-8222-222222222222",
    title: "CNC Operator",
    description: null,
    status: "active",
    past_expiry: false,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: null,
    expires_at: null,
    location: "Faridabad",
    job_type: "full_time",
    openings: 2,
    experience_min_months: 0,
    experience_max_months: 24,
    salary_min_lpa: 2,
    salary_max_lpa: 3,
    required_skills: [],
    preferred_skills: [],
    cad_software_required: [],
    interview: { type: "campus_rvm", address: null, date: null },
    audience: { visibility_type: "all" },
    applications: { open: 0, moving: 0, held: 0 },
    ...over,
  } as CampusJob;
}

describe("decideJob — only direct-apply jobs move, and never a second time", () => {
  it("JD-reveal and external-link jobs stay on Campus", () => {
    expect(decideJob(job({ application_type: "marketing" }))).toEqual({
      move: false,
      reason: "job_not_direct_apply",
    });
    expect(decideJob(job({ application_type: "external_link" })).move).toBe(false);
  });

  it("a job #198 already sent is skipped; an older bundle line with no type moves as direct", () => {
    expect(decideJob(job({ badabhai_copy_posting_id: "x" }))).toEqual({
      move: false,
      reason: "already_sent_to_badabhai",
    });
    expect(alreadyOnBadaBhai(job({ badabhai_copy_posting_id: "x" }))).toBe(true);
    expect(decideJob(job()).move).toBe(true);
  });
});

describe("employmentTypeOf", () => {
  it("keeps the four kinds and drops anything else", () => {
    expect(employmentTypeOf("internship")).toBe("internship");
    expect(employmentTypeOf("Part_Time")).toBe("part_time");
    expect(employmentTypeOf("freelance")).toBeUndefined();
    expect(employmentTypeOf(null)).toBeUndefined();
  });
});

describe("interviewOf", () => {
  it("campus_rvm is the campus drive, with its venue and a future date", () => {
    expect(
      interviewOf(
        job({
          interview: {
            type: "campus_rvm",
            address: "RVM Faridabad, Sector 24",
            date: "2026-12-20T10:00:00+05:30",
          },
        }),
        NOW,
      ),
    ).toEqual({
      interviewMode: "campus_drive",
      interviewAddress: "RVM Faridabad, Sector 24",
      interviewAt: new Date("2026-12-20T04:30:00Z"),
      dropped: [],
    });
  });

  it("drops a past date, a venue with a phone number, and a venue on a remote interview", () => {
    const past = interviewOf(
      job({ interview: { type: "walk_in", address: "Gate 2, call 98765 43210", date: "2026-11-01" } }),
      NOW,
    );
    expect(past).toMatchObject({ interviewMode: "walk_in", interviewAddress: null, interviewAt: null });
    expect(past.dropped.sort()).toEqual(["interview_address", "interview_date"]);
    expect(
      interviewOf(job({ interview: { type: "remote", address: "Sector 24", date: null } }), NOW),
    ).toMatchObject({ interviewMode: "remote", interviewAddress: null, dropped: ["interview_address"] });
  });

  it("an unknown interview type moves with no mode", () => {
    expect(interviewOf(job({ interview: { type: "phone" } }), NOW).interviewMode).toBeNull();
  });
});

describe("tradeOf — through the #3014 table", () => {
  it("CNC Operator carries the general CNC skill (the #3033 narrow queue)", () => {
    expect(tradeOf(job({ title: "CNC Operator" }), new Set())).toEqual({
      kind: "general_cnc",
      skillId: GENERAL_CNC_SKILL_ID,
    });
  });

  it("a role the table does not name moves with no trade", () => {
    expect(tradeOf(job({ title: "Senior Something Specialist" }), new Set())).toEqual({
      kind: "none",
      reason: "held",
    });
  });

  it("the role field wins over the title", () => {
    expect(
      tradeOf(job({ title: "Senior Something Specialist", required_role: "Machine Operator" }), new Set())
        .kind,
    ).toBe("general_cnc");
  });
});

describe("courseNamesOf", () => {
  it("trims, drops blanks, and reads a missing list as every course", () => {
    expect(courseNamesOf(job({ allowed_courses: [" CNC Programming ", "", "AutoCAD"] }))).toEqual([
      "CNC Programming",
      "AutoCAD",
    ]);
    expect(courseNamesOf(job())).toEqual([]);
  });
});
