import {
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type { Payer } from "@badabhai/db";
import type { RequestContext } from "../common/request-context";
import { EventsService } from "../events/events.service";
import { PayersRepository } from "./payers.repository";
import { PayerSecurityNoticeService } from "./payer-security-notice.service";
import { PayerTenantScopeService, type PayerSelfTenancy } from "./payer-tenant-scope.service";
import { PayerMeSchema, type PayerMeDto, type PayerUpdateDto } from "./payer-account.dto";
import { PayerCompanyProfileRepository } from "./payer-company-profile.repository";
import { missingProfileFields } from "./company-profile-gaps";
import type { TenantKey } from "./payer-tenant-scope";
import { hasUsablePassword } from "./payer-usable-password";

/**
 * SELF-scoped reads + edits for an authenticated payer (ADR-0019 LC-1; PROF-1 / PROF-3).
 *
 * The `payerId` arrives ONLY from the {@link import("./payer-auth.guard").PayerAuthGuard}
 * principal (the controller passes `@CurrentPayer().id`) — never from the request
 * body/param/query. There is therefore no parameter an attacker can vary to reach another
 * payer's account: every read/write is bound to the caller's own id. (The `payer-scope.ts`
 * ownership chokepoint is for rows fetched by a non-identity key; here the key IS the
 * authenticated identity, so the binding is the guard itself.)
 *
 * PII: `orgName`, `email`, and the MASKED `phoneLast4` are the payer's OWN contact data,
 * decrypted from the `payers` ciphertext columns and returned to that payer ONLY. They are
 * NOT emitted to an event and NOT logged (invariant #2 / B-R2) — the `payer.account_updated`
 * event records only the opaque `payer_id` + the changed field KEYS. A decrypt failure fails
 * CLOSED (generic 500) — ciphertext/crypto internals are never surfaced.
 */
@Injectable()
export class PayerAccountService {
  constructor(
    private readonly payers: PayersRepository,
    private readonly events: EventsService,
    private readonly tenancy: PayerTenantScopeService,
    private readonly profiles: PayerCompanyProfileRepository,
    // #2754 item 3 — the credential-change notice (best-effort, after commit) for a PHONE change:
    // the phone is a sign-in credential once proven. Provided by PayersModule beside this service;
    // optional only so the unit tests that never change a phone keep their three-argument form.
    @Optional() private readonly notice?: PayerSecurityNoticeService,
  ) {}

  /**
   * The authenticated payer's own `{ id, role, status, orgName, email, phoneLast4, orgId,
   * orgRole, postingOrgName }`. `orgId`/`orgRole` (#2079) are read from `payer_members` on EVERY
   * call, so this is the always-current org-role read for payer-web (a JWT claim can be up to a
   * half-life stale; this cannot). They are the ACTING org (ADR-0053 §3.2) — the same choice the
   * tenant scope and `PayerOrgRoleGuard` make. `postingOrgName` (O-10) comes from the same single
   * resolution: the TENANT's org name, which a posting this payer publishes carries.
   */
  async getOwnAccount(authPayerId: string): Promise<PayerMeDto> {
    const row = await this.payers.findById(authPayerId);
    // A valid session whose payer row is gone → neutral not-found (no oracle).
    if (!row) throw new NotFoundException("Payer account not found");
    return this.toMaskedDto(row, await this.tenancy.resolveSelfView(authPayerId));
  }

  /**
   * Self-edit the authenticated payer's OWN org display name and/or contact phone (PROF-3,
   * `PATCH /payer/me`). `patch` is the already-validated `PayerUpdateSchema` body (≥1 field;
   * org-name 2..120 graphemes; phone strict E.164). Persists via the repo (org/phone are
   * re-encrypted, and `phoneHash` refreshed when phone changes), THEN emits the event AFTER a
   * successful write, THEN returns the freshly-masked DTO.
   *
   * `authPayerId` is the GUARD principal only — a body `payer_id` is rejected upstream as an
   * unknown key (`.strict()`), so the write can never bind to another payer. A foreign/unknown
   * id matches no row → neutral 404 (no oracle). A decrypt failure fails CLOSED (generic 500).
   */
  async updateOwnAccount(
    authPayerId: string,
    patch: PayerUpdateDto,
    ctx: RequestContext,
  ): Promise<PayerMeDto> {
    // The field KEYS that actually changed (KEYS only — NEVER the values). Derived from the
    // validated body, so it can only ever be a non-empty subset of {org_name, phone}.
    const changedFields: ("org_name" | "phone")[] = [];
    if (patch.orgName !== undefined) changedFields.push("org_name");
    if (patch.phone !== undefined) changedFields.push("phone");

    // #2754 item 3 — a phone in the patch drops the account's phone PROOF in the same transaction
    // (PayersRepository.updateContact): the new number cannot sign anyone in by SMS code until the
    // company proves it again (POST /payer/me/phone-proof). The same number saved again keeps it.
    const result = await this.payers.updateContact(authPayerId, {
      orgName: patch.orgName,
      phone: patch.phone,
    });
    // The principal's row is gone (or the id matched nothing) → neutral 404 (no oracle).
    if (!result) throw new NotFoundException("Payer account not found");
    const updated = result.row;

    // Event-first (invariant #1): emitted AFTER the successful write. PII-free (invariant #2):
    // the opaque `payer_id` + the changed field KEYS ONLY — never the new org-name/phone VALUES.
    await this.events.emit({
      event_name: "payer.account_updated",
      actor: { actor_type: "payer", actor_id: authPayerId },
      subject: { subject_type: "payer", subject_id: authPayerId },
      payload: { payer_id: authPayerId, changed_fields: changedFields },
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });

    // #2754 item 3 — tell the account holder their sign-in phone changed (the #2563 credential
    // notice, to the email on file). After the commit and best-effort by contract: the service
    // logs and swallows a mail failure, so the response never depends on it. Only a REAL change
    // (the keyed hash moved), never the same number saved again.
    if (result.phoneChanged) await this.notice?.notify(authPayerId, "phone_changed");

    return this.toMaskedDto(updated, await this.tenancy.resolveSelfView(authPayerId));
  }

  /**
   * Decrypt a payer's own row and shape the masked self-view DTO (shared by read + edit).
   * The phone is masked to its last 4 digits; the raw E.164 number is never returned. A
   * decrypt failure fails CLOSED — a generic 500 that NEVER leaks ciphertext or crypto
   * internals (the org-name/phone/email are never logged here either).
   *
   * `tenancy.org` (#2079) is the caller's CURRENT active membership, resolved from the DB on
   * this very request; `null` (no active membership) surfaces as `orgId`/`orgRole` `null` —
   * least privilege for every reader. `tenancy.tenantKey` names whose org name the payer posts
   * under ({@link postingOrgName}).
   */
  private async toMaskedDto(row: Payer, tenancy: PayerSelfTenancy): Promise<PayerMeDto> {
    let contact;
    try {
      contact = this.payers.decryptContact(row);
    } catch {
      throw new InternalServerErrorException("Could not load account");
    }
    const { org } = tenancy;
    const postingOrgName = await this.postingOrgName(row.id, contact.orgName, tenancy.tenantKey);
    // Registration completeness is a COMPANY fact, read on the tenant (see
    // `PayerCompanyProfileGuard`): a team member inherits the company's record. A
    // refused tenancy (null key) has no company standing — least privilege reads false.
    const standing = await this.registrationStanding(row.id, tenancy.tenantKey, contact.role);
    // Mask the phone to its last 4 digits (or null when none is set). Digits-only so any
    // formatting in the stored value can't shift it.
    const phoneDigits = contact.phone?.replace(/\D/g, "") ?? "";
    const phoneLast4 = phoneDigits.length >= 4 ? phoneDigits.slice(-4) : null;

    return PayerMeSchema.parse({
      id: contact.id,
      role: contact.role,
      status: contact.status,
      orgName: contact.orgName,
      email: contact.email,
      phoneLast4,
      orgId: org?.orgId ?? null,
      orgRole: org?.orgRole ?? null,
      postingOrgName,
      ...standing,
      // #3180 (P-09) - present only while a self-serve deletion is pending in the grace window.
      ...(row.deletionScheduledAt
        ? { deletion_scheduled_for: row.deletionScheduledAt.toISOString() }
        : {}),
      // A temporary password is NOT a usable one: the API refuses a session until it is
      // replaced (409 password_change_required), so it reads as absent here. The SAME reading
      // decides whether `POST /payer/password/set` asks for the current password (P-24).
      has_password: hasUsablePassword(row),
    });
  }

  /**
   * #3178 — the standing `GET /payer/me` reports: the tenant's own (below), unless the tenant is
   * not registered and the payer is a member of a REGISTERED company's team, in which case that
   * company's standing is theirs (as it already is under tenancy `on`, where the tenant IS that
   * company). An invited member is therefore never sent to register a company of their own. The
   * same rule as `PayerCompanyProfileGuard`, through the resolver's one team decision. A refused
   * tenancy stays unregistered, and a failed team read keeps the tenant's own standing.
   *
   * The inherited standing carries NO company-details reminder (`profile_missing_fields` empty,
   * `gstin_missing` false): the company record belongs to the team's owner, and the member's own
   * edit would not reach it.
   */
  private async registrationStanding(
    payerId: string,
    tenantKey: TenantKey | null,
    kind: Payer["role"],
  ) {
    const own = await this.companyStanding(tenantKey, kind);
    if (own.registration_complete || tenantKey === null) return own;
    let team: TenantKey | null;
    try {
      team = await this.tenancy.resolveTeamReadOnly(payerId);
    } catch {
      return own;
    }
    if (team === null) return own;
    const inherited = await this.companyStanding(team, kind);
    if (!inherited.registration_complete) return own;
    return { ...inherited, gstin_missing: false, profile_missing_fields: [] };
  }

  /**
   * The company's registration standing, read on the TENANT (see `PayerCompanyProfileGuard`): a
   * team member inherits the company's record. A refused tenancy (null key) has no company
   * standing — least privilege: not registered, nothing to remind, nothing read.
   *
   * #3121 — a company MOVED FROM CAMPUS counts as registered even with no record (the import
   * matched it onto an account that never registered), so it is never held at registration.
   * Every registered company — moved or not — gets the list of compulsory details it still lacks
   * (`profile_missing_fields`, terms included) for the portal's reminder, which never blocks. A
   * company not registered at all gets an empty list: the registration form asks for everything.
   */
  private async companyStanding(
    tenantKey: TenantKey | null,
    kind: Payer["role"],
  ): Promise<
    Pick<
      PayerMeDto,
      "registration_complete" | "gstin_missing" | "profile_missing_fields" | "moved_from_campus"
    >
  > {
    if (tenantKey === null) {
      return {
        registration_complete: false,
        gstin_missing: false,
        profile_missing_fields: [],
        moved_from_campus: false,
      };
    }
    const [record, moved] = await Promise.all([
      this.profiles.companyRecordFor(tenantKey),
      this.profiles.isMovedFromCampus(tenantKey),
    ]);
    const registered = record.kind !== null || moved;
    const missing = registered
      ? missingProfileFields(
          record.kind ?? kind,
          record.has,
          await this.profiles.termsAccepted(tenantKey),
        )
      : [];
    return {
      registration_complete: registered,
      gstin_missing: missing.includes("gst_number"),
      profile_missing_fields: missing,
      moved_from_campus: moved,
    };
  }

  /**
   * ADR-0053 O-10 — the organisation name a posting this payer publishes carries: the TENANT's
   * (`payers.org_name_enc` of the tenant key), exactly what the AI chat publish stamps as
   * `org_label`. A payer who is their own tenant (every payer in `off`; a solo payer or an anchor
   * in `on`) gets their own, already-decrypted `orgName` — no second read. A team member in `on`
   * gets the founder's company name (one primary-key read of that one column). `null` when
   * tenancy refuses the payer (`on` denial): they can publish nothing. Fails CLOSED on a missing
   * row or an undecryptable name (the same generic 500 as the payer's own contact). Never logged.
   */
  private async postingOrgName(
    actorPayerId: string,
    ownOrgName: string,
    tenantKey: TenantKey | null,
  ): Promise<string | null> {
    if (tenantKey === null) return null;
    if (tenantKey === actorPayerId) return ownOrgName.trim();
    let tenantOrgName: string | undefined;
    try {
      tenantOrgName = await this.payers.findOrgName(tenantKey);
    } catch {
      throw new InternalServerErrorException("Could not load account");
    }
    if (tenantOrgName === undefined)
      throw new InternalServerErrorException("Could not load account");
    return tenantOrgName.trim();
  }
}
