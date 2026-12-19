import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { adminUsers } from "./ops";
import { payers } from "./payer";
import { jobPostings } from "./job";

/** How an admin's record access is constrained (ADR-0075 §2.1). */
export const ADMIN_SCOPE_MODES = ["all", "assigned"] as const;
export type AdminScopeMode = (typeof ADMIN_SCOPE_MODES)[number];

/** Who owns the scope facts for an admin (ADR-0075 §2.3). */
export const ADMIN_SCOPE_SOURCES = ["campus", "badabhai"] as const;
export type AdminScopeSource = (typeof ADMIN_SCOPE_SOURCES)[number];

/**
 * #3242 / ADR-0075 — per-admin row scoping for Campus Job Admins.
 *
 * `admin_access_scopes`: one header row per admin whose scope has been recorded. `mode = 'all'`
 * is an unscoped admin; `mode = 'assigned'` grants only the rows in `admin_scope_grants`, and an
 * assigned admin with no grant rows sees nothing. A missing header row is read by the scope
 * resolver as `all` for ordinary admins and `assigned` with no grants for a Campus-created Job
 * Admin (`admin_campus_links.role_source = 'campus'`, `campus_role = 'admin'`) — fail closed.
 *
 * `scope_synced_at` is Campus's clock of the last snapshot applied (stale-write ordering). No PII:
 * opaque ids, enums and timestamps only. RLS enabled + forced, every role revoked (migration
 * 0210, hand-written tail); the backend role keeps its bypass, like `admin_campus_links`.
 */
export const adminAccessScopes = pgTable(
  "admin_access_scopes",
  {
    adminId: uuid("admin_id")
      .primaryKey()
      .references(() => adminUsers.id, { onDelete: "cascade" }),
    mode: text("mode").$type<AdminScopeMode>().notNull(),
    source: text("source").$type<AdminScopeSource>().notNull(),
    scopeSyncedAt: timestamp("scope_synced_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("admin_access_scopes_mode_chk", sql`${t.mode} IN ('all', 'assigned')`),
    check("admin_access_scopes_source_chk", sql`${t.source} IN ('campus', 'badabhai')`),
  ],
).enableRLS();

/**
 * #3242 / ADR-0075 — the allow-list of companies and job postings an `assigned` admin may reach.
 *
 * Exactly one target column is set per row. `company_id` is the company ROOT payer id (the tenant
 * anchor `GET /admin/companies/:id` uses); `job_posting_id` is the canonical `job_postings.id`.
 * Deletes cascade, so a deleted company or job narrows the admin's scope rather than leaving a
 * dangling grant. No PII: opaque ids only.
 */
export const adminScopeGrants = pgTable(
  "admin_scope_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminUsers.id, { onDelete: "cascade" }),
    companyId: uuid("company_id").references(() => payers.id, { onDelete: "cascade" }),
    jobPostingId: uuid("job_posting_id").references(() => jobPostings.id, {
      onDelete: "cascade",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("admin_scope_grants_admin_idx").on(t.adminId),
    index("admin_scope_grants_company_idx").on(t.companyId),
    index("admin_scope_grants_job_posting_idx").on(t.jobPostingId),
    uniqueIndex("admin_scope_grants_admin_company_uq")
      .on(t.adminId, t.companyId)
      .where(sql`${t.companyId} IS NOT NULL`),
    uniqueIndex("admin_scope_grants_admin_job_uq")
      .on(t.adminId, t.jobPostingId)
      .where(sql`${t.jobPostingId} IS NOT NULL`),
    check(
      "admin_scope_grants_target_chk",
      sql`(${t.companyId} IS NOT NULL) <> (${t.jobPostingId} IS NOT NULL)`,
    ),
  ],
).enableRLS();

export type AdminAccessScope = typeof adminAccessScopes.$inferSelect;
export type NewAdminAccessScope = typeof adminAccessScopes.$inferInsert;
export type AdminScopeGrant = typeof adminScopeGrants.$inferSelect;
export type NewAdminScopeGrant = typeof adminScopeGrants.$inferInsert;
