import { Inject, Injectable } from "@nestjs/common";
import { and, asc, eq, isNull, lt, lte, sql } from "drizzle-orm";
import {
  type AdminCampusLink,
  type AdminCampusRoleSource,
  type CampusAdminRole,
  type Database,
  adminCampusLinks,
  adminUsers,
} from "@badabhai/db";
import { DATABASE } from "../../database/database.module";
import { sqlStateOf } from "../../common/db-error";

/** Postgres `undefined_table`: migration 0208 not applied yet. */
const PG_UNDEFINED_TABLE = "42P01";

/**
 * Run a read of `admin_campus_links`; "relation does not exist" reads as `fallback`.
 *
 * SAFE, NOT FAIL-OPEN. Before 0208 is applied nobody can be linked, so "no link" is the truth:
 * an unlinked admin keeps every door it had, and a Campus-born session (which needs a link to
 * exist) cannot exist. Every other error is rethrown.
 */
async function orIfNoTable<T>(fallback: T, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (sqlStateOf(err) === PG_UNDEFINED_TABLE) return fallback;
    throw err;
  }
}

export interface NewCampusLinkInput {
  adminId: string;
  campusAdminId: string;
  roleSource: AdminCampusRoleSource;
  campusRole: CampusAdminRole;
  campusSyncedAt: Date;
}

/** A Campus fact (sign-in claims or an event) to apply when it is newer than the last one. */
export interface CampusLinkFact {
  campusRole?: CampusAdminRole;
  campusDeactivated?: boolean;
  bumpSessionEpoch?: boolean;
  occurredAt: Date;
  /**
   * A deactivation WINS a tie: applied when `occurredAt` EQUALS the last applied fact too
   * (security review B4). Everything else needs a strictly newer fact.
   */
  winsTies?: boolean;
}

/** One Campus-created admin awaiting a BadaBhai super_admin's approval (R2). Ids and codes only. */
export interface AwaitingApprovalRow {
  adminId: string;
  campusRole: CampusAdminRole;
  linkedAt: Date;
}

/**
 * `admin_campus_links` (#3240, ADR-0074, migration 0208). The ONLY module that names the table.
 * No PII: ids, role codes, flags, timestamps.
 */
