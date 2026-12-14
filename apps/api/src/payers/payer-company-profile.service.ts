import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { CompanyChangedField } from "@badabhai/event-schema";
import type { Database } from "@badabhai/db";
import type { RequestContext } from "../common/request-context";
import { sqlStateOf } from "../common/db-error";
import { EventsService } from "../events/events.service";
import { PiiCryptoService } from "../common/pii-crypto.service";
import { barredPayerMessage, isBarredPayerStatus } from "./payer-barred-status";
import { PayersRepository } from "./payers.repository";
import { PayerCompanyProfileRepository } from "./payer-company-profile.repository";
import type {
  AgencyCompanyProfileDto,
  EmployerCompanyProfileDto,
  PayerCompanyContact,
  PayerCompanyProfilePatchDto,
  PayerCompanyProfileResponse,
} from "./payer-company-profile.dto";

/** The columns that belong to an AGENCY record — refused on an employer account, and vice versa. */
const AGENCY_FIELDS = ["agency_type", "operating_cities", "recruiter_count"] as const;
const EMPLOYER_FIELDS = ["industry", "company_size", "hiring_locations"] as const;

/**
 * Self-serve company registration (job-portal parity) — the payer completes their OWN
 * company profile (`POST`), reads it back with its contact details (`GET`), and edits it
 * partially (`PATCH`).
 *
 * The `payerId` arrives ONLY from the `PayerAuthGuard` principal (never the body), so
 * one company can never read or write another's record. `verification_status` is NOT
 * writable here — it stays `pending` until an admin verifies via the Companies surface
 * (the campus-drive gate is unchanged: verified + GSTIN on file).
 *
 * GSTIN is OPTIONAL (owner, 9 Dec 2026, #3178) and, when given, globally unique: the read
 * check gives the 409 its message and the partial-unique `..._gst_number_hash_uq` index
 * (migration 0200) closes the race. Registration without one stores none; on PATCH it is
 * checked only when it is actually sent, and `null` removes it.
 *
 * PII: contact fields are accepted here, encrypted at rest, and never echoed into an
 * event or a log. `GET` returns them to the OWNER of the record (`contact`, company phone
 * masked to its last four digits) so the Account screen can show what is on file instead
 * of asking the company to re-type details it already gave. The write + event commit in
 * ONE transaction (must-fix H3); the drive-request re-stamp lands last inside it.
 */
@Injectable()
export class PayerCompanyProfileService {
  constructor(
    private readonly payers: PayersRepository,
    private readonly profiles: PayerCompanyProfileRepository,
    private readonly pii: PiiCryptoService,
    private readonly events: EventsService,
  ) {}

  /** The caller's own company profile, including its own contact details (phone masked). */
  async getOwnProfile(payerId: string): Promise<PayerCompanyProfileResponse> {
    const row = await this.payers.findById(payerId);
    if (!row) throw new NotFoundException("Payer account not found");
    const profile = await this.profiles.findProfile(row.role, payerId);
    if (!profile) {
      return {
        has_profile: false,
        kind: row.role,
        verification_status: "pending",
        website: null,
        hq_city: null,
        hq_state: null,
        industry: null,
        company_size: null,
        hiring_locations: [],
        agency_type: null,
        operating_cities: [],
        recruiter_count: null,
        has_gstin: false,
        has_company_contact: false,
        contact: null,
        profile_updated_at: null,
      };
    }
    const contact = this.decryptContact(profile);
    return {
      has_profile: true,
      kind: row.role,
      verification_status:
        profile.verificationStatus as PayerCompanyProfileResponse["verification_status"],
      website: profile.website,
      hq_city: profile.hqCity,
      hq_state: profile.hqState,
      industry: profile.industry,
      company_size: profile.companySize,
      hiring_locations: strings(profile.hiringLocations),
      agency_type: profile.agencyType,
      operating_cities: strings(profile.operatingCities),
      recruiter_count: profile.recruiterCount,
      has_gstin: contact.gst_number !== null,
      has_company_contact: contact.contact_person !== null,
      contact,
      profile_updated_at: profile.updatedAt.toISOString(),
    };
  }

