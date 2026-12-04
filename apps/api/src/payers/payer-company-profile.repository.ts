import { Inject, Injectable } from "@nestjs/common";
import { and, eq, inArray, lt, or, sql } from "drizzle-orm";
import {
  agencyProfiles,
  companyImportRows,
  employerProfiles,
  events,
  type Database,
  type PayerRole,
} from "@badabhai/db";
import type { CompanyProfileColumns } from "../admin/companies/admin-companies.repository";
import { restampCompanyDriveRequests } from "../campus-drives/campus-drive-feed-stamp";
import { DATABASE } from "../database/database.module";

/**
 * #3121 — when `payer.terms_accepted` started being emitted by registration. A registration
 * before this instant proved acceptance only through its `payer.company_profile_completed`
 * event. Set a little after this build was merged: a registration in between emits both, and a
 * company whose acceptance falls in a gap is simply asked again (a reminder, never a block).
 */
export const TERMS_EVENT_SINCE = new Date("2026-12-04T09:00:00.000Z");

/** The compulsory fields every registration event names (an edit names only what it changed). */
const REGISTRATION_EVENT_FIELDS = ["gst_number", "phone", "contact_person", "hq_city", "hq_state"];

/** Which registration fields a company record holds (presence only, never a value). */
export interface CompanyRecordFields {
  gst_number: boolean;
  phone: boolean;
  contact_person: boolean;
  hq_city: boolean;
  hq_state: boolean;
  industry: boolean;
  company_size: boolean;
  agency_type: boolean;
}

export type CompanyRecordStanding =
  | { kind: "employer" | "agent"; has: CompanyRecordFields }
  | { kind: null; has: null };

const filled = (v: string | null): boolean => v !== null && v.trim().length > 0;

/**
 * Data access for the SELF-SERVE company profile (job-portal parity,
 * `POST` / `GET /payer/company-profile`). The admin `AdminCompaniesRepository`
 * stays the admin path (audit + reasons); this is the payer path: same tables, no
 * audit row, the payer's own id only.
 *
 * GSTIN UNIQUENESS is enforced twice: the read check here (`gstHashTaken`, for the
 * 409 message) and the partial-unique `..._gst_number_hash_uq` index as the race
 * backstop (migration 0200). A 23505 escaping to the caller is mapped to the same
 * 409 by the service.
 */
