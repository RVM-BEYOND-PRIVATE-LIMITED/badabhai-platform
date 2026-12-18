import {
  ForbiddenException,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import type { Request } from "express";
import { FeatureRolloutService } from "../feature-rollout/feature-rollout.service";
import { PayerTenantScopeService } from "./payer-tenant-scope.service";
import { PayerCompanyProfileRepository } from "./payer-company-profile.repository";

/**
 * The compulsory company-registration gate (job-portal parity). Behind
 * `COMPANY_PROFILE_GATE_ROLLOUT` (off/pilot/on, default off): while the switch is on
 * for the caller's company and the company has NO company record, every portal route
 * but the registration path itself answers `403 company_profile_incomplete`.
 *
 * COMPANY completeness, not LOGIN completeness (owner ruling): the check reads the
 * TENANT's record (`tenantKey`), so an invited recruiter passes as soon as the company
 * they joined has one — only a company with no record at all is held. A memberless
 * payer (tenancy refusal) is held too: fail closed.
 *
 * MISSING DETAILS ARE A REMINDER, NEVER A HOLD (#3121, owner 3–4 Dec 2026). The gate asks for a
 * company RECORD, not for any field in it, so a company whose record lacks its GSTIN, head-office
 * city or any other detail passes, and `GET /payer/me` lists what is missing
 * (`profile_missing_fields`) for the portal's reminder. A company MOVED FROM CAMPUS passes even
 * with no record at all (`isMovedFromCampus`, the import ledger). Only a company that is neither
 * — a brand-new BadaBhai sign-up — is held until it registers. Do not add a field check here
 * without the owner: it would block moved companies (`payer-gstin-reminder.db.test.ts` pins this).
 *
 * MOUNTING: beside `PayerAuthGuard` on every payer controller, LAST in each
 * `@UseGuards` list (after auth, switch and role guards) — the gate only ADDS the final
 * hold, so every existing neutral-404 and 403 keeps its exact meaning. `PayerAuthController`
 * `password/set|refresh|logout` carry it method-level (that controller has no class guard);
 * a request with no principal (public auth routes, other principals) passes through —
 * PayerAuthGuard owns those doors, not this gate. The pinned exempt list is
 * {@link COMPANY_PROFILE_GATE_EXEMPT}: everything a payer needs to FINISH registration
 * (company-profile, me, logout, refresh, password/set, phone-proof, theme, invites/accept),
 * plus account deletion (the real self-serve schedule/cancel/confirm routes and the QA
 * seam). Widening it is a reviewed, tested change (see the static test).
 */
@Injectable()
export class PayerCompanyProfileGuard implements CanActivate {
  constructor(
    private readonly tenancy: PayerTenantScopeService,
    private readonly profiles: PayerCompanyProfileRepository,
    private readonly rollout: FeatureRolloutService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const payer = req.payer;
    // No authenticated payer (public auth routes, worker/admin routes): not ours to judge.
    if (!payer) return true;
    // Express always sets `path`; the fallback keeps direct-called unit tests (which build
    // a minimal fake req) on the gated path instead of crashing — fail closed, never open.
    const path = typeof req.path === "string" && req.path.length > 0 ? req.path : "/";
    if (COMPANY_PROFILE_GATE_EXEMPT.has(`${req.method} ${normalizePath(path)}`)) return true;

    // Lazy per the rollout shape: off/on answer without resolving the tenant or reading
    // any list; only pilot resolves (tenant key) and reads feature_pilot_payers.
    const state = await this.rollout.stateForPayer("company_profile_gate", () =>
      this.tenancy.resolve(payer.id),
    );
    if (state !== "on") return true;

    // Switched on: the TENANT must hold a company record. A resolve failure is a hold
    // (fail closed — a payer with no resolvable organisation has no company standing).
    let tenantKey: string | null = null;
    try {
      tenantKey = (await this.tenancy.resolve(payer.id)).tenantKey;
    } catch {
      tenantKey = null;
    }
    if (tenantKey && (await this.profiles.hasProfileFor(tenantKey))) return true;
    // #3121 — a company moved from Campus is never held, even with no record (the import matched
    // it onto an account that never registered). It is reminded instead (`GET /payer/me`).
    if (tenantKey && (await this.profiles.isMovedFromCampus(tenantKey))) return true;
    if (tenantKey && (await this.joinedRegisteredTeam(payer.id))) return true;
    throw new ForbiddenException({
      code: "COMPANY_PROFILE_INCOMPLETE",
      message: "Complete your company profile to continue",
    });
  }

  /**
   * #3178 — an invited member who joined a REGISTERED company (a record, or moved from Campus) is
   * never held to register a company of their own. Under tenancy `on` the tenant key above is
   * already that company; under `off`/`shadow` it is the member's own login, which has no record,
   * so the team is read here (the resolver's one team decision, read-only). Fails closed: a read
   * error is "not in a registered team", and the hold stands.
   */
  private async joinedRegisteredTeam(payerId: string): Promise<boolean> {
    try {
      const team = await this.tenancy.resolveTeamReadOnly(payerId);
      if (team === null) return false;
      if (await this.profiles.hasProfileFor(team)) return true;
      return await this.profiles.isMovedFromCampus(team);
    } catch {
      return false;
    }
  }
}

/** `METHOD path` pairs the gate never blocks (trailing slash insensitive). */
export const COMPANY_PROFILE_GATE_EXEMPT: ReadonlySet<string> = new Set([
  // The registration path itself.
  "GET /payer/company-profile",
  "POST /payer/company-profile",
  // Editing the company record is part of finishing it (fixing a wrong or missing detail).
  "PATCH /payer/company-profile",
  // Identity + session upkeep the onboarding flow needs.
  "GET /payer/me",
  "PATCH /payer/me",
  "POST /payer/logout",
  "POST /payer/refresh",
  "POST /payer/password/set",
  // Proving the phone is part of becoming reachable; theme is cosmetic.
  "GET /payer/me/phone-proof",
  "POST /payer/me/phone-proof",
  "POST /payer/me/phone-proof/verify",
  "GET /payer/me/display-prefs",
  "PATCH /payer/me/display-prefs",
  // Joining the org is what completes an invited member.
  "POST /payer/org/invites/accept",
  // #3180 (P-09) - account deletion (the real self-serve schedule/cancel routes) must never be
  // gated: a payer held at company registration still has the DPDP right to delete their account.
  "DELETE /payer/me",
  "POST /payer/me/delete",
  "POST /payer/me/delete/cancel",
  // The QA erasure seam must never be gated.
  "POST /payer/me/delete/immediate",
]);

function normalizePath(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}
