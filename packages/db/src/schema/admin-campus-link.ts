import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { adminUsers } from "./ops";

/** Who owns a linked admin's role and status (ADR-0074 §4). */
export const ADMIN_CAMPUS_ROLE_SOURCES = ["badabhai", "campus"] as const;
export type AdminCampusRoleSource = (typeof ADMIN_CAMPUS_ROLE_SOURCES)[number];

/** The Campus admin roles that may sign in to BadaBhai (bot_readonly never does). */
export const CAMPUS_ADMIN_ROLES = ["super_admin", "admin", "finance_admin"] as const;
export type CampusAdminRole = (typeof CAMPUS_ADMIN_ROLES)[number];

/**
 * #3240 / ADR-0074: one row per BadaBhai admin linked to a Campus (jobs.rvmcad.org) admin for
 * single sign-on (migration 0208).
 *
 * A NEW TABLE, NOT COLUMNS ON `admin_users`. Code deploys before the owner applies a migration,
 * and `admin_users` is read with every schema column on every admin request: a new column would
 * fail every admin sign-in until applied. Every reader of this table treats "relation does not
 * exist" as "no links" (nothing can be linked before the table exists).
 *
 * `role_source`:
 *   - `campus`: created by a Campus sign-in. Campus owns the role (mapped, never super_admin) and
 *     the active/deactivated state; a BadaBhai super_admin approves the person once (`approved_at`).
 *     The local sign-in doors refuse the account.
 *   - `badabhai`: an existing BadaBhai admin who linked from the Account page. BadaBhai owns role
 *     and status; Campus facts only end the Campus sign-in sessions (`session_epoch`).
 *
 * No PII here: the email and name stay on `admin_users` (encrypted). `campus_admin_id` is Campus's
 * opaque `admins.id` (a UUID Campus never reuses). RLS forced, every role revoked.
 */
export const adminCampusLinks = pgTable(
  "admin_campus_links",
  {
    adminId: uuid("admin_id")
      .primaryKey()
      .references(() => adminUsers.id, { onDelete: "cascade" }),
    campusAdminId: uuid("campus_admin_id").notNull(),
    roleSource: text("role_source").$type<AdminCampusRoleSource>().notNull(),
    // The Campus role last seen (sign-in claim or event); a code, not PII.
    campusRole: text("campus_role").$type<CampusAdminRole>().notNull(),
    // R2: a Campus-created admin starts `pending`; a BadaBhai super_admin approves once.
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedBy: uuid("approved_by").references(() => adminUsers.id, { onDelete: "set null" }),
    // Campus currently says this admin is deactivated.
    campusDeactivated: boolean("campus_deactivated").notNull().default(false),
    // A BadaBhai super_admin suspended this admin. STICKY: no Campus event or sign-in ever clears
    // it or reactivates the admin (security review B5). Set even when admin_users was already
    // suspended by Campus, which is exactly the case where a later Campus reactivation would undo it.
    badabhaiSuspendedAt: timestamp("badabhai_suspended_at", { withTimezone: true }),
    badabhaiSuspendedBy: uuid("badabhai_suspended_by").references(() => adminUsers.id, {
      onDelete: "set null",
    }),
    // Campus's clock of the last fact applied (sign-in `iat` or event `occurred_at`): an older fact
    // is stale and ignored, so repeats and out-of-order deliveries are harmless.
    campusSyncedAt: timestamp("campus_synced_at", { withTimezone: true }).notNull(),
    // Every Campus sign-in session carries the epoch it was minted at; bumping it ends them all.
    sessionEpoch: integer("session_epoch").notNull().default(0),
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("admin_campus_links_campus_admin_uq").on(t.campusAdminId),
    check(
      "admin_campus_links_role_source_chk",
      sql`${t.roleSource} IN ('badabhai', 'campus')`,
    ),
    check(
      "admin_campus_links_campus_role_chk",
      sql`${t.campusRole} IN ('super_admin', 'admin', 'finance_admin')`,
    ),
    check("admin_campus_links_epoch_chk", sql`${t.sessionEpoch} >= 0`),
  ],
).enableRLS();

export type AdminCampusLink = typeof adminCampusLinks.$inferSelect;
export type NewAdminCampusLink = typeof adminCampusLinks.$inferInsert;
