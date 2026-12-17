import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import { isCompanyApproved } from "@badabhai/db";
import type { CompanyApprovalRefusedAction, PayloadInputOf } from "@badabhai/event-schema";
import type { RequestContext } from "../common/request-context";
import { SERVER_CONFIG } from "../config/config.module";
import { EventsService } from "../events/events.service";
import { indiaDay } from "../campus-drives/campus-drive-dates";
import { CompanyApprovalRepository } from "./company-approval.repository";
import { companyNotApproved, type UnapprovedCompanyStatus } from "./company-not-approved";
import type { CompanyJobsVisibility } from "./company-jobs-visibility";

/** The one config key the gate reads. */
export type CompanyApprovalConfig = Pick<ServerConfig, "COMPANY_APPROVAL_GATE_ENABLED">;

/** Who tried to put the job live: the company login, an admin for the company, or the ops route. */
export interface CompanyApprovalActor {
  actor_type: "payer" | "admin" | "ops";
  actor_id: string;
}

/** One attempt to put a job live, as the gate judges it. */
export interface PublishAttempt {
  /** The company: the org's root payer id (the tenant key the job's `payer_id` carries). */
  payerId: string;
  action: CompanyApprovalRefusedAction;
  /** `job_posting` for a company posting, `job` for an agency job; id null before it exists. */
  target: { type: "job_posting" | "job"; id: string | null };
  actor: CompanyApprovalActor;
}

/**
 * #3285 (owner rulings 17 Dec 2026) — THE ONE DECISION "may this company put a job live?", and the
 * one read of `COMPANY_APPROVAL_GATE_ENABLED`.
 *
 *  - {@link assertMayPublish}: every path that makes a job live calls this before any write. Off:
 *    returns at once, reading nothing (today exactly). On: a company whose approval is not
 *    `verified` (a missing profile row is `pending`) is refused with the 403 `company_not_approved`,
 *    after `payer.publish_refused_unapproved` is emitted.
 *  - {@link jobsVisibility}: the worker and student read services pass this to their
 *    repositories, which put `companyJobsShown(…)` (packages/db) beside `status = 'open'`, so a
 *    `rejected` or `suspended` company's open jobs are hidden — never closed, so approving it again
 *    brings them back.
 *
 * What may publish and what hides are decided in packages/db (`isCompanyApproved`,
 * `HIDDEN_COMPANY_STATUSES`); this service only applies them. Campus posts are not gated (ruling 2).
 */
@Injectable()
export class CompanyApprovalService {
  constructor(
    @Inject(SERVER_CONFIG) private readonly config: CompanyApprovalConfig,
    private readonly repo: CompanyApprovalRepository,
    private readonly events: EventsService,
  ) {}

  /** Is the gate on? Only `true` is on; unset and a missing config object are off. */
  enabled(): boolean {
    return this.config?.COMPANY_APPROVAL_GATE_ENABLED === true;
  }

  /**
   * The option a worker or student read service hands its repository: hide a rejected or suspended
   * company's open jobs while the gate is on.
   */
  jobsVisibility(): CompanyJobsVisibility {
    return { hideUnapprovedCompanies: this.enabled() };
  }

  /**
   * Refuse `attempt` unless the company is approved. Before any write; emits the refusal first, so
   * the event and the 403 always go together. Unknown company (no payer row): 404.
   */
  async assertMayPublish(attempt: PublishAttempt, ctx: RequestContext): Promise<void> {
    if (!this.enabled()) return;
    const company = await this.repo.find(attempt.payerId);
    if (!company) throw new NotFoundException();
    if (isCompanyApproved(company.verificationStatus)) return;
    const status = company.verificationStatus as UnapprovedCompanyStatus;
    const payload: PayloadInputOf<"payer.publish_refused_unapproved"> = {
      payer_id: attempt.payerId,
      company_kind: company.role === "agent" ? "agency" : "employer",
      verification_status: status,
      action: attempt.action,
      target_type: attempt.target.type,
      target_id: attempt.target.id,
    };
    await this.events.emit({
      event_name: "payer.publish_refused_unapproved",
      actor: attempt.actor,
      subject: { subject_type: "payer", subject_id: attempt.payerId },
      payload,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
      // One row per company, action and job per India day: a client looping a refused publish
      // cannot flood the spine (security review L2). The 403 is answered every time.
      idempotencyKey: `payer.publish_refused_unapproved:${attempt.payerId}:${attempt.action}:${
        attempt.target.id ?? "new"
      }:${indiaDay()}`,
    });
    throw companyNotApproved(status);
  }
}
