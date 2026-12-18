import { Inject, Injectable, Optional } from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../config/config.module";
import { CompanyApprovalService } from "../company-approval/company-approval.service";
import { RvmCampusJobsRepository } from "./rvm-campus-jobs.repository";
import type {
  RvmCampusJobAction,
  RvmCampusJobsQueryDto,
  RvmCampusJobsResponse,
} from "./rvm-campus-jobs.dto";

export const RVM_CAMPUS_ONLY_MESSAGE =
  "This job is for RVM Campus students only. Take an RVM course to apply for jobs like this.";
export const RVM_STUDENT_MESSAGE = "This job is for RVM Campus students. Apply on RVM Campus.";

/**
 * #3119 (switch-over phase 4) — the greyed "for RVM Campus students only" cards (owner, 3 Dec 2026).
 *
 * A BadaBhai worker sees Campus-only jobs greyed, with "take our course" linking to RVM's website
 * (`RVM_COURSE_URL`). A worker who IS an RVM student (an active RVM link) gets "Apply on Campus"
 * instead, opening `CAMPUS_JOBS_BASE_URL/jobs/badabhai/<posting id>`, which Campus redirects to its
 * copy of the job. Nothing here applies, unlocks or shares: those paths stay closed for these jobs.
 * No event: a list read, like the job detail (ADR-0024 §"Event ruling").
 */
@Injectable()
export class RvmCampusJobsService {
  constructor(
    private readonly repo: RvmCampusJobsRepository,
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    // #3285 — whether a rejected or suspended company's jobs are hidden (@Global module). Optional
    // only so hand-built instances compile (absent: today's read); Nest always injects it.
    @Optional() private readonly companyApproval?: CompanyApprovalService,
  ) {}

  async list(workerId: string, query: RvmCampusJobsQueryDto): Promise<RvmCampusJobsResponse> {
    const [student, rows] = await Promise.all([
      this.repo.isRvmStudent(workerId),
      this.repo.listOpen({
        city: query.city,
        limit: query.limit,
        visibility: this.companyApproval?.jobsVisibility(),
      }),
    ]);
    const campusBase = this.config.CAMPUS_JOBS_BASE_URL.replace(/\/+$/, "");
    return {
      viewer: student ? "rvm_student" : "worker",
      jobs: rows.map((r) => {
        const action: RvmCampusJobAction = student
          ? {
              kind: "apply_on_campus",
              label: "Apply on Campus",
              url: `${campusBase}/jobs/badabhai/${r.id}`,
            }
          : { kind: "take_course", label: "Take our course", url: this.config.RVM_COURSE_URL };
        return {
          id: r.id,
          title: r.roleTitle,
          role_kind: r.roleKind,
          city: r.city,
          state: r.state,
          pay: { min: r.payMin, max: r.payMax, type: r.payType },
          published_at: r.publishedAt?.toISOString() ?? null,
          campus_only: true,
          message: student ? RVM_STUDENT_MESSAGE : RVM_CAMPUS_ONLY_MESSAGE,
          action,
        };
      }),
    };
  }
}
