import { Inject, Injectable } from "@nestjs/common";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  approvedForRvmStudents,
  jobPostings,
  postingCompanyShown,
  workerInstituteLinks,
  type Database,
  type JobPayType,
} from "@badabhai/db";
import { DATABASE } from "../database/database.module";
import {
  hidesUnapproved,
  type CompanyJobsVisibility,
} from "../company-approval/company-jobs-visibility";

/** One Campus-only job as a BadaBhai worker may see it: the greyed card's fields, nothing more. */
export interface RvmCampusJobRow {
  id: string;
  roleTitle: string;
  roleKind: string | null;
  city: string | null;
  state: string | null;
  payMin: number | null;
  payMax: number | null;
  payType: JobPayType | null;
  publishedAt: Date | null;
}

/**
 * #3119 (switch-over phase 4) — Campus-only jobs (audience `rvm_students`) shown to BadaBhai workers
 * as GREYED cards, the course funnel (owner, 3 Dec 2026). The one deliberate exception to "a
 * Campus-only job never reaches a worker path" (ADR-0068 amendment), and DISPLAY ONLY: the apply,
 * unlock, reach and share paths keep `reachesBadaBhaiWorkers()` and stay closed.
 *
 * EXPLICIT PROJECTION. Title, trade, city, state, pay and when it was published. NEVER the company
 * (`org_label`, `payer_id`), the description, the venue or the targeting: the company does not know
 * its job is shown here (owner: no company name).
 *
 * ONLY WHAT STUDENTS CAN SEE: open, not hidden, and approved for RVM students for the content as it
 * is now (`approvedForRvmStudents`), so a job waiting for the admin is not advertised.
 */
@Injectable()
export class RvmCampusJobsRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async listOpen(q: {
    city?: string;
    limit: number;
    /** #3285 — the read service's company-approval option (absent: today's read). */
    visibility?: CompanyJobsVisibility;
  }): Promise<RvmCampusJobRow[]> {
    const filters = [
      eq(jobPostings.audience, "rvm_students"),
      eq(jobPostings.status, "open"),
      isNull(jobPostings.hiddenAt),
      approvedForRvmStudents(),
    ];
    // #3285 — a rejected or suspended company's jobs are not advertised either.
    const companyShown = postingCompanyShown(undefined, hidesUnapproved(q.visibility));
    if (companyShown) filters.push(companyShown);
    if (q.city !== undefined) {
      filters.push(sql`lower(${jobPostings.city}) = lower(${q.city})`);
    }
    return this.db
      .select({
        id: jobPostings.id,
        roleTitle: jobPostings.roleTitle,
        roleKind: jobPostings.roleKind,
        city: jobPostings.city,
        state: jobPostings.state,
        payMin: jobPostings.payMin,
        payMax: jobPostings.payMax,
        payType: jobPostings.payType,
        publishedAt: jobPostings.publishedAt,
      })
      .from(jobPostings)
      .where(and(...filters))
      .orderBy(sql`${jobPostings.publishedAt} DESC NULLS LAST`, jobPostings.id)
      .limit(q.limit);
  }

  /** Is this worker an RVM student (an ACTIVE RVM link)? Then the card says "Apply on Campus". */
  async isRvmStudent(workerId: string): Promise<boolean> {
    const rows = await this.db
      .select({ workerId: workerInstituteLinks.workerId })
      .from(workerInstituteLinks)
      .where(
        and(
          eq(workerInstituteLinks.workerId, workerId),
          eq(workerInstituteLinks.instituteCode, "rvm"),
          eq(workerInstituteLinks.status, "active"),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }
}