@Injectable()
export class PayerCompanyProfileRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /**
   * The caller's own profile row. The contact columns come back as CIPHERTEXT and are
   * decrypted only by the service — this layer never holds plaintext.
   */
  async findProfile(
    role: PayerRole,
    payerId: string,
  ): Promise<
    | {
        website: string | null;
        hqCity: string | null;
        hqState: string | null;
        industry: string | null;
        companySize: string | null;
        hiringLocations: unknown;
        agencyType: string | null;
        operatingCities: unknown;
        recruiterCount: number | null;
        verificationStatus: string;
        updatedAt: Date;
        gstNumberEnc: string | null;
        addressEnc: string | null;
        companyPhoneEnc: string | null;
        companyEmailEnc: string | null;
        contactPersonEnc: string | null;
      }
    | undefined
  > {
    if (role === "employer") {
      const [row] = await this.db
        .select({
          website: employerProfiles.website,
          hqCity: employerProfiles.hqCity,
          hqState: employerProfiles.hqState,
          industry: employerProfiles.industry,
          companySize: employerProfiles.companySize,
          hiringLocations: employerProfiles.hiringLocations,
          verificationStatus: employerProfiles.verificationStatus,
          updatedAt: employerProfiles.updatedAt,
          gstNumberEnc: employerProfiles.gstNumberEnc,
          addressEnc: employerProfiles.addressEnc,
          companyPhoneEnc: employerProfiles.companyPhoneEnc,
          companyEmailEnc: employerProfiles.companyEmailEnc,
          contactPersonEnc: employerProfiles.contactPersonEnc,
        })
        .from(employerProfiles)
        .where(eq(employerProfiles.payerId, payerId))
        .limit(1);
      if (!row) return undefined;
      return {
        ...row,
        agencyType: null,
        operatingCities: [],
        recruiterCount: null,
      };
    }
    const [row] = await this.db
      .select({
        website: agencyProfiles.website,
        hqCity: agencyProfiles.hqCity,
        hqState: agencyProfiles.hqState,
        agencyType: agencyProfiles.agencyType,
        operatingCities: agencyProfiles.operatingCities,
        recruiterCount: agencyProfiles.recruiterCount,
        verificationStatus: agencyProfiles.verificationStatus,
        updatedAt: agencyProfiles.updatedAt,
        gstNumberEnc: agencyProfiles.gstNumberEnc,
        addressEnc: agencyProfiles.addressEnc,
        companyPhoneEnc: agencyProfiles.companyPhoneEnc,
        companyEmailEnc: agencyProfiles.companyEmailEnc,
        contactPersonEnc: agencyProfiles.contactPersonEnc,
      })
      .from(agencyProfiles)
      .where(eq(agencyProfiles.payerId, payerId))
      .limit(1);
    if (!row) return undefined;
    return {
      ...row,
      industry: null,
      companySize: null,
      hiringLocations: [],
    };
  }

  /**
   * True when a GSTIN hash is on file for ANY company but this one (both tables —
   * a legal entity registers once, whatever its role). Read-only; the partial-unique
   * index closes the race.
   */
  async gstHashTaken(hash: string, exceptPayerId: string): Promise<boolean> {
    const [inEmployer, inAgency] = await Promise.all([
      this.db
        .select({ payerId: employerProfiles.payerId })
        .from(employerProfiles)
        .where(eq(employerProfiles.gstNumberHash, hash))
        .limit(1),
      this.db
        .select({ payerId: agencyProfiles.payerId })
        .from(agencyProfiles)
        .where(eq(agencyProfiles.gstNumberHash, hash))
        .limit(1),
    ]);
    const holders = [...inEmployer, ...inAgency].map((r) => r.payerId);
    return holders.some((id) => id !== exceptPayerId);
  }

  /**
   * Whether ANY company record names this payer id (either profile table). The gate's
   * completeness check: no role needed, no row decrypted — existence only.
   */
  async hasProfileFor(payerId: string): Promise<boolean> {
    const [inEmployer, inAgency] = await Promise.all([
      this.db
        .select({ payerId: employerProfiles.payerId })
        .from(employerProfiles)
        .where(eq(employerProfiles.payerId, payerId))
        .limit(1),
      this.db
        .select({ payerId: agencyProfiles.payerId })
        .from(agencyProfiles)
        .where(eq(agencyProfiles.payerId, payerId))
        .limit(1),
    ]);
    return inEmployer.length > 0 || inAgency.length > 0;
  }

  /**
   * #3121 — the company record's standing for `GET /payer/me`: which record (employer or agency)
   * names this payer id, and which of the fields registration asks for it holds. Existence of
   * each column only (ciphertext or plaintext): nothing is decrypted, no value leaves this layer.
   * `kind: null` = no record at all (the same fact as {@link hasProfileFor} answering false).
   *
   * A company moved from Campus has a record with gaps (the import never writes the head-office
   * city/state, and writes the GSTIN only when Campus had a valid one), or none at all when the
   * import matched an existing account.
   */
  async companyRecordFor(payerId: string): Promise<CompanyRecordStanding> {
    const [employer] = await this.db
      .select({
        gst: employerProfiles.gstNumberEnc,
        phone: employerProfiles.companyPhoneEnc,
        contactPerson: employerProfiles.contactPersonEnc,
        hqCity: employerProfiles.hqCity,
        hqState: employerProfiles.hqState,
        industry: employerProfiles.industry,
        companySize: employerProfiles.companySize,
      })
      .from(employerProfiles)
      .where(eq(employerProfiles.payerId, payerId))
      .limit(1);
    if (employer) {
      return {
        kind: "employer",
        has: {
          gst_number: employer.gst !== null,
          phone: employer.phone !== null,
          contact_person: employer.contactPerson !== null,
          hq_city: filled(employer.hqCity),
          hq_state: filled(employer.hqState),
          industry: filled(employer.industry),
          company_size: filled(employer.companySize),
          agency_type: false,
        },
      };
    }
    const [agency] = await this.db
      .select({
        gst: agencyProfiles.gstNumberEnc,
        phone: agencyProfiles.companyPhoneEnc,
        contactPerson: agencyProfiles.contactPersonEnc,
        hqCity: agencyProfiles.hqCity,
        hqState: agencyProfiles.hqState,
        agencyType: agencyProfiles.agencyType,
      })
      .from(agencyProfiles)
      .where(eq(agencyProfiles.payerId, payerId))
      .limit(1);
    if (agency) {
      return {
        kind: "agent",
        has: {
          gst_number: agency.gst !== null,
          phone: agency.phone !== null,
          contact_person: agency.contactPerson !== null,
          hq_city: filled(agency.hqCity),
          hq_state: filled(agency.hqState),
          industry: false,
          company_size: false,
          agency_type: filled(agency.agencyType),
        },
      };
    }
    return { kind: null, has: null };
  }

  /**
   * #3121 — whether this payer is a company MOVED FROM CAMPUS: the Campus import placed a Campus
   * company on it (`company_import_rows`, kind `company`, state `created` or `matched`, the
   * account as `target_id`). A rolled-back placement no longer counts (its state is
   * `rolled_back`). Test batches count too (a pilot company is treated like a real one). One
   * indexed read (`company_import_rows_target_idx`).
   */
  async isMovedFromCampus(payerId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: companyImportRows.id })
      .from(companyImportRows)
      .where(
        and(
          eq(companyImportRows.targetId, payerId),
          eq(companyImportRows.kind, "company"),
          inArray(companyImportRows.state, ["created", "matched"]),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  /**
   * #3121 — whether this company has accepted the Terms of Service and Privacy Policy.
   *
   * Acceptance is an EVENT (there is no column): `payer.terms_accepted`, emitted by registration
   * and by the reminder. Registrations made before that event existed are recognised by their
   * `payer.company_profile_completed` event BEFORE {@link TERMS_EVENT_SINCE}: the registration
   * route refused to save without the terms box ticked, and its event always names every
   * compulsory field, which an edit (`PATCH`, same event name) rarely does. Reads one company's
   * own events through `events_subject_idx`.
   */
  async termsAccepted(payerId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.subjectType, "payer"),
          eq(events.subjectId, payerId),
          or(
            eq(events.eventName, "payer.terms_accepted"),
            and(
              eq(events.eventName, "payer.company_profile_completed"),
              lt(events.occurredAt, TERMS_EVENT_SINCE),
              sql`${events.payload}->'changed_fields' @> ${JSON.stringify(REGISTRATION_EVENT_FIELDS)}::jsonb`,
            ),
          ),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  /**
   * Create-or-update the caller's company record on the caller's transaction. An
   * employer writes `employer_profiles`, an agency `agency_profiles`.
   *
   * The GSTIN is always written here (compulsory on this route), so the drive-request
   * re-stamp runs unconditionally on the same `tx` — a new GSTIN is a standing change
   * Campus must see (the static standing-writers test pins this call).
   */
  async upsertProfile(
    role: PayerRole,
    payerId: string,
    columns: CompanyProfileColumns,
    tx: Database,
  ): Promise<void> {
    const now = new Date();
    if (role === "employer") {
      const {
        agencyType: _a,
        operatingCities: _o,
        recruiterCount: _r,
        ...employerColumns
      } = columns;
      await tx
        .insert(employerProfiles)
        .values({ payerId, ...employerColumns, updatedAt: now })
        .onConflictDoUpdate({
          target: employerProfiles.payerId,
          set: { ...employerColumns, updatedAt: now },
        });
      await restampCompanyDriveRequests(tx, payerId);
      return;
    }
    const { industry: _i, companySize: _c, hiringLocations: _h, ...agencyColumns } = columns;
    await tx
      .insert(agencyProfiles)
      .values({ payerId, ...agencyColumns, updatedAt: now })
      .onConflictDoUpdate({
        target: agencyProfiles.payerId,
        set: { ...agencyColumns, updatedAt: now },
      });
    await restampCompanyDriveRequests(tx, payerId);
  }
}