  /**
   * Create-or-update the caller's company record. Full replace per supplied field
   * (nullable clears). Emits `payer.company_profile_completed` with the changed KEYS
   * only. Idempotent on retry: same body rewrites the same row and re-emits.
   */
  async completeOwnProfile(
    payerId: string,
    dto: EmployerCompanyProfileDto | AgencyCompanyProfileDto,
    ctx: RequestContext,
  ): Promise<PayerCompanyProfileResponse & { is_new_profile: boolean }> {
    const row = await this.payers.findById(payerId);
    if (!row) throw new NotFoundException("Payer account not found");
    if (isBarredPayerStatus(row.status)) {
      throw new ForbiddenException(barredPayerMessage(row.status));
    }
    // The union body schema accepts exactly one role's shape; the stored role decides.
    // A valid employer-shaped body on an agency account (or vice versa) is a 400 here —
    // never a cross-kind write.
    const isEmployerBody = "industry" in dto;
    if (isEmployerBody !== (row.role === "employer")) {
      throw new BadRequestException(
        `This profile shape is for ${isEmployerBody ? "a company" : "an agency"}`,
      );
    }

    // #3178 — GSTIN is optional. None given (absent, null or blank) writes no GSTIN column, so
    // a new record has none and a re-registration never clears one already on file.
    const gstNumber = dto.gst_number ?? null;
    let gstColumns: { gstNumberEnc: string; gstNumberHash: string } | null = null;
    if (gstNumber !== null) {
      const gstHash = this.pii.hashGstin(gstNumber);
      if (await this.profiles.gstHashTaken(gstHash, payerId)) {
        throw new ConflictException("This GSTIN is already registered");
      }
      gstColumns = { gstNumberEnc: this.pii.encrypt(gstNumber), gstNumberHash: gstHash };
    }

    const enc = (v: string | null | undefined): string | null | undefined =>
      v === undefined ? undefined : v === null ? null : this.pii.encrypt(v);
    const columns = {
      ...(gstColumns ?? {}),
      addressEnc: enc(dto.address),
      website: dto.website ?? null,
      hqCity: dto.hq_city,
      hqState: dto.hq_state,
      companyPhoneEnc: this.pii.encrypt(dto.phone),
      companyEmailEnc: enc(dto.email),
      contactPersonEnc: this.pii.encrypt(dto.contact_person),
      ...("industry" in dto
        ? {
            industry: dto.industry,
            companySize: dto.company_size,
            hiringLocations: dto.hiring_locations ?? [dto.hq_city],
          }
        : {
            agencyType: dto.agency_type,
            operatingCities: dto.operating_cities ?? [dto.hq_city],
            recruiterCount: dto.recruiter_count ?? null,
          }),
    };
    const changedFields = [
      ...(gstColumns !== null ? ["gst_number" as const] : []),
      ...(dto.address !== undefined ? ["address" as const] : []),
      ...(dto.website !== undefined ? ["website" as const] : []),
      "phone",
      ...(dto.email !== undefined ? ["email" as const] : []),
      "contact_person",
      "hq_city",
      "hq_state",
      ...("industry" in dto
        ? (["industry", "company_size", "hiring_locations"] as const)
        : (["agency_type", "operating_cities", "recruiter_count"] as const)),
    ] satisfies CompanyChangedField[];

    const existing = await this.profiles.findProfile(row.role, payerId);
    try {
      await this.payers.withTransaction(async (tx: Database) => {
        await this.profiles.upsertProfile(row.role, payerId, columns, tx);
        await this.events.emit({
          event_name: "payer.company_profile_completed",
          actor: { actor_type: "payer", actor_id: payerId },
          subject: { subject_type: "payer", subject_id: payerId },
          payload: { payer_id: payerId, changed_fields: [...changedFields] },
          correlationId: ctx.correlationId,
          requestId: ctx.requestId,
          tx,
        });
        // #3121 — the terms box this route refuses to save without, recorded as its own fact so
        // the reminder can tell who has accepted (one per company; a re-registration dedupes).
        await this.emitTermsAccepted(payerId, "registration", ctx, tx);
      });
    } catch (err) {
      // The race the read check cannot close: two companies registering one GSTIN.
      if (sqlStateOf(err) === "23505") {
        throw new ConflictException("This GSTIN is already registered");
      }
      throw err;
    }

    const profile = await this.getOwnProfile(payerId);
    return { ...profile, is_new_profile: existing === undefined };
  }

