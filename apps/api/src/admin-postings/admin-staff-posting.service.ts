import { Injectable, NotFoundException } from "@nestjs/common";
import type { PayloadInputOf } from "@badabhai/event-schema";
import type { RequestContext } from "../common/request-context";
import { EventsService } from "../events/events.service";
import { ADMIN_ACTION_CODES } from "../admin/admin-action-codes";
import { JobPostingsService, prepareInterviewUpdate } from "../job-postings/job-postings.service";
import { isBarredPayerStatus } from "../payers/payer-barred-status";
import { AdminPostingsRepository } from "./admin-postings.repository";
import type { StaffPostingCreateDto, StaffPostingCreated } from "./admin-staff-posting.dto";

/**
 * #3117 (switch-over phase 3) — staff create a job on a company's behalf, as a DRAFT the company
 * publishes (owner choice (a), 3 Dec 2026). The company's normal publish then runs, with any paid
 * posting choice, so this route takes no payment and opens nothing to workers or students. A job in
 * a trade RVM trains then waits in the admin's to-decide list like any company job.
 *
 * Refused as not found: no such company, or one that is suspended or archived. Every create writes
 * the admin's reason to `audit_logs` and emits `admin.action_performed`.
 */
@Injectable()
export class AdminStaffPostingService {
  constructor(
    private readonly jobPostings: JobPostingsService,
    private readonly repo: AdminPostingsRepository,
    private readonly events: EventsService,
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
}
