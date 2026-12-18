import { Inject, Injectable } from "@nestjs/common";
import { eq, sql } from "drizzle-orm";
import {
  companyVerificationStatusSql,
  payers,
  type Database,
  type PayerProfileVerificationStatus,
  type PayerRole,
} from "@badabhai/db";
import { DATABASE } from "../database/database.module";

/** One company's kind and its admin approval, as the gate reads them. */
export interface CompanyApprovalRow {
  role: PayerRole;
  verificationStatus: PayerProfileVerificationStatus;
}

/**
 * #3285 — reads a company's admin approval. Data access only: the decision is
 * `CompanyApprovalService`'s. The state is the one SQL spelling (`companyVerificationStatusSql`,
 * `coalesce(employer, agency, 'pending')`, the admin Companies surface's read), so the gate and the
 * read-time hide can never disagree about a company.
 */
@Injectable()
export class CompanyApprovalRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** The company (the org's root payer id, the tenant key); undefined when there is no such payer. */
  async find(payerId: string): Promise<CompanyApprovalRow | undefined> {
    const [row] = await this.db
      .select({
        role: payers.role,
        // The id as a bound parameter: the fragment probes three tables by it.
        verificationStatus: companyVerificationStatusSql(sql`${payerId}::uuid`).mapWith(String),
      })
      .from(payers)
      .where(eq(payers.id, payerId))
      .limit(1);
    if (!row) return undefined;
    return {
      role: row.role,
      verificationStatus: row.verificationStatus as PayerProfileVerificationStatus,
    };
  }
}