  /**
   * EDIT the caller's company record (`PATCH /payer/company-profile`). Partial by
   * construction: only the fields present in the body are written, so correcting the HQ
   * city no longer means re-typing the GSTIN, the phone and the contact person.
   *
   * Refusals: an archived/suspended account (403), a field belonging to the other kind
   * (400), a GSTIN already held by another company (409), and no record at all (409 —
   * registration comes first; a partial row would be a company missing its compulsory
   * fields — EXCEPT a company moved from Campus, whose first edit creates its record, #3121).
   * Emits the same completion event with the changed KEYS only.
   */
  async updateOwnProfile(
    payerId: string,
    dto: PayerCompanyProfilePatchDto,
    ctx: RequestContext,
  ): Promise<PayerCompanyProfileResponse> {
    const row = await this.payers.findById(payerId);
    if (!row) throw new NotFoundException("Payer account not found");
    if (isBarredPayerStatus(row.status)) {
      throw new ForbiddenException(barredPayerMessage(row.status));
    }
    const existing = await this.profiles.findProfile(row.role, payerId);
    // #3121 — a company moved from Campus may have no record (the import matched it onto an
    // account that never registered). The reminder saves its details one at a time, so its first
    // edit creates the record. Everyone else registers first (a partial row would be a new
    // company missing its compulsory fields).
    if (!existing && !(await this.profiles.isMovedFromCampus(payerId))) {
      throw new ConflictException("Complete your company profile before editing it");
    }

    // Kind gate, on the KEYS the caller sent (mirrors the admin Companies edit).
    const wrongKind =
      row.role === "employer"
        ? AGENCY_FIELDS.filter((f) => dto[f] !== undefined)
        : EMPLOYER_FIELDS.filter((f) => dto[f] !== undefined);
    if (wrongKind.length > 0) {
      throw new BadRequestException(
        `${wrongKind.join(", ")} cannot be set on ${row.role === "employer" ? "a company" : "an agency"}`,
      );
    }

    // Undefined = not sent (kept); null = removed (#3178, GSTIN is optional); a value is checked.
    let gstHash: string | null | undefined = dto.gst_number === null ? null : undefined;
    if (typeof dto.gst_number === "string") {
      gstHash = this.pii.hashGstin(dto.gst_number);
      if (await this.profiles.gstHashTaken(gstHash, payerId)) {
        throw new ConflictException("This GSTIN is already registered");
      }
    }

    const enc = (v: string | undefined): string | undefined =>
      v === undefined ? undefined : this.pii.encrypt(v);
    // Undefined = "not sent" = leave the stored value alone (the whole point of the edit).
    const columns = stripUndefined({
      gstNumberEnc:
        typeof dto.gst_number === "string" ? this.pii.encrypt(dto.gst_number) : dto.gst_number,
      gstNumberHash: gstHash,
      addressEnc: dto.address === null ? null : enc(dto.address),
      website: dto.website,
      hqCity: dto.hq_city,
      hqState: dto.hq_state,
      companyPhoneEnc: enc(dto.phone),
      companyEmailEnc: dto.email === null ? null : enc(dto.email),
      contactPersonEnc: enc(dto.contact_person),
      industry: dto.industry,
      companySize: dto.company_size,
      hiringLocations: dto.hiring_locations,
      agencyType: dto.agency_type,
      operatingCities: dto.operating_cities,
      recruiterCount: dto.recruiter_count,
    });

    const changedFields = changedKeysOf(dto);
    try {
      await this.payers.withTransaction(async (tx: Database) => {
        await this.profiles.upsertProfile(row.role, payerId, columns, tx);
        await this.events.emit({
          event_name: "payer.company_profile_completed",
          actor: { actor_type: "payer", actor_id: payerId },
          subject: { subject_type: "payer", subject_id: payerId },
          payload: { payer_id: payerId, changed_fields: changedFields },
          correlationId: ctx.correlationId,
          requestId: ctx.requestId,
          tx,
        });
      });
    } catch (err) {
      if (sqlStateOf(err) === "23505") {
        throw new ConflictException("This GSTIN is already registered");
      }
      throw err;
    }

    return this.getOwnProfile(payerId);
  }

