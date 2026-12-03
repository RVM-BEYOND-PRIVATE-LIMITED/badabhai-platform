import { describe, expect, it } from "vitest";
import { BadRequestException } from "@nestjs/common";
import {
  AdminUpdateJobPostingSchema,
  PayerCreateJobPostingSchema,
  PayerUpdateJobPostingSchema,
  UpdateJobPostingSchema,
} from "./job-postings.dto";
import { prepareInterviewUpdate } from "./job-postings.service";

/**
 * ADR-0071 (migration 0201, #3113) — the one job design. `employment_type` is the company's and
 * the admin's; the interview fields are admin-only and checked against the stored row.
 */

const NONE = { interview_mode: null, interview_address: null, interview_at: null } as const;
const VENUE = "Plot 23, Sector 58, Faridabad, Haryana 121004";

describe("employment_type — the company and the admin both set it", () => {
  it("the company's create and edit accept the four kinds, and refuse anything else", () => {
    for (const kind of ["full_time", "part_time", "contract", "internship"]) {
      const created = PayerCreateJobPostingSchema.parse({
        org_label: "Acme Tools",
        role_title: "CNC Operator",
        vacancies: 2,
        employment_type: kind,
      });
      expect(created.employment_type).toBe(kind);
      expect(PayerUpdateJobPostingSchema.parse({ employment_type: kind }).employment_type).toBe(kind);
    }
    expect(PayerUpdateJobPostingSchema.safeParse({ employment_type: "freelance" }).success).toBe(false);
  });

  it("is clearable through `clear`", () => {
    const parsed = PayerUpdateJobPostingSchema.parse({ clear: ["employment_type"] });
    expect(parsed.clear).toEqual(["employment_type"]);
  });
});

describe("the interview fields are admin-only", () => {
  const interview = {
    interview_mode: "walk_in",
    interview_address: VENUE,
    interview_at: "2026-12-10T10:00:00+05:30",
  };

  it("the company's PATCH and the ops update strip them", () => {
    const payer = PayerUpdateJobPostingSchema.parse({ role_title: "CNC Operator", ...interview });
    const ops = UpdateJobPostingSchema.parse({ role_title: "CNC Operator", ...interview });
    for (const parsed of [payer, ops]) {
      expect(parsed).not.toHaveProperty("interview_mode");
      expect(parsed).not.toHaveProperty("interview_address");
      expect(parsed).not.toHaveProperty("interview_at");
    }
  });

  it("the admin edit accepts them, alone or with other fields", () => {
    expect(AdminUpdateJobPostingSchema.parse(interview)).toMatchObject(interview);
    expect(AdminUpdateJobPostingSchema.parse({ interview_mode: "campus_drive" }).interview_mode).toBe(
      "campus_drive",
    );
  });

  it("refuses an address with a remote interview, set and clear together, and a phone in the address", () => {
    expect(
      AdminUpdateJobPostingSchema.safeParse({ interview_mode: "remote", interview_address: VENUE })
        .success,
    ).toBe(false);
    expect(
      AdminUpdateJobPostingSchema.safeParse({ interview_mode: "walk_in", clear_interview: true })
        .success,
    ).toBe(false);
    expect(
      AdminUpdateJobPostingSchema.safeParse({
        interview_mode: "walk_in",
        interview_address: "Gate 2, call 98765 43210",
      }).success,
    ).toBe(false);
  });

  it("a real venue address with a PIN code passes", () => {
    expect(
      AdminUpdateJobPostingSchema.safeParse({ interview_mode: "walk_in", interview_address: VENUE })
        .success,
    ).toBe(true);
  });
});

describe("prepareInterviewUpdate — judged against the stored row", () => {
  it("sets mode, address and time, and reports a change", () => {
    const out = prepareInterviewUpdate(NONE, {
      interview_mode: "campus_drive",
      interview_address: VENUE,
      interview_at: "2026-12-10T04:30:00Z",
    });
    expect(out.changed).toBe(true);
    expect(out.patch).toEqual({
      interviewMode: "campus_drive",
      interviewAddress: VENUE,
      interviewAt: new Date("2026-12-10T04:30:00Z"),
    });
  });

  it("an address alone is refused when the stored job has no in-person mode", () => {
    expect(() => prepareInterviewUpdate(NONE, { interview_address: VENUE })).toThrow(
      BadRequestException,
    );
    expect(() =>
      prepareInterviewUpdate(
        { ...NONE, interview_mode: "remote" },
        { interview_address: VENUE },
      ),
    ).toThrow(BadRequestException);
  });

  it("an address alone is accepted when the stored mode is walk-in", () => {
    const out = prepareInterviewUpdate(
      { ...NONE, interview_mode: "walk_in" },
      { interview_address: VENUE },
    );
    expect(out.patch).toEqual({ interviewAddress: VENUE });
  });

  it("moving to remote drops the stored address instead of refusing", () => {
    const out = prepareInterviewUpdate(
      { ...NONE, interview_mode: "walk_in", interview_address: VENUE },
      { interview_mode: "remote" },
    );
    expect(out.patch).toEqual({ interviewMode: "remote", interviewAddress: null });
  });

  it("resending the stored values is not a change, and clearing an empty interview is not either", () => {
    const at = new Date("2026-12-10T04:30:00Z");
    const stored = { interview_mode: "walk_in", interview_address: VENUE, interview_at: at } as const;
    const resend = prepareInterviewUpdate(stored, {
      interview_mode: "walk_in",
      interview_address: VENUE,
      interview_at: "2026-12-10T10:00:00+05:30",
    });
    expect(resend).toEqual({ patch: {}, changed: false });
    expect(prepareInterviewUpdate(NONE, { clear_interview: true })).toEqual({
      patch: {},
      changed: false,
    });
  });

  it("clear_interview unsets all three together", () => {
    const out = prepareInterviewUpdate(
      { interview_mode: "walk_in", interview_address: VENUE, interview_at: new Date() },
      { clear_interview: true },
    );
    expect(out).toEqual({
      patch: { interviewMode: null, interviewAddress: null, interviewAt: null },
      changed: true,
    });
  });
});
