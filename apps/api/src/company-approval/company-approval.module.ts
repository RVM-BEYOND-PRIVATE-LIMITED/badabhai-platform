import { Global, Module } from "@nestjs/common";
import { CompanyApprovalRepository } from "./company-approval.repository";
import { CompanyApprovalService } from "./company-approval.service";

/**
 * #3285 — a company's admin approval gates its jobs. @Global because every publish path (company
 * postings, agency jobs, admin posting control, Managed Hiring) and every worker and student read
 * (feed, match feed, apply, Campus) asks the one service. DATABASE, SERVER_CONFIG and EventsService
 * come from global modules.
 */
@Global()
@Module({
  providers: [CompanyApprovalRepository, CompanyApprovalService],
  exports: [CompanyApprovalService],
})
export class CompanyApprovalModule {}
