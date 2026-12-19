import { Controller, Get, Header, UseGuards } from "@nestjs/common";
import { AdminAuthGuard, CurrentAdmin, type AuthenticatedAdmin } from "../admin-auth.guard";
import { AdminRolesGuard, RequireAdminRole } from "../admin-roles.guard";
import { AdminScoped } from "../admin-scope.decorator";
import type {
  AdminCandidatesSummary,
  AdminCompaniesSummary,
  AdminStudentsSummary,
} from "./admin-directory-summary.dto";
import { AdminDirectorySummaryService } from "./admin-directory-summary.service";

/**
 * Counts-only directory summaries for the admin Directory pages and dashboard cards.
 * Each route carries the same capability as its owning list route.
 */
@Controller("admin/directory")
@UseGuards(AdminAuthGuard, AdminRolesGuard)
export class AdminDirectorySummaryController {
  constructor(private readonly service: AdminDirectorySummaryService) {}

  @Get("companies/summary")
  @Header("Cache-Control", "no-store")
  @RequireAdminRole("read_entities")
  @AdminScoped("directory")
  companies(@CurrentAdmin() admin: AuthenticatedAdmin): Promise<AdminCompaniesSummary> {
    return this.service.companies(admin);
  }

  @Get("candidates/summary")
  @Header("Cache-Control", "no-store")
  @RequireAdminRole("read_candidates")
  candidates(): Promise<AdminCandidatesSummary> {
    return this.service.candidates();
  }

  @Get("students/summary")
  @Header("Cache-Control", "no-store")
  @RequireAdminRole("manage_student_visibility")
  students(): Promise<AdminStudentsSummary> {
    return this.service.students();
  }
}
