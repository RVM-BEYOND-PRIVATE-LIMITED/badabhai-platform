import { Inject, Injectable } from "@nestjs/common";
import { sql as dsql } from "drizzle-orm";
import type { Database } from "@badabhai/db";
import { DATABASE } from "../../database/database.module";
import { ADMIN_DATA_SCOPE_ALL, companyScopeSql, type AdminDataScope } from "../admin-data-scope";
import type {
  AdminCandidatesSummary,
  AdminCompaniesSummary,
  AdminStudentsSummary,
  AdminStudentGroupFacet,
  CountBucket,
  FacetBucket,
  LabelledFacetBucket,
} from "./admin-directory-summary.dto";

type Row = Record<string, unknown>;

const asCount = (v: unknown) => Number(v ?? 0);

/**
 * SELECT-ONLY aggregate reads for the directory summary cards.
 *
 * The predicates mirror the owning list queries (root organisations only; every indexed
 * candidate; every moved student), so a card total and its list total cannot disagree.
 */
@Injectable()
export class AdminDirectorySummaryRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async companiesSummary(
    scope: AdminDataScope = ADMIN_DATA_SCOPE_ALL,
  ): Promise<AdminCompaniesSummary> {
    const rows = (await this.db.execute(dsql`
      WITH root AS (
        SELECT p.id, p.role, p.status,
               COALESCE(ep.verification_status, ap.verification_status, 'pending') AS verification_status,
               p.created_at
        FROM payers p
        LEFT JOIN employer_profiles ep ON ep.payer_id = p.id
        LEFT JOIN agency_profiles ap ON ap.payer_id = p.id
        WHERE NOT EXISTS (
          SELECT 1
          FROM payer_members pm
          INNER JOIN payer_orgs mo ON mo.id = pm.org_id
          WHERE pm.member_payer_id = p.id
            AND pm.status = 'active'
            AND mo.root_payer_id <> p.id
        )
        AND ${companyScopeSql(scope, dsql`p.id`)}
      )
      SELECT 'kind' AS dim, role::text AS key, count(*)::int AS count FROM root GROUP BY role
      UNION ALL
      SELECT 'status' AS dim, status::text AS key, count(*)::int AS count FROM root GROUP BY status
      UNION ALL
      SELECT 'verification' AS dim, verification_status::text AS key, count(*)::int AS count
      FROM root GROUP BY verification_status
      UNION ALL
      SELECT 'new_30d' AS dim, 'count' AS key, count(*)::int AS count FROM root
      WHERE created_at >= now() - interval '30 days'
    `)) as unknown as Row[];
    const by_dim = (dim: string): CountBucket[] =>
      rows
        .filter((r) => r.dim === dim)
        .map((r) => ({ key: String(r.key), count: asCount(r.count) }));
    const by_kind = by_dim("kind");
    const by_status = by_dim("status");
    const by_verification = by_dim("verification");
    return {
      total: by_kind.reduce((n, b) => n + b.count, 0),
      by_kind,
      by_status,
      by_verification,
      new_30d: asCount(rows.find((r) => r.dim === "new_30d")?.count),
    };
  }

  async candidatesSummary(): Promise<AdminCandidatesSummary> {
    const [
      summaryRows,
      tradeRows,
      roleRows,
      domainRows,
      cityRows,
      stateRows,
      languageRows,
      availabilityRows,
      shiftRows,
      educationRows,
      skillRows,
    ] = await Promise.all([
      this.db.execute(dsql`
        WITH idx AS (
          SELECT status, profile_status, resume_count, employer_sharing_consent, flagged,
                 deletion_scheduled_at, is_test_account, created_at,
                 EXISTS (
                  SELECT 1 FROM worker_institute_links il
                  WHERE il.worker_id = admin_candidate_index.worker_id AND il.status = 'active'
                ) AS institute_linked
          FROM admin_candidate_index
        ), totals AS (
          SELECT count(*)::int AS total,
                 count(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS new_30d,
                 count(*) FILTER (WHERE resume_count > 0)::int AS with_resume,
                 count(*) FILTER (WHERE employer_sharing_consent)::int AS sharing_consent,
                 count(*) FILTER (WHERE profile_status IN ('confirmed', 'complete'))::int AS profile_ready,
                 count(*) FILTER (WHERE flagged)::int AS flagged,
                 count(*) FILTER (WHERE deletion_scheduled_at IS NOT NULL)::int AS deletion_scheduled,
                 count(*) FILTER (WHERE is_test_account)::int AS is_test_account,
                 count(*) FILTER (WHERE institute_linked)::int AS institute_linked
          FROM idx
        )
        SELECT 'totals' AS dim, t.*
        FROM totals t
      `),
      this.db.execute(dsql`
        SELECT COALESCE(canonical_trade_id, '') AS id,
               COALESCE(trade_label, 'Unknown trade') AS label,
               count(*)::int AS count
        FROM admin_candidate_index
        WHERE canonical_trade_id IS NOT NULL
        GROUP BY 1, 2
        ORDER BY count(*) DESC, label
        LIMIT 60
      `),
      this.db.execute(dsql`
        SELECT COALESCE(canonical_role_id, '') AS id,
               COALESCE(role_label, 'Unknown role') AS label,
               count(*)::int AS count
        FROM admin_candidate_index
        WHERE canonical_role_id IS NOT NULL
        GROUP BY 1, 2
        ORDER BY count(*) DESC, label
        LIMIT 80
      `),
      this.db.execute(dsql`
        SELECT COALESCE(job_domain_id::text, '') AS id,
               COALESCE(domain_label, 'Unknown domain') AS label,
               count(*)::int AS count
        FROM admin_candidate_index
        WHERE job_domain_id IS NOT NULL
        GROUP BY 1, 2
        ORDER BY count(*) DESC, label
        LIMIT 40
      `),
      this.db.execute(dsql`
        SELECT current_city AS value, count(*)::int AS count
        FROM admin_candidate_index
        WHERE current_city IS NOT NULL AND current_city <> ''
        GROUP BY current_city ORDER BY count(*) DESC, current_city LIMIT 40
      `),
      this.db.execute(dsql`
        SELECT current_state AS value, count(*)::int AS count
        FROM admin_candidate_index
        WHERE current_state IS NOT NULL AND current_state <> ''
        GROUP BY current_state ORDER BY count(*) DESC, current_state LIMIT 40
      `),
      this.db.execute(dsql`
        SELECT lang AS value, count(*)::int AS count
        FROM admin_candidate_index, unnest(languages) AS lang
        WHERE lang IS NOT NULL AND lang <> ''
        GROUP BY lang ORDER BY count(*) DESC, lang LIMIT 30
      `),
      this.db.execute(dsql`
        SELECT availability_status AS value, count(*)::int AS count
        FROM admin_candidate_index
        WHERE availability_status IS NOT NULL AND availability_status <> ''
        GROUP BY availability_status ORDER BY count(*) DESC, availability_status LIMIT 20
      `),
      this.db.execute(dsql`
        SELECT shift_preference AS value, count(*)::int AS count
        FROM admin_candidate_index
        WHERE shift_preference IS NOT NULL AND shift_preference <> ''
        GROUP BY shift_preference ORDER BY count(*) DESC, shift_preference LIMIT 20
      `),
      this.db.execute(dsql`
        SELECT education_level AS value, count(*)::int AS count
        FROM admin_candidate_index
        WHERE education_level IS NOT NULL AND education_level <> ''
        GROUP BY education_level ORDER BY count(*) DESC, education_level LIMIT 20
      `),
      this.db.execute(dsql`
        SELECT skill AS value, count(*)::int AS count
        FROM admin_candidate_index, unnest(skills) AS skill
        WHERE skill IS NOT NULL AND skill <> ''
        GROUP BY skill ORDER BY count(*) DESC, skill LIMIT 40
      `),
    ]);

    const totals = ((summaryRows as unknown as Row[])[0] ?? {}) as Row;
    const labelled = (rows: unknown): LabelledFacetBucket[] =>
      (rows as Row[]).map((r) => ({
        id: String(r.id),
        value: String(r.id),
        label: String(r.label),
        count: asCount(r.count),
      }));
    const plain = (rows: unknown): FacetBucket[] =>
      (rows as Row[]).map((r) => ({ value: String(r.value), count: asCount(r.count) }));

    const idxRows = (await this.db.execute(dsql`
      SELECT 'status' AS dim, COALESCE(status, 'unknown')::text AS key, count(*)::int AS count
      FROM admin_candidate_index GROUP BY 2
      UNION ALL
      SELECT 'profile' AS dim, COALESCE(profile_status, 'none')::text AS key, count(*)::int AS count
      FROM admin_candidate_index GROUP BY 2
    `)) as unknown as Row[];
    const buckets = (dim: string): CountBucket[] =>
      idxRows
        .filter((r) => r.dim === dim)
        .map((r) => ({ key: String(r.key), count: asCount(r.count) }));

    return {
      total: asCount(totals.total),
      new_30d: asCount(totals.new_30d),
      by_status: buckets("status"),
      by_profile_status: buckets("profile"),
      quick: {
        with_resume: asCount(totals.with_resume),
        sharing_consent: asCount(totals.sharing_consent),
        profile_ready: asCount(totals.profile_ready),
        flagged: asCount(totals.flagged),
        deletion_scheduled: asCount(totals.deletion_scheduled),
        is_test_account: asCount(totals.is_test_account),
        institute_linked: asCount(totals.institute_linked),
      },
      facets: {
        trades: labelled(tradeRows),
        roles: labelled(roleRows),
        domains: labelled(domainRows),
        cities: plain(cityRows),
        states: plain(stateRows),
        languages: plain(languageRows),
        availability: plain(availabilityRows),
        shifts: plain(shiftRows),
        education: plain(educationRows),
        skills: plain(skillRows),
      },
    };
  }

  async studentsSummary(): Promise<AdminStudentsSummary> {
    const rows = (await this.db.execute(dsql`
      WITH moved AS (
        SELECT sv.worker_id, sv.visible, sv.batch_id, il.branch, il.course
        FROM student_visibility sv
        LEFT JOIN worker_institute_links il
          ON il.worker_id = sv.worker_id AND il.status = 'active'
      )
      SELECT 'total' AS dim, '' AS key, count(*)::int AS count,
             count(*) FILTER (WHERE visible)::int AS visible,
             count(*) FILTER (WHERE NOT visible)::int AS hidden
      FROM moved
      UNION ALL
      SELECT 'batch' AS dim, batch_id::text AS key, count(*)::int, count(*) FILTER (WHERE visible)::int,
             count(*) FILTER (WHERE NOT visible)::int
      FROM moved WHERE batch_id IS NOT NULL GROUP BY batch_id
      UNION ALL
      SELECT 'branch' AS dim, branch::text AS key, count(*)::int, count(*) FILTER (WHERE visible)::int,
             count(*) FILTER (WHERE NOT visible)::int
      FROM moved WHERE branch IS NOT NULL AND branch <> '' GROUP BY branch
      UNION ALL
      SELECT 'course' AS dim, course::text AS key, count(*)::int, count(*) FILTER (WHERE visible)::int,
             count(*) FILTER (WHERE NOT visible)::int
      FROM moved WHERE course IS NOT NULL AND course <> '' GROUP BY course
    `)) as unknown as Row[];

    const total = rows.find((r) => r.dim === "total");
    const groups = (dim: string): AdminStudentGroupFacet[] =>
      rows
        .filter((r) => r.dim === dim)
        .map((r) => ({
          value: String(r.key),
          count: asCount(r.count),
          visible: asCount(r.visible),
          hidden: asCount(r.hidden),
        }))
        .sort((a, b) => b.count - a.count);

    return {
      total: asCount(total?.count),
      visible: asCount(total?.visible),
      hidden: asCount(total?.hidden),
      import_runs: groups("batch"),
      branches: groups("branch"),
      courses: groups("course"),
    };
  }
}
