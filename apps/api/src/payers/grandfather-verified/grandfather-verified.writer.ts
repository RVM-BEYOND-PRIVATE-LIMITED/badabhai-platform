import type { ServerConfig } from "@badabhai/config";
import type { AdminRole, Database } from "@badabhai/db";
import type { RequestContext } from "../../common/request-context";
import { EventsRepository } from "../../events/events.repository";
import { EventsService } from "../../events/events.service";
import { AdminActionsRepository } from "../../admin/admin-actions.repository";
import type { AuthenticatedAdmin } from "../../admin/admin-auth.guard";
import { AdminCompaniesRepository } from "../../admin/companies/admin-companies.repository";
import { AdminCompaniesService } from "../../admin/companies/admin-companies.service";
import {
  AdminUpdateCompanySchema,
  type AdminUpdateCompanyDto,
} from "../../admin/companies/admin-companies.dto";
import { PayerOrgsRepository } from "../payer-orgs.repository";

/**
 * #3285 ruling 3 — the WRITE of the one-time approval step: the admin PATCH's own path, not a
 * copy. `AdminCompaniesService.updateCompany` with `changes: { verification_status: "verified" }`
 * writes exactly what `PATCH /admin/companies/:id` writes for that change, in one transaction:
 * the profile row (created when missing), an `audit_logs` row carrying the reason,
 * `payer.company_updated` (`changed_fields: ["verification_status"]`), `admin.action_performed`
 * (`company_updated`) and the Campus drive-request re-stamp. Actor = the admin the owner names.
 *
 * The service is built on the APPLY TRANSACTION, so its own transaction is a savepoint inside it
 * and every company commits together or not at all.
 *
 * NO WELCOME CREDITS FROM THIS STEP (open owner question on #3285). The PATCH's post-commit
 * welcome-credit check is optional in the service and is not passed here: grandfathering is an
 * approval, not a grant. A grandfathered company that meets #2750's other conditions gets its
 * welcome credits only when a NEW posting of its is approved (`afterPostingApproved`); a posting
 * that is already approved does not fire the check again. If the owner wants the grant, it has to
 * be a separate pass AFTER this commit: inside the open transaction the check would read the
 * company as not yet approved.
 *
 * The dependencies a verification-only edit never reaches (the login, identity, session and
 * crypto services, the payers writer) are FAIL-CLOSED stand-ins: any use throws, which rolls the
 * whole apply back. A later change that makes this path reach one of them stops the step instead
 * of silently skipping a write.
 */

export const GRANDFATHER_REASON_CODE = "verification_review" as const;
export const GRANDFATHER_REASON_TEXT = "grandfathered: posted before approval gate (#3285)";

/** The PATCH body, parsed by the controller's own schema (reason length, no hard identifier). */
export function grandfatherUpdateDto(): AdminUpdateCompanyDto {
  return AdminUpdateCompanySchema.parse({
    reason_code: GRANDFATHER_REASON_CODE,
    reason_text: GRANDFATHER_REASON_TEXT,
    changes: { verification_status: "verified" },
  });
}

/** A dependency this path must never reach: any property read throws. */
export function unreachable<T>(name: string): T {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        // Promise resolution probes `then`; answering it keeps an accidental `await` honest.
        if (prop === "then" || typeof prop === "symbol") return undefined;
        throw new Error(`${name}.${String(prop)} is not available to the grandfather step`);
      },
    },
  ) as T;
}

export function buildGrandfatherWriter(input: {
  db: Database;
  admin: { id: string; role: AdminRole };
  ctx: RequestContext;
  nodeEnv: string;
}): (companyId: string) => Promise<void> {
  const events = new EventsService(new EventsRepository(input.db), {
    NODE_ENV: input.nodeEnv,
  } as ServerConfig);
  const service = new AdminCompaniesService(
    new AdminCompaniesRepository(input.db),
    new AdminActionsRepository(input.db),
    unreachable("AdminPayerLoginsService"),
    unreachable("PayersRepository"),
    new PayerOrgsRepository(input.db),
    unreachable("AdminIdentityService"),
    unreachable("NameTokenService"),
    unreachable("PayerSessionService"),
    unreachable("PiiCryptoService"),
    events,
    // welcome credits: deliberately not passed (see above).
  );
  const admin: AuthenticatedAdmin = {
    id: input.admin.id,
    role: input.admin.role,
    sid: "grandfather-verified-companies",
  };
  const dto = grandfatherUpdateDto();
  return async (companyId: string) => {
    await service.updateCompany(admin, companyId, dto, input.ctx);
  };
}
