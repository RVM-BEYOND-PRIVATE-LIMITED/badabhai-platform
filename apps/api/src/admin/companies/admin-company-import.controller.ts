import { Controller, Get, Header, Inject, Injectable, UseGuards } from "@nestjs/common";
import { and, desc, eq, sql } from "drizzle-orm";
import { companyImportBatches, companyImportRows, type Database } from "@badabhai/db";
import { DATABASE } from "../../database/database.module";
import { AdminAuthGuard } from "../admin-auth.guard";
import { AdminRolesGuard, RequireAdminRole } from "../admin-roles.guard";

/** One captured Campus payment from someone who never registered a company (#3121). */
export interface UnregisteredPayment {
  /** Campus's payment id: look the payer up on Campus by it (BadaBhai stores no contact). */
  payment_source_id: string | null;
  plan_code: string | null;
  paise: number | null;
  captured_at: string | null;
  /** The import batch that listed it, and whether that batch was a test or rehearsal run. */
  batch_id: string;
  batch_is_test: boolean;
  listed_at: string;
}

/**
 * #3121 (switch-over phase 5, answer file 01) — the payments Campus captured from people who never
 * registered a company. The company move LISTS them (ledger reason `payment_never_registered`) and
 * never converts them to credits. Read straight from the move's ledger; nothing else stores them.
 */
@Injectable()
export class AdminCompanyImportRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async unregisteredPayments(): Promise<UnregisteredPayment[]> {
    const rows = await this.db
      .select({
        detail: companyImportRows.detail,
        batchId: companyImportRows.batchId,
        isTest: companyImportBatches.isTest,
        createdAt: companyImportRows.createdAt,
      })
      .from(companyImportRows)
      .innerJoin(companyImportBatches, eq(companyImportBatches.id, companyImportRows.batchId))
      .where(
        and(
          eq(companyImportRows.kind, "balance"),
          eq(companyImportRows.reason, "payment_never_registered"),
          sql`${companyImportBatches.rolledBackAt} IS NULL`,
        ),
      )
      .orderBy(desc(companyImportRows.createdAt));
    return rows.map((r) => {
      const d = (r.detail ?? {}) as Record<string, unknown>;
      return {
        payment_source_id: typeof d.payment_source_id === "string" ? d.payment_source_id : null,
        plan_code: typeof d.plan_code === "string" ? d.plan_code : null,
        paise: typeof d.paise === "number" ? d.paise : null,
        captured_at: typeof d.captured_at === "string" ? d.captured_at : null,
        batch_id: r.batchId,
        batch_is_test: r.isTest,
        listed_at: r.createdAt.toISOString(),
      };
    });
  }
}

/**
 * `GET /admin/company-import/unregistered-payments` — `manage_companies` (super_admin, ops_admin):
 * money owed to people who paid Campus but never registered. Rolled-back batches are left out.
 */
@Controller("admin/company-import")
@UseGuards(AdminAuthGuard, AdminRolesGuard)
export class AdminCompanyImportController {
  constructor(private readonly repo: AdminCompanyImportRepository) {}

  @Get("unregistered-payments")
  @Header("Cache-Control", "no-store")
  @RequireAdminRole("manage_companies")
  async unregisteredPayments(): Promise<{ payments: UnregisteredPayment[]; total_paise: number }> {
    const payments = await this.repo.unregisteredPayments();
    const total = payments.reduce((sum, p) => sum + (p.batch_is_test ? 0 : (p.paise ?? 0)), 0);
    return { payments, total_paise: total };
  }
}
