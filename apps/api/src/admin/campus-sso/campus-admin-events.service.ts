import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { z } from "zod";
import type { AdminCampusLink, Database } from "@badabhai/db";
import type { RequestContext } from "../../common/request-context";
import { EventsService } from "../../events/events.service";
import { AdminRepository } from "../admin.repository";
import { AdminScopeRepository } from "../admin-scope.repository";
import { ADMIN_ACTION_CODES, type AdminActionCode } from "../admin-action-codes";
import { emitCampusDrivenAdminAction } from "../admin-account-event";
import { AdminCampusLinkRepository } from "./admin-campus-link.repository";
import { CAMPUS_ROLE_TO_ADMIN_ROLE, CampusAdminRoleSchema } from "./campus-sso.contract";

/** `PUT /internal/campus/v1/admin-events` — one Campus admin fact (ADR-0074 §6). */
export const CampusAdminEventSchema = z
  .object({
    event_id: z.string().uuid(),
    event_name: z.enum(["admin.deactivated", "admin.role_changed", "admin.reactivated"]),
    sub: z.string().uuid(),
    campus_role: CampusAdminRoleSchema.optional(),
    occurred_at: z.string().datetime({ offset: true }),
  })
  .strict()
  .refine((e) => e.event_name !== "admin.role_changed" || e.campus_role !== undefined, {
    message: "campus_role is required for admin.role_changed",
    path: ["campus_role"],
  })
  // A fact dated in the future would set `campus_synced_at` ahead and make every later fact
  // `stale` (re-review should-fix 1). Five minutes of clock difference is allowed.
  .refine((e) => Date.parse(e.occurred_at) <= Date.now() + 5 * 60_000, {
    message: "occurred_at is in the future",
    path: ["occurred_at"],
  });
export type CampusAdminEvent = z.infer<typeof CampusAdminEventSchema>;

export type CampusAdminEventResult = "applied" | "stale" | "unknown_admin";

/**
 * #3240 / ADR-0074 §6 — apply what Campus says about one of its admins. Runs whatever
 * CAMPUS_ADMIN_SSO_ENABLED says: a deactivation must always land.
 *
 * ORDERED, IDEMPOTENT: a fact is applied only when newer than the last one applied to that link
 * (`campus_synced_at`); a deactivation also wins a tie. Repeats and out-of-order deliveries are
 * `stale` and change nothing.
 *
 * | event          | campus-owned admin                                   | badabhai-owned admin       |
 * |----------------|------------------------------------------------------|----------------------------|
 * | deactivated    | active → suspended (pending stays pending), flag, epoch+1 | flag, epoch+1         |
 * | role_changed   | role = map(campus_role), epoch+1                     | record campus_role, epoch+1|
 * | reactivated    | flag cleared; suspended → active only if approved and | flag cleared              |
 * |                | BadaBhai never suspended it                          |                            |
 *
 * Sessions re-read the admin row and the link on every request, so an applied event takes effect
 * on the admin's next request. A database error other than "table missing" is a 503 so Campus
 * retries; nothing is half-applied (one transaction).
 */
@Injectable()
export class CampusAdminEventsService {
  private readonly logger = new Logger(CampusAdminEventsService.name);

  constructor(
    private readonly admins: AdminRepository,
    private readonly links: AdminCampusLinkRepository,
    private readonly events: EventsService,
    private readonly scopes: AdminScopeRepository,
  ) {}

  async apply(event: CampusAdminEvent, ctx: RequestContext): Promise<CampusAdminEventResult> {
    try {
      const link = await this.links.findByCampusAdminId(event.sub);
      if (!link) return "unknown_admin";
      const occurredAt = new Date(event.occurred_at);
      const applied = await this.admins.withTransaction((tx) =>
        this.applyInTx(link, event, occurredAt, ctx, tx),
      );
      return applied ? "applied" : "stale";
    } catch (err) {
      this.logger.error(
        `campus admin event not applied (event=${event.event_id} name=${event.event_name}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      throw new ServiceUnavailableException({ code: "RETRY_LATER" });
    }
  }

  private async applyInTx(
    link: AdminCampusLink,
    event: CampusAdminEvent,
    occurredAt: Date,
    ctx: RequestContext,
    tx: Database,
  ): Promise<boolean> {
    const campusOwned = link.roleSource === "campus";
    const emit = (actionCode: AdminActionCode) =>
      emitCampusDrivenAdminAction(this.events, {
        targetAdminId: link.adminId,
        actionCode,
        ctx,
        tx,
      });

    switch (event.event_name) {
      case "admin.deactivated": {
        const updated = await this.links.applyFact(
          link.adminId,
          { campusDeactivated: true, bumpSessionEpoch: true, occurredAt, winsTies: true },
          tx,
        );
        if (!updated) return false;
        // N4: a pending admin stays pending (the flag blocks it), so a later reactivation can still
        // reach the approval step; an active one is suspended.
        if (
          campusOwned &&
          (await this.admins.transitionStatus(link.adminId, "active", "suspended", tx))
        ) {
          await emit(ADMIN_ACTION_CODES.admin_suspended_by_campus);
        } else {
          await emit(ADMIN_ACTION_CODES.admin_campus_sessions_ended);
        }
        return true;
      }
      case "admin.role_changed": {
        const campusRole = event.campus_role!;
        const updated = await this.links.applyFact(
          link.adminId,
          { campusRole, bumpSessionEpoch: true, occurredAt },
          tx,
        );
        if (!updated) return false;
        if (campusOwned) {
          // Owner ruling (S4): a Campus promotion applies automatically, never above ops_admin.
          // The epoch bump above means the admin signs in again and passes two-step for the new
          // role (B6).
          await this.admins.updateRole(link.adminId, CAMPUS_ROLE_TO_ADMIN_ROLE[campusRole], tx);
          // #3242 — leaving Job Admin drops the row scope (an old assignment list never revives
          // when the person becomes a Job Admin again; a new snapshot is needed).
          if (campusRole !== "admin") {
            await this.scopes.clearScopeInTx(link.adminId, tx);
          }
          await emit(ADMIN_ACTION_CODES.admin_role_synced_from_campus);
        } else {
          await emit(ADMIN_ACTION_CODES.admin_campus_sessions_ended);
        }
        return true;
      }
      case "admin.reactivated": {
        const updated = await this.links.applyFact(
          link.adminId,
          { campusDeactivated: false, occurredAt },
          tx,
        );
        if (!updated) return false;
        if (
          campusOwned &&
          updated.approvedAt !== null &&
          updated.badabhaiSuspendedAt === null &&
          (await this.admins.transitionStatus(link.adminId, "suspended", "active", tx))
        ) {
          await emit(ADMIN_ACTION_CODES.admin_reactivated_by_campus);
        }
        return true;
      }
    }
  }
}
