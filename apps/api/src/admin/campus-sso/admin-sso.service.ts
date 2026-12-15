import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import type { AdminUser } from "@badabhai/db";
import { SERVER_CONFIG } from "../../config/config.module";
import { isUniqueViolation } from "../../common/db-error";
import type { RequestContext } from "../../common/request-context";
import { EventsService } from "../../events/events.service";
import { AdminRepository } from "../admin.repository";
import { AdminAuthService } from "../admin-auth.service";
import { AdminMfaSecretStore } from "../admin-mfa.store";
import { AdminAttemptLockoutService } from "../admin-attempt-lockout.service";
import { ADMIN_ACTION_CODES } from "../admin-action-codes";
import { emitAdminAccountAction, emitCampusDrivenAdminAction } from "../admin-account-event";
import { verifyTotp } from "../admin-mfa";
import type { CampusSessionOrigin } from "../admin-session.service";
import type { AuthenticatedAdminSession } from "../admin-auth.guard";
import type { AdminMfaRequiredResponse, AdminSessionResponse } from "../admin-auth.dto";
import { AdminCampusLinkRepository } from "./admin-campus-link.repository";
import { AdminSsoStore } from "./admin-sso.store";
import { CampusSsoClient } from "./campus-sso.client";
import { CampusSsoFlowTokens, type CampusSsoFlow } from "./campus-sso-flow";
import { verifyCampusIdToken } from "./campus-sso-jwt";
import {
  CAMPUS_ROLE_TO_ADMIN_ROLE,
  CAMPUS_SSO_PATHS,
  CampusSsoRefusal,
  CampusSsoUnavailable,
  SSO_CLOCK_SKEW_SECONDS,
  normalizeReturnTo,
  type CampusIdTokenClaims,
} from "./campus-sso.contract";

/** Campus-created admins awaiting approval past this many → new ones are refused (review S10). */
const MAX_AWAITING_APPROVAL = 50;

export interface CampusSsoStatus {
  enabled: boolean;
  campus_admin_url: string;
  campus_logout_url: string;
}

export interface CampusSsoStarted {
  authorize_url: string;
  flow_token: string;
  expires_in_seconds: number;
}

/** What a Campus sign-in answers. A session or two-step step carries where to land. */
export type CampusSignInOutcome =
  | ({ status: "signed_in"; return_to: string } & AdminSessionResponse)
  | ({ return_to: string } & AdminMfaRequiredResponse)
  | { status: "awaiting_approval" }
  | { status: "refused" };

export interface CampusLinkState {
  linked: boolean;
  role_source?: "badabhai" | "campus";
  campus_role?: string;
  linked_at?: string;
}

export interface AwaitingApprovalView {
  admin_id: string;
  campus_role: string;
  role: string;
  linked_at: string;
}

/**
 * #3240 / ADR-0074 — Campus admin single sign-on: start, finish, Account-page link and unlink,
 * and the super_admin approval (R2). The Campus event receiver is `CampusAdminEventsService`.
 *
 * NO ORACLE: every refused sign-in answers the same `{status:"refused"}`. The reason goes to the
 * log (codes and opaque ids only, never the token, code, email or name).
 */
@Injectable()
export class AdminSsoService {
  private readonly logger = new Logger(AdminSsoService.name);

  constructor(
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    private readonly admins: AdminRepository,
    private readonly links: AdminCampusLinkRepository,
    private readonly store: AdminSsoStore,
    private readonly client: CampusSsoClient,
    private readonly flows: CampusSsoFlowTokens,
    private readonly auth: AdminAuthService,
    private readonly mfaStore: AdminMfaSecretStore,
    private readonly lockout: AdminAttemptLockoutService,
    private readonly events: EventsService,
  ) {}

  /** On when the switch is set AND the client secret exists (fail closed on a half setup). */
  isEnabled(): boolean {
    return this.config.CAMPUS_ADMIN_SSO_ENABLED && Boolean(this.config.CAMPUS_SSO_CLIENT_SECRET);
  }

