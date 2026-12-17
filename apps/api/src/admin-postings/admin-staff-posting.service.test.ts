import { describe, expect, it, vi } from "vitest";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import type { Database } from "@badabhai/db";
import type { RequestContext } from "../common/request-context";
import type { EventsService } from "../events/events.service";
import type { JobPostingsService } from "../job-postings/job-postings.service";
import type { AdminPostingsRepository } from "./admin-postings.repository";
import { StaffPostingCreateSchema, StaffPostingPublishSchema } from "./admin-staff-posting.dto";
import { AdminStaffPostingService } from "./admin-staff-posting.service";
import type { StaffPublishNoticeMailer } from "./staff-publish-notice.mailer";

/** #3117 — staff create a DRAFT in a company's account; the company publishes it (owner choice (a)). */

const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const COMPANY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const POSTING = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CTX = { correlationId: "c", requestId: "r" } as RequestContext;
const VENUE = "Plot 23, Sector 58, Faridabad";

const body = (extra: object = {}) =>
  StaffPostingCreateSchema.parse({
    company_id: COMPANY,
    org_label: "Sharma Precision Works",
    role_title: "CNC Operator",
    vacancies: 3,
    reason_code: "other",
    reason_text: "Company asked us on the phone to post it",
    ...extra,
  });

function build(status: "active" | "pending" | "suspended" | "archived" | null) {
  const tx = {} as Database;
  const repo = {
    payerStatus: vi.fn(async () => status),
    findPosting: vi.fn(
      async (): Promise<{ id: string; payerId: string | null; roleTitle: string } | undefined> => ({
        id: POSTING,
        payerId: COMPANY,
        roleTitle: "CNC Operator",
      }),
    ),
    withTransaction: vi.fn(async (work: (t: Database) => Promise<unknown>) => work(tx)),
    writeAudit: vi.fn(async () => undefined),
  };
  const jobPostings = {
    createDraftForStaff: vi.fn(async () => ({ id: POSTING })),
    publishStaffDraft: vi.fn(async () => ({ id: POSTING, status: "open" })),
  };
  const events = { emit: vi.fn(async () => undefined) };
  const notice = { notify: vi.fn(async () => undefined) };
  const service = new AdminStaffPostingService(
    jobPostings as unknown as JobPostingsService,
    repo as unknown as AdminPostingsRepository,
    events as unknown as EventsService,
    notice as unknown as StaffPublishNoticeMailer,
  );
  return { service, repo, jobPostings, events, notice };
}

const PUBLISH = { reason_code: "other" as const, reason_text: "Company asked us to put it live today" };

describe("StaffPostingCreateSchema", () => {
  it("is the company form's body plus the company, the interview and a reason", () => {
    const parsed = body({ interview_mode: "walk_in", interview_address: VENUE });
    expect(parsed).toMatchObject({ company_id: COMPANY, interview_mode: "walk_in" });
  });

  it("refuses a missing reason, a venue for a remote interview, and a clear (nothing to clear)", () => {
    expect(
      StaffPostingCreateSchema.safeParse({
        company_id: COMPANY,
        org_label: "X Co",
        role_title: "Fitter",
        vacancies: 1,
      }).success,
    ).toBe(false);
    expect(() => body({ interview_mode: "remote", interview_address: VENUE })).toThrow();
    expect(body({ clear_interview: true })).not.toHaveProperty("clear_interview");
  });
});

describe("AdminStaffPostingService.create", () => {
  it("creates a staff-posted draft for the company with the interview, audits the reason, answers draft", async () => {
    const { service, repo, jobPostings, events } = build("active");
    const out = await service.create(
      ADMIN,
      body({ interview_mode: "campus_drive", interview_address: VENUE }),
      CTX,
    );
    expect(out).toEqual({ posting_id: POSTING, company_id: COMPANY, status: "draft" });
    const [companyId, fields, staff] = jobPostings.createDraftForStaff.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
      { adminId: string; interview: Record<string, unknown> },
    ];
    expect(companyId).toBe(COMPANY);
    expect(staff).toEqual({
      adminId: ADMIN,
      interview: { interviewMode: "campus_drive", interviewAddress: VENUE },
    });
    // The job body carries no admin-only keys: the company form's create sees only its own fields.
    for (const key of ["company_id", "reason_code", "reason_text", "interview_mode", "interview_address"]) {
      expect(fields).not.toHaveProperty(key);
    }
    const audit = (repo.writeAudit.mock.calls[0] as unknown[])[1] as {
      action: string;
      metadata: Record<string, unknown>;
    };
    expect(audit.action).toBe("posting_created_for_company");
    expect(audit.metadata).toMatchObject({ company_id: COMPANY, status: "draft" });
    expect(JSON.stringify(audit.metadata)).not.toContain(VENUE);
    expect(events.emit).toHaveBeenCalledTimes(1);
  });

  it("a pending company (not yet verified) can be posted for", async () => {
    const { service, jobPostings } = build("pending");
    await service.create(ADMIN, body(), CTX);
    expect(jobPostings.createDraftForStaff).toHaveBeenCalled();
  });

  it("no such company, or a suspended or archived one, is not found and nothing is created", async () => {
    for (const status of [null, "suspended", "archived"] as const) {
      const { service, jobPostings, repo } = build(status);
      await expect(service.create(ADMIN, body(), CTX)).rejects.toBeInstanceOf(NotFoundException);
      expect(jobPostings.createDraftForStaff).not.toHaveBeenCalled();
      expect(repo.writeAudit).not.toHaveBeenCalled();
    }
  });

  it("a venue with no in-person interview is a 400 before anything is created", async () => {
    const { service, jobPostings } = build("active");
    await expect(service.create(ADMIN, body({ interview_address: VENUE }), CTX)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(jobPostings.createDraftForStaff).not.toHaveBeenCalled();
  });
});

