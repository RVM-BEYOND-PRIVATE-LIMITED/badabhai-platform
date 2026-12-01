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
  PayerCompanyProfileResponse,
} from "./payer-company-profile.dto";

/**
 * Self-serve company registration (job-portal parity) — the payer completes their OWN
 * company profile (`POST /payer/company-profile`), and reads it back (`GET`).
 *
 * The `payerId` arrives ONLY from the `PayerAuthGuard` principal (never the body), so
 * one company can never write another's record. `verification_status` is NOT writable
 * here — it stays `pending` until an admin verifies via the Companies surface (the
 * campus-drive gate is unchanged: verified + GSTIN on file).
 *
 * GSTIN is compulsory and globally unique: the read check gives the 409 its message
 * and the partial-unique `..._gst_number_hash_uq` index (migration 0200) closes the
 * race — a 23505 escaping the write maps to the same 409.
 *
 * PII: contact fields are encrypted before the write and never echoed (response and
 * event carry non-PII fields and presence flags only). The write + event commit in ONE
 * transaction (must-fix H3); the drive-request re-stamp lands last inside it.
 */
@Injectable()
export class PayerCompanyProfileService {
  constructor(
    private readonly payers: PayersRepository,
    private readonly profiles: PayerCompanyProfileRepository,
    private readonly pii: PiiCryptoService,
    private readonly events: EventsService,
  ) {}

  /** The caller's own company profile (non-PII + presence flags; never ciphertext). */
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
        profile_updated_at: null,
      };
    }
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
      has_gstin: profile.hasGst,
      has_company_contact: profile.hasContact,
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

    const gstHash = this.pii.hashGstin(dto.gst_number);
    if (await this.profiles.gstHashTaken(gstHash, payerId)) {
      throw new ConflictException("This GSTIN is already registered");
    }

    const enc = (v: string | null | undefined): string | null | undefined =>
      v === undefined ? undefined : v === null ? null : this.pii.encrypt(v);
    const columns = {
      gstNumberEnc: this.pii.encrypt(dto.gst_number),
      gstNumberHash: gstHash,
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
      "gst_number",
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
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}