  /**
   * What admin-web needs to render the Campus controls, so it carries no Campus URL of its own.
   * The logout URL already names our sign-in page as `return_to` (Campus allow-lists exactly that).
   */
  status(): CampusSsoStatus {
    const base = this.config.CAMPUS_SSO_ISSUER;
    const ownLogin = `${new URL(this.config.CAMPUS_SSO_REDIRECT_URI).origin}/login`;
    const logout = new URL(`${base}${CAMPUS_SSO_PATHS.logout}`);
    logout.searchParams.set("return_to", ownLogin);
    return {
      enabled: this.isEnabled(),
      campus_admin_url: `${base}${CAMPUS_SSO_PATHS.adminHome}`,
      campus_logout_url: logout.toString(),
    };
  }

  private assertEnabled(): void {
    // The same 404 an unknown route gets: a switched-off feature is not advertised.
    if (!this.isEnabled()) throw new NotFoundException();
  }

  // ── sign in ───────────────────────────────────────────────────────────────────────────

  /** Start a Campus sign-in. Writes nothing server-side (the flow rides in the signed token). */
  async beginSignIn(returnTo: string | undefined): Promise<CampusSsoStarted> {
    this.assertEnabled();
    return this.start("sign_in", normalizeReturnTo(returnTo), null);
  }

  /** Finish a Campus sign-in: verify, link or create, then the unchanged two-step gate. */
  async completeSignIn(
    input: { flow_token: string; state: string; code: string; device_token?: string },
    ctx: RequestContext,
  ): Promise<CampusSignInOutcome> {
    this.assertEnabled();
    try {
      const flow = await this.flows.read(input.flow_token, input.state, "sign_in");
      if (!flow) throw new CampusSsoRefusal("flow_missing");
      const claims = await this.exchangeAndVerify(input.code, flow);
      return await this.signIn(claims, flow.returnTo, input.device_token, ctx);
    } catch (err) {
      return this.refusedOrRethrow(err);
    }
  }

  /** The two-step step after a Campus sign-in (single-use ticket, never the email). */
  async verifyMfa(
    input: { mfa_ticket: string; code: string; trust_device?: boolean },
    ctx: RequestContext,
  ): Promise<{ status: "signed_in"; return_to: string } & AdminSessionResponse> {
    this.assertEnabled();
    const { session, returnTo } = await this.auth.verifyMfaTicket(
      input.mfa_ticket,
      input.code,
      input.trust_device === true,
      ctx,
    );
    return { status: "signed_in", return_to: returnTo, ...session };
  }

  private async signIn(
    claims: CampusIdTokenClaims,
    returnTo: string,
    deviceToken: string | undefined,
    ctx: RequestContext,
  ): Promise<CampusSignInOutcome> {
    const link = await this.links.findByCampusAdminId(claims.sub);
    if (!link) return this.firstSignIn(claims, ctx);

    const before = await this.admins.findById(link.adminId);
    if (!before) throw new CampusSsoRefusal("not_active", "row_missing");
    // B4/N5: only Campus's `admin.reactivated` undoes a deactivation, and nothing undoes a
    // BadaBhai suspension. A sign-in that started before a deactivation landed is refused here.
    if (link.campusDeactivated || link.badabhaiSuspendedAt !== null) {
      throw new CampusSsoRefusal("campus_deactivated");
    }

    // Refresh what Campus says (role) BEFORE the gate (B6). Stale (an event newer than this
    // token's iat already applied) → nothing changes and the current state decides.
    await this.applySignInFacts(link.roleSource, before, claims, ctx);

    const [account, current] = await Promise.all([
      this.admins.findById(link.adminId),
      this.links.findByAdminId(link.adminId),
    ]);
    if (!account || !current) throw new CampusSsoRefusal("not_active", "row_missing");
    if (current.campusDeactivated || current.badabhaiSuspendedAt !== null) {
      throw new CampusSsoRefusal("campus_deactivated");
    }
    if (account.status === "pending") return { status: "awaiting_approval" };
    if (account.status !== "active") throw new CampusSsoRefusal("not_active", account.status);
    if (account.mustChangePassword) throw new CampusSsoRefusal("must_change_password");
    // Re-review should-fix 2: for a BadaBhai-owned linked admin the Campus password must never be
    // the ONLY factor, nor be able to enrol a new authenticator (after a second-factor reset, or
    // with two-step switched off). Such an admin signs in at the BadaBhai door until it is on.
    if (current.roleSource === "badabhai" && (!account.mfaEnabled || !account.mfaEnrolled)) {
      throw new CampusSsoRefusal("mfa_required_local");
    }

    const origin: CampusSessionOrigin = {
      sessionEpoch: current.sessionEpoch,
      linkedAtMs: current.linkedAt.getTime(),
      absoluteExpiresAtSeconds:
        Math.floor(Date.now() / 1000) + this.config.ADMIN_SSO_SESSION_MAX_HOURS * 3600,
    };
    const result = await this.auth.gateMfaThenMaybeMint(account, ctx, deviceToken, {
      origin,
      returnTo,
    });
    if ("status" in result) return { ...result, return_to: returnTo };
    return { status: "signed_in", return_to: returnTo, ...result };
  }

