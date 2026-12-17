import { Injectable, NotFoundException } from "@nestjs/common";
import type { PayloadInputOf } from "@badabhai/event-schema";
import type { RequestContext } from "../common/request-context";
import { EventsService } from "../events/events.service";
import { ADMIN_ACTION_CODES } from "../admin/admin-action-codes";
import { JobPostingsService, prepareInterviewUpdate } from "../job-postings/job-postings.service";
import { isBarredPayerStatus } from "../payers/payer-barred-status";
import { AdminPostingsRepository } from "./admin-postings.repository";
import type {
  StaffPostingCreateDto,
  StaffPostingCreated,
  StaffPostingPublishDto,
  StaffPostingPublished,
} from "./admin-staff-posting.dto";
import { StaffPublishNoticeMailer } from "./staff-publish-notice.mailer";

/**
 * #3117 (switch-over phase 3) — staff create a job on a company's behalf, as a DRAFT the company
 * publishes (owner choice (a), 3 Dec 2026). The company's normal publish then runs, with any paid
 * posting choice, so this route takes no payment and opens nothing to workers or students. A job in
 * a trade RVM trains then waits in the admin's to-decide list like any company job.
 *
 * Refused as not found: no such company, or one that is suspended or archived. Every create writes
 * the admin's reason to `audit_logs` and emits `admin.action_performed`.
 *
 * #3266 (owner ruling 16 Dec 2026) — an ops admin may also PUBLISH that draft for the company
 * ({@link publish}); the company is told by email. Still no payment: the publish records no posting
 * choice.
 */
@Injectable()
export class AdminStaffPostingService {
  constructor(
    private readonly jobPostings: JobPostingsService,
    private readonly repo: AdminPostingsRepository,
    private readonly events: EventsService,
    private readonly notice: StaffPublishNoticeMailer,
  ) {}

  async create(
    adminId: string,
    dto: StaffPostingCreateDto,
    ctx: RequestContext,
  ): Promise<StaffPostingCreated> {
    const status = await this.repo.payerStatus(dto.company_id);
    if (status === null || isBarredPayerStatus(status)) {
      throw new NotFoundException("Company not found");
    }
    // A new job has no stored interview: judged against an empty one.
    const interview = prepareInterviewUpdate(
      { interview_mode: null, interview_address: null, interview_at: null },
      dto,
    );
    const {
      company_id: companyId,
      reason_code: reasonCode,
      reason_text: reasonText,
      interview_mode: _mode,
      interview_address: _address,
      interview_at: _at,
      ...jobFields
    } = dto;
    const posting = await this.jobPostings.createDraftForStaff(
      companyId,
      jobFields,
      { adminId, interview: interview.patch },
      ctx,
    );

    const action = ADMIN_ACTION_CODES.posting_created_for_company;
    await this.repo.withTransaction(async (tx) => {
      await this.repo.writeAudit(tx, {
        adminId,
        action,
        entityType: "job_posting",
        entityId: posting.id,
        reasonCode,
        reasonText,
        metadata: {
          company_id: companyId,
          status: "draft",
          interview_mode: interview.patch.interviewMode ?? null,
        },
      });
      const performed: PayloadInputOf<"admin.action_performed"> = {
        admin_id: adminId,
        action_code: action,
        target_type: "job_posting",
        target_id: posting.id,
      };
      await this.events.emit({
        event_name: "admin.action_performed",
        actor: { actor_type: "admin", actor_id: adminId },
        subject: { subject_type: "job_posting", subject_id: posting.id },
        payload: performed,
        correlationId: ctx.correlationId,
        requestId: ctx.requestId,
        idempotencyKey: `admin_action:${action}:${adminId}:${posting.id}:${ctx.requestId}`,
        tx,
      });
    });
    return { posting_id: posting.id, company_id: companyId, status: "draft" };
  }

  /**
   * #3266 (owner ruling 16 Dec 2026) — publish a draft staff created for the company, instead of
   * leaving it for the company. The publish itself is the company's own
   * (`JobPostingsService.publishStaffDraft`); this adds the admin's audit row and
   * `admin.action_performed`, then tells the company by email (best effort, after the commit).
   *
   * Refused as not found: no such posting, or a company that is suspended or archived. A posting
   * that is not a staff draft is a 409 (from the publish).
   */
  async publish(
    adminId: string,
    postingId: string,
    dto: StaffPostingPublishDto,
    ctx: RequestContext,
  ): Promise<StaffPostingPublished> {
    const found = await this.repo.findPosting(postingId);
    const companyId = found?.payerId ?? null;
    if (!found || companyId === null) throw new NotFoundException("Job posting not found");
    const status = await this.repo.payerStatus(companyId);
    if (status === null || isBarredPayerStatus(status)) {
      throw new NotFoundException("Job posting not found");
    }
    await this.jobPostings.publishStaffDraft(postingId, adminId, ctx);

    const action = ADMIN_ACTION_CODES.posting_published_for_company;
    await this.repo.withTransaction(async (tx) => {
      await this.repo.writeAudit(tx, {
        adminId,
        action,
        entityType: "job_posting",
        entityId: postingId,
        reasonCode: dto.reason_code,
        reasonText: dto.reason_text,
        metadata: { company_id: companyId, previous_status: "draft", status: "open" },
      });
      const performed: PayloadInputOf<"admin.action_performed"> = {
        admin_id: adminId,
        action_code: action,
        target_type: "job_posting",
        target_id: postingId,
      };
      await this.events.emit({
        event_name: "admin.action_performed",
        actor: { actor_type: "admin", actor_id: adminId },
        subject: { subject_type: "job_posting", subject_id: postingId },
        payload: performed,
        correlationId: ctx.correlationId,
        requestId: ctx.requestId,
        idempotencyKey: `admin_action:${action}:${adminId}:${postingId}:${ctx.requestId}`,
        tx,
      });
    });
    await this.notice.notify(companyId, postingId, found.roleTitle);
    return { posting_id: postingId, company_id: companyId, status: "open" };
  }
}
