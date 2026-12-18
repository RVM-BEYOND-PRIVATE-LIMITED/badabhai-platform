import { sql } from "drizzle-orm";
import type { Database, PayerProfileVerificationStatus, PayerRole } from "@badabhai/db";

/**
 * #3285 ruling 3 (17 Dec 2026) — the READS of the one-time approval step: which companies have
 * EVER published a job or have an open job now, and what their approval says today. The write is
 * not here: it is the admin PATCH's own path (`grandfather-verified.writer.ts`).
 *
 * WHERE "EVER PUBLISHED" CAN BE READ, AND WHAT EACH SOURCE MISSES. No single one is complete, so
 * the step takes the UNION of four and the dry run prints what each one finds:
 *
 *  - `events` (the primary): the spine records every publish, in the same transaction as the
 *    write. A posting went live when `job_posting.created` or `job_posting.updated` carried
 *    `status` open (or paused, which only an open posting can reach), or a `job_posting.paused` /
 *    `job_posting.resumed`, or a `job_posting.closed` whose `previous_status` was open. It is the
 *    ONLY source that sees a Campus posting still held from BadaBhai workers (#2891): that
 *    posting opens with `job_posting.updated`, but `published_at` stays NULL until an admin
 *    turns worker visibility on. It misses rows written by SQL (seeds, the D4 converter).
 *  - `published_at`: stamped once, by the reach materialization of a first publish. NULL on a
 *    Campus-held posting, and on a live posting whose materialization failed (logged, not fatal).
 *  - `status`: what is live NOW (open or paused), plus a `suspended` posting whose
 *    `previous_status` was open or paused (the ADR-0037 freeze only takes live postings). There
 *    is no status-history table; the spine above is the history.
 *  - `agency_jobs`: an agency's own jobs live in `jobs` (ADR-0050; the `job_postings` twin has
 *    no `payer_id`). A `jobs` row is inserted already open (no draft state), so any row with a
 *    `payer_id` is a published job.
 *
 * WHOSE COMPANY. A posting's `payer_id` is the tenant key: the company's root with org tenancy
 * on, the posting login's own id with it off. A login that is an ACTIVE team member of an org it
 * does not found is not a company of its own (the admin Companies list's rule, `notTeamMember`),
 * so its evidence counts for that org's root.
 *
 * Ids, roles and closed statuses only: nothing here reads a name, an email or a phone.
 */

/** Where the evidence that a company published came from. */
export const PUBLISH_EVIDENCE_SOURCES = [
  "events",
  "published_at",
  "status",
  "agency_jobs",
] as const;
export type PublishEvidenceSource = (typeof PUBLISH_EVIDENCE_SOURCES)[number];

export interface PublishedCompanyRow {
  companyId: string;
  role: PayerRole;
  /** `payers.status`: an archived company is read-only to the admin PATCH. */
  payerStatus: string;
  /** The approval as the admin Companies list reads it; null = no profile row (reads `pending`). */
  verificationStatus: PayerProfileVerificationStatus | null;
  /** The company is itself an active team login of another org (the PATCH cannot reach it). */
  isTeamLogin: boolean;
  /**
   * Rows in BOTH profile tables. The approval read prefers the employer row, but the PATCH writes
   * the table the company's role names, so such a company is left for an admin to look at.
   */
  hasBothProfiles: boolean;
  /** `payers.is_test_account` (#2755): reported as a count, still treated like any company. */
  isTestAccount: boolean;
  sources: PublishEvidenceSource[];
}

export class GrandfatherVerifiedRepository {
  constructor(private readonly db: Database) {}