  /**
   * Campus-owned: the role follows Campus (mapped, never super_admin); a change bumps the session
   * epoch so no session that passed two-step at the old role survives into the new one (B6, and
   * owner ruling S4: a promotion applies automatically). BadaBhai-owned: record the Campus role
   * only. Either way `campus_synced_at` moves to this token's `iat`.
   */
  private async applySignInFacts(
    roleSource: "badabhai" | "campus",
    account: AdminUser,
    claims: CampusIdTokenClaims,
    ctx: RequestContext,
  ): Promise<void> {
    const occurredAt = new Date(claims.iat * 1000);
    const mapped = CAMPUS_ROLE_TO_ADMIN_ROLE[claims.campus_role];
    const roleChanges = roleSource === "campus" && account.role !== mapped;
    await this.admins.withTransaction(async (tx) => {
      const applied = await this.links.applyFact(
        account.id,
        { campusRole: claims.campus_role, bumpSessionEpoch: roleChanges, occurredAt },
        tx,
      );
      if (!applied || !roleChanges) return;
      const updated = await this.admins.updateRole(account.id, mapped, tx);
      if (!updated) return;
      await emitCampusDrivenAdminAction(this.events, {
        targetAdminId: account.id,
        actionCode: ADMIN_ACTION_CODES.admin_role_synced_from_campus,
        ctx,
        tx,
      });
    });
  }