@Injectable()
export class AdminCampusLinkRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async findByAdminId(adminId: string, tx: Database = this.db): Promise<AdminCampusLink | undefined> {
    return orIfNoTable(undefined, async () => {
      const [row] = await tx
        .select()
        .from(adminCampusLinks)
        .where(eq(adminCampusLinks.adminId, adminId))
        .limit(1);
      return row;
    });
  }

  async findByCampusAdminId(
    campusAdminId: string,
    tx: Database = this.db,
  ): Promise<AdminCampusLink | undefined> {
    return orIfNoTable(undefined, async () => {
      const [row] = await tx
        .select()
        .from(adminCampusLinks)
        .where(eq(adminCampusLinks.campusAdminId, campusAdminId))
        .limit(1);
      return row;
    });
  }

  /** True when Campus owns this admin (C7: the local sign-in doors refuse it). */
  async isCampusOwned(adminId: string): Promise<boolean> {
    const link = await this.findByAdminId(adminId);
    return link?.roleSource === "campus";
  }

  /** Insert a link. A unique violation (either side already linked) propagates to the caller. */
  async insert(input: NewCampusLinkInput, tx: Database = this.db): Promise<AdminCampusLink> {
    const [row] = await tx
      .insert(adminCampusLinks)
      .values({
        adminId: input.adminId,
        campusAdminId: input.campusAdminId,
        roleSource: input.roleSource,
        campusRole: input.campusRole,
        campusSyncedAt: input.campusSyncedAt,
      })
      .returning();
    if (!row) throw new Error("admin_campus_links insert returned no row");
    return row;
  }

  /**
   * Apply a Campus fact only when it is NEWER than the last one applied (`campus_synced_at`), in
   * one guarded UPDATE. Returns the updated row, or undefined when the fact is stale (or the link
   * is gone): repeats and out-of-order deliveries change nothing.
   */
  async applyFact(
    adminId: string,
    fact: CampusLinkFact,
    tx: Database = this.db,
  ): Promise<AdminCampusLink | undefined> {
    const [row] = await tx
      .update(adminCampusLinks)
      .set({
        ...(fact.campusRole !== undefined ? { campusRole: fact.campusRole } : {}),
        ...(fact.campusDeactivated !== undefined
          ? { campusDeactivated: fact.campusDeactivated }
          : {}),
        ...(fact.bumpSessionEpoch
          ? { sessionEpoch: sql`${adminCampusLinks.sessionEpoch} + 1` }
          : {}),
        campusSyncedAt: fact.occurredAt,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(adminCampusLinks.adminId, adminId),
          fact.winsTies
            ? lte(adminCampusLinks.campusSyncedAt, fact.occurredAt)
            : lt(adminCampusLinks.campusSyncedAt, fact.occurredAt),
        ),
      )
      .returning();
    return row;
  }

  /** R2: record the approval of a Campus-created admin. Guarded: once, campus-owned only. */
  async markApproved(
    adminId: string,
    approverId: string,
    tx: Database = this.db,
  ): Promise<AdminCampusLink | undefined> {
    const [row] = await tx
      .update(adminCampusLinks)
      .set({ approvedAt: new Date(), approvedBy: approverId, updatedAt: new Date() })
      .where(
        and(
          eq(adminCampusLinks.adminId, adminId),
          eq(adminCampusLinks.roleSource, "campus"),
          isNull(adminCampusLinks.approvedAt),
          eq(adminCampusLinks.campusDeactivated, false),
        ),
      )
      .returning();
    return row;
  }

  /**
   * B5: a BadaBhai super_admin suspended this linked admin. Sticky: nothing Campus sends clears it.
   * Also ends every Campus-born session. Undefined when there is no link or it is already set.
   */
  async markBadabhaiSuspended(
    adminId: string,
    byAdminId: string,
    tx: Database = this.db,
  ): Promise<AdminCampusLink | undefined> {
    // No missing-table fallback: this runs inside a transaction (a 42P01 would abort it), and only
    // after the caller found a link, so the table exists.
    {
      const [row] = await tx
        .update(adminCampusLinks)
        .set({
          badabhaiSuspendedAt: new Date(),
          badabhaiSuspendedBy: byAdminId,
          sessionEpoch: sql`${adminCampusLinks.sessionEpoch} + 1`,
          updatedAt: new Date(),
        })
        .where(and(eq(adminCampusLinks.adminId, adminId), isNull(adminCampusLinks.badabhaiSuspendedAt)))
        .returning();
      return row;
    }
  }

  /**
   * #3243 — an erasure ends every Campus-born session (epoch + 1) and makes the BadaBhai suspension
   * sticky, so the same Campus `sub` is refused for good and no Campus reactivation undoes it
   * (ADR-0074 §4, B5). Unlike {@link markBadabhaiSuspended} the epoch moves even when the link was
   * already BadaBhai-suspended, and the first suspension's time and actor are kept. The row itself
   * stays: it is what refuses that Campus account. Undefined when there is no link.
   */
  async endSessionsForErasure(
    adminId: string,
    byAdminId: string,
    tx: Database = this.db,
  ): Promise<AdminCampusLink | undefined> {
    // No missing-table fallback, as markBadabhaiSuspended: it runs in a transaction, after the
    // caller locked the link (lockCampusOwned).
    const [row] = await tx
      .update(adminCampusLinks)
      .set({
        badabhaiSuspendedAt: sql`coalesce(${adminCampusLinks.badabhaiSuspendedAt}, now())`,
        badabhaiSuspendedBy: sql`coalesce(${adminCampusLinks.badabhaiSuspendedBy}, ${byAdminId}::uuid)`,
        sessionEpoch: sql`${adminCampusLinks.sessionEpoch} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(adminCampusLinks.adminId, adminId), eq(adminCampusLinks.roleSource, "campus")))
      .returning();
    return row;
  }

  /**
   * #3243 — lock a CAMPUS-OWNED admin's link row (`FOR UPDATE`) inside the erasure's transaction,
   * before the erasure touches `admin_users`. Locking the link first is the order the approval and
   * the Campus event receiver already use, so an erasure racing them waits instead of deadlocking.
   * Undefined when the admin has no link, or a BadaBhai-owned one. A missing table is undefined
   * too (nobody is Campus-owned before 0208), read before any write so the transaction is clean.
   */
  async lockCampusOwned(adminId: string, tx: Database): Promise<AdminCampusLink | undefined> {
    return orIfNoTable(undefined, async () => {
      const [row] = await tx
        .select()
        .from(adminCampusLinks)
        .where(and(eq(adminCampusLinks.adminId, adminId), eq(adminCampusLinks.roleSource, "campus")))
        .for("update")
        .limit(1);
      return row;
    });
  }

  /** R4: unlink a BadaBhai-owned admin. Deleting the row ends every Campus-born session it had. */
  async deleteBadabhaiOwned(adminId: string, tx: Database = this.db): Promise<boolean> {
    const rows = await tx
      .delete(adminCampusLinks)
      .where(
        and(eq(adminCampusLinks.adminId, adminId), eq(adminCampusLinks.roleSource, "badabhai")),
      )
      .returning({ adminId: adminCampusLinks.adminId });
    return rows.length > 0;
  }

  /** R2: Campus-created admins still `pending` and never approved, oldest first. */
  async listAwaitingApproval(): Promise<AwaitingApprovalRow[]> {
    return orIfNoTable<AwaitingApprovalRow[]>([], () =>
      this.db
        .select({
          adminId: adminCampusLinks.adminId,
          campusRole: adminCampusLinks.campusRole,
          linkedAt: adminCampusLinks.linkedAt,
        })
        .from(adminCampusLinks)
        .innerJoin(adminUsers, eq(adminUsers.id, adminCampusLinks.adminId))
        .where(
          and(
            eq(adminCampusLinks.roleSource, "campus"),
            isNull(adminCampusLinks.approvedAt),
            eq(adminCampusLinks.campusDeactivated, false),
            eq(adminUsers.status, "pending"),
          ),
        )
        .orderBy(asc(adminCampusLinks.linkedAt))
        .limit(200),
    );
  }
}