  /** Every company with any publish evidence, in id order. */
  async listPublishedCompanies(db: Database = this.db): Promise<PublishedCompanyRow[]> {
    const rows = (await db.execute(sql`
      WITH evidence AS (
        SELECT e.payer_id, 'events'::text AS source
          FROM (
            SELECT jp.payer_id
              FROM events ev
              JOIN job_postings jp ON jp.id = ev.subject_id
             WHERE ev.subject_type = 'job_posting'
               AND jp.payer_id IS NOT NULL
               AND (
                 (ev.event_name IN ('job_posting.created', 'job_posting.updated')
                    AND ev.payload->>'status' IN ('open', 'paused'))
                 OR ev.event_name IN ('job_posting.paused', 'job_posting.resumed')
                 OR (ev.event_name = 'job_posting.closed'
                    AND ev.payload->>'previous_status' = 'open')
               )
          ) e
        UNION
        SELECT jp.payer_id, 'published_at'
          FROM job_postings jp
         WHERE jp.payer_id IS NOT NULL AND jp.published_at IS NOT NULL
        UNION
        SELECT jp.payer_id, 'status'
          FROM job_postings jp
         WHERE jp.payer_id IS NOT NULL
           AND (jp.status IN ('open', 'paused')
                OR (jp.status = 'suspended' AND jp.previous_status IN ('open', 'paused')))
        UNION
        SELECT j.payer_id, 'agency_jobs'
          FROM jobs j
         WHERE j.payer_id IS NOT NULL
      ),
      -- The team-login rule (here and in is_team_login below) is a SQL copy of the admin
      -- Companies list's private notTeamMember() (admin-companies.repository.ts): an ACTIVE
      -- membership of an org whose root is another login. Keep the two in step.
      company_evidence AS (
        SELECT COALESCE(
                 (SELECT o.root_payer_id
                    FROM payer_members m
                    JOIN payer_orgs o ON o.id = m.org_id
                   WHERE m.member_payer_id = ev.payer_id
                     AND m.status = 'active'
                     AND o.root_payer_id <> ev.payer_id
                   ORDER BY o.root_payer_id
                   LIMIT 1),
                 ev.payer_id
               ) AS company_id,
               ev.source
          FROM evidence ev
      )
      SELECT p.id::text AS company_id,
             p.role AS role,
             p.status AS payer_status,
             COALESCE(ep.verification_status, ap.verification_status) AS verification_status,
             EXISTS (
               SELECT 1
                 FROM payer_members m
                 JOIN payer_orgs o ON o.id = m.org_id
                WHERE m.member_payer_id = p.id
                  AND m.status = 'active'
                  AND o.root_payer_id <> p.id
             ) AS is_team_login,
             (ep.payer_id IS NOT NULL AND ap.payer_id IS NOT NULL) AS has_both_profiles,
             p.is_test_account AS is_test_account,
             array_agg(DISTINCT ce.source ORDER BY ce.source) AS sources
        FROM company_evidence ce
        JOIN payers p ON p.id = ce.company_id
        LEFT JOIN employer_profiles ep ON ep.payer_id = p.id
        LEFT JOIN agency_profiles ap ON ap.payer_id = p.id
       GROUP BY p.id, p.role, p.status, p.is_test_account, ep.payer_id, ap.payer_id,
                ep.verification_status, ap.verification_status
       ORDER BY p.id
    `)) as unknown as Array<{
      company_id: string;
      role: PayerRole;
      payer_status: string;
      verification_status: PayerProfileVerificationStatus | null;
      is_team_login: boolean;
      has_both_profiles: boolean;
      is_test_account: boolean;
      sources: PublishEvidenceSource[] | string;
    }>;
    return rows.map((r) => ({
      companyId: r.company_id,
      role: r.role,
      payerStatus: r.payer_status,
      verificationStatus: r.verification_status,
      isTeamLogin: r.is_team_login,
      hasBothProfiles: r.has_both_profiles,
      isTestAccount: r.is_test_account,
      sources: parseTextArray(r.sources),
    }));
  }

  /**
   * Lock the given companies' profile rows (FOR UPDATE) and return, for each id, the approval it
   * has NOW (null = still no profile row). Called inside the apply transaction, so an admin's
   * PATCH that lands between the read above and the write waits for the commit and wins after it.
   */
  async lockCurrentApproval(
    tx: Database,
    companyIds: readonly string[],
  ): Promise<Map<string, PayerProfileVerificationStatus | null>> {
    const out = new Map<string, PayerProfileVerificationStatus | null>(
      companyIds.map((id) => [id, null]),
    );
    if (companyIds.length === 0) return out;
    const ids = sql`ARRAY[${sql.join(
      companyIds.map((id) => sql`${id}`),
      sql`, `,
    )}]::uuid[]`;
    // Agency first, employer last: the employer row wins, as in the admin list's COALESCE.
    for (const table of ["agency_profiles", "employer_profiles"] as const) {
      const rows = (await tx.execute(sql`
        SELECT payer_id::text AS payer_id, verification_status
          FROM ${sql.identifier(table)}
         WHERE payer_id = ANY(${ids})
         ORDER BY payer_id
           FOR UPDATE
      `)) as unknown as Array<{
        payer_id: string;
        verification_status: PayerProfileVerificationStatus;
      }>;
      for (const r of rows) out.set(r.payer_id, r.verification_status);
    }
    return out;
  }

  /**
   * The ACTIVE admins whose role may edit companies, most recent sign-in first: what a dry run
   * without `--admin-id` prints so the owner can find their own id. Id, role and sign-in time only.
   */
  async listApplyingAdmins(
    roles: readonly string[],
    db: Database = this.db,
  ): Promise<Array<{ id: string; role: string; lastLoginAt: string | null }>> {
    if (roles.length === 0) return [];
    const rows = (await db.execute(sql`
      SELECT id::text AS id, role, to_char(last_login_at AT TIME ZONE 'Asia/Kolkata',
             'YYYY-MM-DD HH24:MI') AS last_login_at
        FROM admin_users
       WHERE status = 'active'
         AND role IN (${sql.join(
           roles.map((r) => sql`${r}`),
           sql`, `,
         )})
       ORDER BY last_login_at DESC NULLS LAST, id
    `)) as unknown as Array<{ id: string; role: string; last_login_at: string | null }>;
    return rows.map((r) => ({ id: r.id, role: r.role, lastLoginAt: r.last_login_at }));
  }

  /** The admin the apply runs as: id, role and status only. */
  async findAdmin(
    adminId: string,
    db: Database = this.db,
  ): Promise<{ id: string; role: string; status: string } | undefined> {
    const rows = (await db.execute(sql`
      SELECT id::text AS id, role, status FROM admin_users WHERE id = ${adminId}::uuid
    `)) as unknown as Array<{ id: string; role: string; status: string }>;
    return rows[0];
  }
}

/** postgres.js returns a text[] as an array; a driver that hands back `{a,b}` text is parsed. */
function parseTextArray<T extends string>(value: T[] | string): T[] {
  if (Array.isArray(value)) return value;
  const inner = value.replace(/^\{|\}$/g, "");
  return (inner === "" ? [] : inner.split(",")) as T[];
}
