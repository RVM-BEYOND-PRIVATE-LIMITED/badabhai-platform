import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { z } from "zod";
import { auditLogs, type Database } from "@badabhai/db";
import type { RequestContext } from "../../common/request-context";
import { EventsService } from "../../events/events.service";
import { AdminRepository } from "../admin.repository";
import { ADMIN_ACTION_CODES } from "../admin-action-codes";
import { emitCampusDrivenAdminAction } from "../admin-account-event";
import { AdminScopeRepository } from "../admin-scope.repository";
import { AdminCampusLinkRepository } from "./admin-campus-link.repository";

const MAX_SCOPE_TARGETS = 1000;

/**
 * `PUT /internal/campus/v1/admin-scopes` — one full assignment snapshot for a Campus Job Admin
 * (#3242 / ADR-0075). Full replacement, newest `occurred_at` wins, stale ignored. `company_ids`
 * are BadaBhai company root payer ids; `job_posting_ids` are `job_postings.id`. Unknown/deleted
 * targets are dropped and counted, never stored. No PII: opaque ids and a timestamp only.
 */
export const CampusAdminScopeSnapshotSchema = z
  .object({
    event_id: z.string().uuid(),
    sub: z.string().uuid(),
    company_ids: z.array(z.string().uuid()).max(MAX_SCOPE_TARGETS),
    job_posting_ids: z.array(z.string().uuid()).max(MAX_SCOPE_TARGETS),
    occurred_at: z.string().datetime({ offset: true }),
  })
  .strict()
  .refine((e) => Date.parse(e.occurred_at) <= Date.now() + 5 * 60_000, {
    message: "occurred_at is in the future",
    path: ["occurred_at"],
  });
export type CampusAdminScopeSnapshot = z.infer<typeof CampusAdminScopeSnapshotSchema>;

export type CampusAdminScopeResult = "applied" | "stale" | "unknown_admin";

@Injectable()
export class CampusAdminScopesService {
  private readonly logger = new Logger(CampusAdminScopesService.name);

  constructor(
    private readonly admins: AdminRepository,
    private readonly links: AdminCampusLinkRepository,
    private readonly scopes: AdminScopeRepository,
    private readonly events: EventsService,
  ) {}

  async apply(
    snapshot: CampusAdminScopeSnapshot,
    ctx: RequestContext,
  ): Promise<CampusAdminScopeResult> {
    try {
      const link = await this.links.findByCampusAdminId(snapshot.sub);
      // Owner ruling S4: only a Campus-OWNED admin can be scoped (a BadaBhai-owned linked admin
      // per C3 stays `all`). Store the snapshot for any Campus-owned link: the resolver applies it
      // only while `campus_role = admin`, so a snapshot arriving either side of the
      // `admin.role_changed` event is never lost to ordering.
      if (!link || link.roleSource !== "campus") {
        return "unknown_admin";
      }
      const occurredAt = new Date(snapshot.occurred_at);
      const companyIds = [...new Set(snapshot.company_ids)];
      const jobIds = [...new Set(snapshot.job_posting_ids)];

      const result = await this.admins.withTransaction(async (tx) => {
        const applied = await this.scopes.replaceSnapshotInTx(
          {
            adminId: link.adminId,
            mode: "assigned",
            source: "campus",
            companyIds,
            jobIds,
            occurredAt,
          },
          tx,
        );
        if (applied.result !== "applied") return applied;
        await this.writeAudit(tx, link.adminId, snapshot, applied, occurredAt);
        await emitCampusDrivenAdminAction(this.events, {
          targetAdminId: link.adminId,
          actionCode: ADMIN_ACTION_CODES.admin_scope_synced,
          ctx,
          tx,
        });
        return applied;
      });
      return result.result;
    } catch (err) {
      this.logger.error(
        `campus admin scope snapshot not applied (event=${snapshot.event_id}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      throw new ServiceUnavailableException({ code: "RETRY_LATER" });
    }
  }

  private async writeAudit(
    tx: Database,
    adminId: string,
    snapshot: CampusAdminScopeSnapshot,
    applied: {
      appliedCompanies: string[];
      appliedJobs: string[];
      ignoredCompanies: number;
      ignoredJobs: number;
    },
    occurredAt: Date,
  ): Promise<void> {
    await tx.insert(auditLogs).values({
      actorType: "campus_service",
      actorId: null,
      action: "admin_scope_synced",
      entityType: "admin_user",
      entityId: adminId,
      metadata: {
        event_id: snapshot.event_id,
        occurred_at: occurredAt.toISOString(),
        source: "campus",
        applied_company_count: applied.appliedCompanies.length,
        applied_job_count: applied.appliedJobs.length,
        ignored_company_count: applied.ignoredCompanies,
        ignored_job_count: applied.ignoredJobs,
      },
    });
  }
}
