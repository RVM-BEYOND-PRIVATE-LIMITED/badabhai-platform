import { Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { agencyProfiles, employerProfiles, type Database, type PayerRole } from "@badabhai/db";
import type { CompanyProfileColumns } from "../admin/companies/admin-companies.repository";
import { restampCompanyDriveRequests } from "../campus-drives/campus-drive-feed-stamp";
import { DATABASE } from "../database/database.module";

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
   * #3121 — the company record's standing for `GET /payer/me`: whether a record names this payer
   * id (the same existence fact as {@link hasProfileFor}) and whether that record holds a GSTIN.
   * Existence of the ciphertext or its hash only: nothing is decrypted, no value leaves this layer.
   *
   * A company moved from Campus without a GSTIN has a record with none (the import writes the
   * record and leaves the GSTIN empty); self-serve registration always writes one.
   */
  async companyRecordFor(payerId: string): Promise<{ hasProfile: boolean; hasGstin: boolean }> {
    const [inEmployer, inAgency] = await Promise.all([
      this.db
        .select({
          gstNumberEnc: employerProfiles.gstNumberEnc,
          gstNumberHash: employerProfiles.gstNumberHash,
        })
        .from(employerProfiles)
        .where(eq(employerProfiles.payerId, payerId))
        .limit(1),
      this.db
        .select({
          gstNumberEnc: agencyProfiles.gstNumberEnc,
          gstNumberHash: agencyProfiles.gstNumberHash,
        })
        .from(agencyProfiles)
        .where(eq(agencyProfiles.payerId, payerId))
        .limit(1),
    ]);
    const rows = [...inEmployer, ...inAgency];
    return {
      hasProfile: rows.length > 0,
      hasGstin: rows.some((r) => r.gstNumberEnc !== null || r.gstNumberHash !== null),
    };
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