  /**
   * #3121 — the company accepts the Terms of Service and Privacy Policy from the reminder
   * (`POST /payer/company-profile/terms`): a company moved from Campus, or one registered before
   * acceptance was recorded, never accepted them on BadaBhai. Never a block — the reminder asks
   * until `terms_accepted` leaves `profile_missing_fields`. Idempotent: one event per company.
   */
  async acceptTerms(payerId: string, ctx: RequestContext): Promise<{ terms_accepted: true }> {
    const row = await this.payers.findById(payerId);
    if (!row) throw new NotFoundException("Payer account not found");
    if (isBarredPayerStatus(row.status)) {
      throw new ForbiddenException(barredPayerMessage(row.status));
    }
    await this.emitTermsAccepted(payerId, "reminder", ctx);
    return { terms_accepted: true };
  }

  private async emitTermsAccepted(
    payerId: string,
    source: "registration" | "reminder",
    ctx: RequestContext,
    tx?: Database,
  ): Promise<void> {
    await this.events.emit({
      event_name: "payer.terms_accepted",
      actor: { actor_type: "payer", actor_id: payerId },
      subject: { subject_type: "payer", subject_id: payerId },
      payload: { payer_id: payerId, source },
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
      idempotencyKey: `payer.terms_accepted:${payerId}`,
      ...(tx ? { tx } : {}),
    });
  }

  /**
   * Decrypt the company's own contact fields for the OWNER of the record. A ciphertext
   * that does not decrypt is a real incident, so it fails CLOSED with a generic 500 (the
   * same posture as `GET /payer/me`); the phone is masked to its last four digits and the
   * full number never leaves this method.
   */
  private decryptContact(profile: {
    gstNumberEnc: string | null;
    addressEnc: string | null;
    companyPhoneEnc: string | null;
    companyEmailEnc: string | null;
    contactPersonEnc: string | null;
  }): PayerCompanyContact {
    const dec = (cipher: string | null): string | null =>
      cipher === null ? null : this.pii.decrypt(cipher);
    let phone: string | null = null;
    try {
      phone = dec(profile.companyPhoneEnc);
    } catch {
      throw new NotFoundException("Company profile unavailable");
    }
    const digits = phone?.replace(/\D/g, "") ?? "";
    let gst: string | null = null;
    let address: string | null = null;
    let email: string | null = null;
    let contactPerson: string | null = null;
    try {
      gst = dec(profile.gstNumberEnc);
      address = dec(profile.addressEnc);
      email = dec(profile.companyEmailEnc);
      contactPerson = dec(profile.contactPersonEnc);
    } catch {
      throw new NotFoundException("Company profile unavailable");
    }
    return {
      gst_number: gst,
      company_phone_last4: digits.length >= 4 ? digits.slice(-4) : null,
      company_email: email,
      contact_person: contactPerson,
      address,
    };
  }
}

/** Drop `undefined` so a partial edit never overwrites a stored value with "absent". */
function stripUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/** The event payload's changed KEYS, from the fields the caller actually sent. */
function changedKeysOf(dto: PayerCompanyProfilePatchDto): CompanyChangedField[] {
  const map: ReadonlyArray<readonly [keyof PayerCompanyProfilePatchDto, CompanyChangedField]> = [
    ["gst_number", "gst_number"],
    ["address", "address"],
    ["website", "website"],
    ["phone", "phone"],
    ["email", "email"],
    ["contact_person", "contact_person"],
    ["hq_city", "hq_city"],
    ["hq_state", "hq_state"],
    ["industry", "industry"],
    ["company_size", "company_size"],
    ["hiring_locations", "hiring_locations"],
    ["agency_type", "agency_type"],
    ["operating_cities", "operating_cities"],
    ["recruiter_count", "recruiter_count"],
  ];
  return map.filter(([key]) => dto[key] !== undefined).map(([, field]) => field);
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}