describe("StaffPostingPublishSchema (#3266)", () => {
  it("takes a reason only, and refuses anything else (no job fields, no company id)", () => {
    expect(StaffPostingPublishSchema.safeParse(PUBLISH).success).toBe(true);
    expect(StaffPostingPublishSchema.safeParse({}).success).toBe(false);
    expect(StaffPostingPublishSchema.safeParse({ ...PUBLISH, company_id: COMPANY }).success).toBe(false);
    expect(StaffPostingPublishSchema.safeParse({ ...PUBLISH, role_title: "Fitter" }).success).toBe(false);
  });
});

describe("AdminStaffPostingService.publish (#3266, owner ruling 16 Dec 2026)", () => {
  it("publishes the staff draft, audits the reason, emits the admin action, then emails the company", async () => {
    const { service, repo, jobPostings, events, notice } = build("pending");
    const out = await service.publish(ADMIN, POSTING, PUBLISH, CTX);
    expect(out).toEqual({ posting_id: POSTING, company_id: COMPANY, status: "open" });
    expect(jobPostings.publishStaffDraft).toHaveBeenCalledWith(POSTING, ADMIN, CTX);
    const audit = (repo.writeAudit.mock.calls[0] as unknown[])[1] as {
      action: string;
      entityId: string;
      reasonText: string;
      metadata: Record<string, unknown>;
    };
    expect(audit).toMatchObject({
      action: "posting_published_for_company",
      entityId: POSTING,
      reasonText: PUBLISH.reason_text,
      metadata: { company_id: COMPANY, previous_status: "draft", status: "open" },
    });
    const [emitted] = events.emit.mock.calls[0] as unknown as [
      { event_name: string; payload: Record<string, unknown> },
    ];
    expect(emitted.event_name).toBe("admin.action_performed");
    expect(emitted.payload).toMatchObject({ action_code: "posting_published_for_company", target_id: POSTING });
    expect(notice.notify).toHaveBeenCalledWith(COMPANY, POSTING, "CNC Operator");
    // The email goes only after the publish and its audit committed.
    expect(repo.withTransaction.mock.invocationCallOrder[0]!).toBeLessThan(
      notice.notify.mock.invocationCallOrder[0]!,
    );
  });

  it("no such posting, a posting with no company, or a barred company: not found, nothing published", async () => {
    const cases = [
      (b: ReturnType<typeof build>) => b.repo.findPosting.mockResolvedValue(undefined),
      (b: ReturnType<typeof build>) =>
        b.repo.findPosting.mockResolvedValue({ id: POSTING, payerId: null, roleTitle: "X" }),
    ];
    for (const arrange of cases) {
      const b = build("active");
      arrange(b);
      await expect(b.service.publish(ADMIN, POSTING, PUBLISH, CTX)).rejects.toBeInstanceOf(NotFoundException);
      expect(b.jobPostings.publishStaffDraft).not.toHaveBeenCalled();
    }
    for (const status of [null, "suspended", "archived"] as const) {
      const b = build(status);
      await expect(b.service.publish(ADMIN, POSTING, PUBLISH, CTX)).rejects.toBeInstanceOf(NotFoundException);
      expect(b.jobPostings.publishStaffDraft).not.toHaveBeenCalled();
      expect(b.notice.notify).not.toHaveBeenCalled();
    }
  });

  it("a refused publish (not a staff draft) writes no audit and sends no email", async () => {
    const b = build("active");
    b.jobPostings.publishStaffDraft.mockRejectedValue(new ConflictException("not a staff draft"));
    await expect(b.service.publish(ADMIN, POSTING, PUBLISH, CTX)).rejects.toBeInstanceOf(ConflictException);
    expect(b.repo.writeAudit).not.toHaveBeenCalled();
    expect(b.events.emit).not.toHaveBeenCalled();
    expect(b.notice.notify).not.toHaveBeenCalled();
  });
});