  /**
   * A Campus admin BadaBhai has never seen. C2: an existing BadaBhai admin with the same email is
   * NOT linked (refused; that person links from their Account page). Otherwise the admin is created
   * `pending` (R2) with the mapped role and a Campus-owned link, in one transaction.
   */
  private async firstSignIn(
    claims: CampusIdTokenClaims,
    ctx: RequestContext,
  ): Promise<CampusSignInOutcome> {
    if (await this.admins.findByEmailHash(this.admins.emailHash(claims.email))) {
      throw new CampusSsoRefusal("link_required");
    }
    // Read outside the transaction: a burst of first sign-ins can pass the cap by a few. Bounded
    // by Campus's own admin count; the cap exists to stop a flood, not to be exact.
    if ((await this.links.listAwaitingApproval()).length >= MAX_AWAITING_APPROVAL) {
      throw new CampusSsoRefusal("conflict", "approval_queue_full");
    }
    try {
      await this.admins.withTransaction(async (tx) => {
        const created = await this.admins.createPendingFromCampus(
          { email: claims.email, name: claims.name, role: CAMPUS_ROLE_TO_ADMIN_ROLE[claims.campus_role] },
          tx,
        );
        if (!created) throw new CampusSsoRefusal("link_required", "email_raced");
        await this.links.insert(
          {
            adminId: created.id,
            campusAdminId: claims.sub,
            roleSource: "campus",
            campusRole: claims.campus_role,
            campusSyncedAt: new Date(claims.iat * 1000),
          },
          tx,
        );
        await emitCampusDrivenAdminAction(this.events, {
          targetAdminId: created.id,
          actionCode: ADMIN_ACTION_CODES.admin_sso_created,
          ctx,
          tx,
        });
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new CampusSsoRefusal("conflict", "sub_raced");
      throw err;
    }
    return { status: "awaiting_approval" };
  }

  // ── Account-page link (R4) ────────────────────────────────────────────────────────────

  async linkState(admin: AuthenticatedAdminSession): Promise<CampusLinkState> {
    const link = await this.links.findByAdminId(admin.id);
    if (!link) return { linked: false };
    return {
      linked: true,
      role_source: link.roleSource,
      campus_role: link.campusRole,
      linked_at: link.linkedAt.toISOString(),
    };
  }

  /**
   * Start linking the signed-in admin to a Campus account. Linking adds a way in, so it needs a
   * FRESH authenticator code (security review S9): an admin without two-step switches it on first.
   */
  async beginLink(
    admin: AuthenticatedAdminSession,
    totpCode: string,
    returnTo: string | undefined,
  ): Promise<CampusSsoStarted> {
    this.assertEnabled();
    const account = await this.admins.findById(admin.id);
    if (!account || account.status !== "active") throw new UnauthorizedException();
    if (await this.links.findByAdminId(admin.id)) {
      throw new ConflictException("This account is already linked to Campus");
    }
    if (!account.mfaEnabled || !account.mfaEnrolled) {
      throw new ConflictException("Switch on two-step sign-in before linking Campus");
    }
    if (await this.lockout.isLockedOut("mfa_toggle", admin.id)) {
      throw new UnauthorizedException("Incorrect code");
    }
    const secret = await this.mfaStore.load(admin.id);
    if (!secret || !verifyTotp(secret, totpCode)) {
      await this.lockout.recordFailure("mfa_toggle", admin.id);
      throw new UnauthorizedException("Incorrect code");
    }
    await this.lockout.clear("mfa_toggle", admin.id);
    return this.start("link", normalizeReturnTo(returnTo ?? "/account"), admin.id);
  }

  async completeLink(
    admin: AuthenticatedAdminSession,
    input: { flow_token: string; state: string; code: string },
    ctx: RequestContext,
  ): Promise<{ status: "linked" } | { status: "refused" }> {
    this.assertEnabled();
    try {
      const flow = await this.flows.read(input.flow_token, input.state, "link");
      if (!flow || flow.linkAdminId !== admin.id) throw new CampusSsoRefusal("flow_purpose");
      const claims = await this.exchangeAndVerify(input.code, flow);
      if (
        (await this.links.findByCampusAdminId(claims.sub)) ||
        (await this.links.findByAdminId(admin.id))
      ) {
        throw new CampusSsoRefusal("already_linked");
      }
      try {
        await this.admins.withTransaction(async (tx) => {
          await this.links.insert(
            {
              adminId: admin.id,
              campusAdminId: claims.sub,
              roleSource: "badabhai",
              campusRole: claims.campus_role,
              campusSyncedAt: new Date(claims.iat * 1000),
            },
            tx,
          );
          await emitAdminAccountAction(this.events, {
            actorAdminId: admin.id,
            targetAdminId: admin.id,
            actionCode: ADMIN_ACTION_CODES.admin_sso_linked,
            ctx,
            tx,
          });
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw new CampusSsoRefusal("already_linked", "raced");
        throw err;
      }
      return { status: "linked" };
    } catch (err) {
      const refused = this.refusedOrRethrow(err);
      return refused;
    }
  }

  /** Unlink a BadaBhai-owned admin; every Campus-born session of it ends (the link is gone). */
  async unlink(admin: AuthenticatedAdminSession, ctx: RequestContext): Promise<{ unlinked: true }> {
    const removed = await this.admins.withTransaction(async (tx) => {
      const gone = await this.links.deleteBadabhaiOwned(admin.id, tx);
      if (!gone) return false;
      await emitAdminAccountAction(this.events, {
        actorAdminId: admin.id,
        targetAdminId: admin.id,
        actionCode: ADMIN_ACTION_CODES.admin_sso_unlinked,
        ctx,
        tx,
      });
      return true;
    });
    // A Campus-owned admin cannot unlink (it would be left with no way in); no link is a 404.
    if (!removed) throw new NotFoundException("No Campus link to remove");
    return { unlinked: true };
  }

  // ── approval (R2) ─────────────────────────────────────────────────────────────────────

  async awaitingApproval(): Promise<AwaitingApprovalView[]> {
    const rows = await this.links.listAwaitingApproval();
    return rows.map((r) => ({
      admin_id: r.adminId,
      campus_role: r.campusRole,
      role: CAMPUS_ROLE_TO_ADMIN_ROLE[r.campusRole],
      linked_at: r.linkedAt.toISOString(),
    }));
  }

  /** A BadaBhai super_admin approves a Campus-created admin, once: `pending` → `active`. */
  async approve(
    approver: AuthenticatedAdminSession,
    targetAdminId: string,
    ctx: RequestContext,
  ): Promise<{ admin_id: string; status: "active" }> {
    const approved = await this.admins.withTransaction(async (tx) => {
      const link = await this.links.markApproved(targetAdminId, approver.id, tx);
      if (!link) return false;
      const row = await this.admins.transitionStatus(targetAdminId, "pending", "active", tx);
      if (!row) throw new ConflictException("This admin is not awaiting approval");
      await emitAdminAccountAction(this.events, {
        actorAdminId: approver.id,
        targetAdminId,
        actionCode: ADMIN_ACTION_CODES.admin_campus_approved,
        ctx,
        tx,
      });
      return true;
    });
    if (!approved) throw new ConflictException("This admin is not awaiting approval");
    return { admin_id: targetAdminId, status: "active" };
  }

  // ── shared ────────────────────────────────────────────────────────────────────────────

  private async start(
    purpose: "sign_in" | "link",
    returnTo: string,
    linkAdminId: string | null,
  ): Promise<CampusSsoStarted> {
    const { flow, token, codeChallenge } = await this.flows.start(purpose, returnTo, linkAdminId);
    const url = new URL(`${this.config.CAMPUS_SSO_ISSUER}${CAMPUS_SSO_PATHS.authorize}`);
    url.searchParams.set("client_id", this.config.CAMPUS_SSO_CLIENT_ID);
    url.searchParams.set("redirect_uri", this.config.CAMPUS_SSO_REDIRECT_URI);
    url.searchParams.set("state", flow.state);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("nonce", flow.nonce);
    return { authorize_url: url.toString(), flow_token: token, expires_in_seconds: 600 };
  }

  /**
   * The code exchange and every token check (ADR-0074 §3). The jti is claimed (single use) BEFORE
   * anything is written; a Redis error is a 503, never a pass.
   */
  private async exchangeAndVerify(code: string, flow: CampusSsoFlow): Promise<CampusIdTokenClaims> {
    if (typeof code !== "string" || code.length === 0) throw new CampusSsoRefusal("invalid_grant");
    const idToken = await this.client.exchangeCode(code, flow.codeVerifier);
    const nowSeconds = Math.floor(Date.now() / 1000);
    const claims = await verifyCampusIdToken(idToken, {
      keyFor: (kid) => this.client.keyFor(kid),
      issuer: this.config.CAMPUS_SSO_ISSUER,
      expectedAud: this.config.CAMPUS_SSO_CLIENT_ID,
      clientId: this.config.CAMPUS_SSO_CLIENT_ID,
      nonce: flow.nonce,
      nowSeconds,
    });
    const ttl = claims.exp - nowSeconds + SSO_CLOCK_SKEW_SECONDS;
    if (!(await this.store.claimJti(claims.jti, ttl))) throw new CampusSsoRefusal("jti_replayed");
    return claims;
  }

  /** A refusal → the neutral answer (reason logged); Campus down → 503; anything else rethrows. */
  private refusedOrRethrow(err: unknown): { status: "refused" } {
    if (err instanceof CampusSsoRefusal) {
      this.logger.warn(`campus sign-in refused: ${err.reason}${err.detail ? ` (${err.detail})` : ""}`);
      return { status: "refused" };
    }
    if (err instanceof CampusSsoUnavailable) {
      this.logger.warn(`campus sign-in unavailable: ${err.detail}`);
      throw new ServiceUnavailableException("Campus sign-in is unavailable. Try again shortly.");
    }
    throw err;
  }
}
