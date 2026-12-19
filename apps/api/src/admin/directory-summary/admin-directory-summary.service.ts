import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { sqlStateOf } from "../../common/db-error";
import { StudentVisibilityService } from "../../student-move/student-visibility.service";
import type { AuthenticatedAdmin } from "../admin-auth.guard";
import { adminDataScopeOf } from "../admin-data-scope";
import type {
  AdminCandidatesSummary,
  AdminCompaniesSummary,
  AdminStudentsSummary,
} from "./admin-directory-summary.dto";
import { AdminDirectorySummaryRepository } from "./admin-directory-summary.repository";

const PG_UNDEFINED_TABLE = "42P01";

/** Counts-only summary reads for the Directory pages. No identity resolution, no audit spend. */
@Injectable()
export class AdminDirectorySummaryService {
  constructor(
    private readonly repo: AdminDirectorySummaryRepository,
    private readonly studentVisibility: StudentVisibilityService,
  ) {}

  companies(admin?: AuthenticatedAdmin): Promise<AdminCompaniesSummary> {
    const scope = adminDataScopeOf(admin);
    return scope.mode === "assigned"
      ? this.repo.companiesSummary(scope)
      : this.repo.companiesSummary();
  }

  candidates(): Promise<AdminCandidatesSummary> {
    return this.repo.candidatesSummary();
  }

  async students(): Promise<AdminStudentsSummary> {
    this.studentVisibility.assertLive();
    try {
      return await this.repo.studentsSummary();
    } catch (err) {
      if (sqlStateOf(err) === PG_UNDEFINED_TABLE) {
        throw new ServiceUnavailableException("the moved students table is not ready yet");
      }
      throw err;
    }
  }
}
