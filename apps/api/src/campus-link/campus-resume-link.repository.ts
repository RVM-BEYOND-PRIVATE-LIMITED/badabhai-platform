import { Inject, Injectable } from "@nestjs/common";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import {
  instituteApplications,
  jobPostings,
  type Database,
  type JobPostingAudience,
} from "@badabhai/db";
import { DATABASE } from "../database/database.module";

/** What a company's résumé request needs to know about one (worker, posting). */
export interface CampusResumeContext {
  /** The posting's audience, read as a VALUE; the TS twins decide what it means. */
  readonly audience: JobPostingAudience;
  /**
   * The Campus application id (`institute_applications.external_ref`) of the worker's LIVE Campus
   * application on this posting, or null when he has none (never applied there, or withdrew).
   */
  readonly campusApplicationId: string | null;
}

/**
 * #3119 item 5 — the read behind "which résumé the company sees". Reads the posting's audience as
 * a value and the worker's live Campus application on it. Company-side: it never decides what a
 * worker sees (job-visibility.static.test.ts lists this file with its reason).
 */
@Injectable()
export class CampusResumeLinkRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Null when the posting does not exist. */
  async contextFor(workerId: string, jobPostingId: string): Promise<CampusResumeContext | null> {
    const postings = await this.db
      .select({ audience: jobPostings.audience })
      .from(jobPostings)
      .where(eq(jobPostings.id, jobPostingId))
      .limit(1);
    const posting = postings[0];
    if (!posting) return null;

    const applications = await this.db
      .select({ externalRef: instituteApplications.externalRef })
      .from(instituteApplications)
      .where(
        and(
          eq(instituteApplications.workerId, workerId),
          eq(instituteApplications.jobPostingId, jobPostingId),
          isNull(instituteApplications.withdrawnAt),
          isNotNull(instituteApplications.applicationId),
        ),
      )
      .limit(1);
    return {
      audience: posting.audience,
      campusApplicationId: applications[0]?.externalRef ?? null,
    };
  }
}
