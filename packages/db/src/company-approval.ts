import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

import type { PayerProfileVerificationStatus } from "./schema";

/**
 * #3285 (owner rulings 17 Dec 2026) — A COMPANY'S ADMIN APPROVAL, IN ONE PLACE.
 *
 * A company's approval is the `verification_status` on its company record: `employer_profiles` for
 * an employer, `agency_profiles` for an agency, each keyed by the org's root payer id. The admin
 * Companies surface reads it as `coalesce(employer, agency, 'pending')` (`AdminCompaniesRepository`),
 * and so does every reader here: a company with no profile row is `pending`, the column default.
 *
 * WHOSE RECORD. A job's `payer_id` is the tenant key, which is the org root only while
 * `PAYER_ORG_TENANCY_MODE=on`; off or shadow, a team member's job carries the member's own login.
 * So a login's state is read from every record it answers to (its own, and the root's of each
 * ACTIVE team membership in another login's org), WORST FIRST:
 *   - any of them `suspended`, else any `rejected`: that state. A rejected or suspended company
 *     cannot lend itself an approval by joining a verified company's team, and a team member
 *     cannot escape its org's rejection through a record of its own (security review, #3285 M1);
 *   - else, for a team member, its org's record (the most recently accepted membership, as tenancy
 *     chooses; `pending` when that org has no record), never its own;
 *   - else its own record, else `pending`.
 * An agency twin (`job_postings.sync_source`) has no `payer_id`; its owner is the source agency
 * job's. A NULL owner (an ops posting) reads `pending`.
 *
 * Two rules hang off it, both behind `COMPANY_APPROVAL_GATE_ENABLED` (the services decide whether
 * the switch is on; nothing here reads config):
 *
 *   1. PUBLISH (ruling 2): only an APPROVED company may put a job live. `apps/api`'s
 *      `CompanyApprovalService` is the one gate.
 *   2. HIDE (ruling 5): a `rejected` or `suspended` company's open jobs are hidden from every
 *      worker and student read — never closed, so approving the company again brings them back.
 *      {@link postingCompanyShown} is the one SQL spelling. `pending` does NOT hide: a pending company
 *      cannot publish, and a Campus post it already has waits for the admin as it does today.
 */

/** The one state that may publish. */
export const APPROVED_COMPANY_STATUS = "verified" satisfies PayerProfileVerificationStatus;

/**
 * The states whose open jobs no worker or student sees. Positive membership: a state added to the
 * CHECK later hides nothing until someone lists it here (the gate on publishing still refuses it,
 * because only {@link APPROVED_COMPANY_STATUS} publishes).
 */
export const HIDDEN_COMPANY_STATUSES = [
  "rejected",
  "suspended",
] as const satisfies readonly PayerProfileVerificationStatus[];

/** May a company in this state publish? `undefined` / `null` (no profile row) is `pending`: no. */
export function isCompanyApproved(
  status: PayerProfileVerificationStatus | null | undefined,
): boolean {
  return status === APPROVED_COMPANY_STATUS;
}

/** Are this company's open jobs hidden from workers and students? */
export function companyJobsHidden(
  status: PayerProfileVerificationStatus | null | undefined,
): boolean {
  return (HIDDEN_COMPANY_STATUSES as readonly string[]).includes(status ?? "pending");
}

/** Literal, not bound: a closed compile-time vocabulary, so the statement text is stable. */
const HIDDEN_LITERALS = HIDDEN_COMPANY_STATUSES.map((s) => `'${s}'`).join(", ");

/** A SQL alias spliced into a raw statement: checked. */
const SQL_ALIAS = /^[a-z_][a-z0-9_]*$/;

/** The active team memberships of a login in ANOTHER login's org, joined to that org's records. */
function teamRecords(payerId: SQLWrapper): SQL {
  return sql`payer_members tpm JOIN payer_orgs tpo ON tpo.id = tpm.org_id LEFT JOIN employer_profiles tep ON tep.payer_id = tpo.root_payer_id LEFT JOIN agency_profiles tap ON tap.payer_id = tpo.root_payer_id WHERE tpm.member_payer_id = ${payerId} AND tpm.status = 'active' AND tpo.root_payer_id <> ${payerId}`;
}

/**
 * THE ONE SQL SPELLING of a login's approval state (see WHOSE RECORD above): the worst hiding state
 * among its own record and its team orgs' records; else its team org's record (or `pending`); else
 * its own; else `pending`. Primary-key probes plus indexed membership probes
 * (`payer_members_member_payer_id_idx`).
 */
export function companyVerificationStatusSql(payerId: SQLWrapper): SQL {
  const worst = sql`(SELECT cs.s FROM (SELECT ep.verification_status AS s FROM employer_profiles ep WHERE ep.payer_id = ${payerId} UNION ALL SELECT ap.verification_status FROM agency_profiles ap WHERE ap.payer_id = ${payerId} UNION ALL SELECT coalesce(tep.verification_status, tap.verification_status) FROM ${teamRecords(payerId)}) cs WHERE cs.s IN (${sql.raw(HIDDEN_LITERALS)}) ORDER BY (cs.s = 'suspended') DESC LIMIT 1)`;
  const team = sql`(SELECT coalesce(tep.verification_status, tap.verification_status, 'pending') FROM ${teamRecords(payerId)} ORDER BY tpm.accepted_at DESC NULLS LAST, tpm.id LIMIT 1)`;
  const own = sql`(SELECT ep.verification_status FROM employer_profiles ep WHERE ep.payer_id = ${payerId}), (SELECT ap.verification_status FROM agency_profiles ap WHERE ap.payer_id = ${payerId})`;
  return sql`coalesce(${worst}, ${team}, ${own}, 'pending')`;
}

/**
 * WHEN the records {@link companyVerificationStatusSql} reads last changed: the latest `updated_at`
 * of the login's own employer / agency record, of the record of any org it is an active team member
 * of, and of any of its memberships (joining or leaving a team changes whose record it reads). NULL
 * when it has none. An admin's approval change bumps it (the
 * `PATCH /admin/companies/:id` upsert stamps `updated_at`), so a delta read (Campus's
 * `changed_since` pull) that folds it into its change time re-sends a company's jobs the moment
 * the company is rejected, suspended or approved again, without writing to a posting.
 */
export function companyRecordChangedAtSql(payerId: SQLWrapper): SQL {
  return sql`(SELECT max(cu.updated_at) FROM (SELECT ep.updated_at FROM employer_profiles ep WHERE ep.payer_id = ${payerId} UNION ALL SELECT ap.updated_at FROM agency_profiles ap WHERE ap.payer_id = ${payerId} UNION ALL SELECT coalesce(tep.updated_at, tap.updated_at) FROM payer_members tpm JOIN payer_orgs tpo ON tpo.id = tpm.org_id LEFT JOIN employer_profiles tep ON tep.payer_id = tpo.root_payer_id LEFT JOIN agency_profiles tap ON tap.payer_id = tpo.root_payer_id WHERE tpm.member_payer_id = ${payerId} AND tpm.status = 'active' AND tpo.root_payer_id <> ${payerId} UNION ALL SELECT mm.updated_at FROM payer_members mm WHERE mm.member_payer_id = ${payerId}) cu)`;
}

/**
 * THE ONE SQL SPELLING of rule 2 (HIDE) for a `job_postings` row: TRUE unless the company that owns
 * it is `rejected` or `suspended`. The owner is `payer_id`, or for an agency twin (no `payer_id`)
 * the source agency job's. Put it beside `status = 'open'` / `hidden_at IS NULL` (and the
 * audience) on a worker or student read; never in the reach materialization, which keeps its rows
 * so approving the company again brings its jobs straight back.
 *
 * `enabled: false` (the switch off) answers `undefined`, which a drizzle `and(...)` drops: the
 * statement is byte-identical to the one before #3285. The default renders the unaliased
 * `job_postings` columns; a raw statement uses {@link andPostingCompanyShown} with its alias.
 */
export function postingCompanyShown(alias: string | undefined, enabled: boolean): SQL | undefined {
  if (!enabled) return undefined;
  const t = alias === undefined ? "job_postings" : checkedAlias(alias);
  return shownFor(
    sql.raw(
      `coalesce(${t}.payer_id, (SELECT cj.payer_id FROM jobs cj WHERE cj.id = ${t}.source_job_id))`,
    ),
  );
}

/**
 * {@link postingCompanyShown} for a `jobs` row (an agency job, or a legacy seed row with no owner,
 * which is never hidden). The owner is `jobs.payer_id`.
 */
export function jobCompanyShown(alias: string | undefined, enabled: boolean): SQL | undefined {
  if (!enabled) return undefined;
  const t = alias === undefined ? "jobs" : checkedAlias(alias);
  return shownFor(sql.raw(`${t}.payer_id`));
}

/**
 * {@link postingCompanyShown} for a RAW statement: ` AND (…)` to append after another condition,
 * or nothing at all while the switch is off, so the statement text is unchanged.
 */
export function andPostingCompanyShown(alias: string, enabled: boolean): SQL {
  const shown = postingCompanyShown(alias, enabled);
  return shown === undefined ? sql`` : sql` AND ${shown}`;
}

function shownFor(owner: SQL): SQL {
  return sql`(${companyVerificationStatusSql(owner)} NOT IN (${sql.raw(HIDDEN_LITERALS)}))`;
}

function checkedAlias(alias: string): string {
  if (!SQL_ALIAS.test(alias)) throw new Error(`company approval: bad SQL alias ${alias}`);
  return alias;
}

/**
 * A raw statement's "is this posting hidden" fact, extended: append it inside the parentheses of
 * `(<alias>.hidden_at IS NOT NULL${…})`. Switch on, ` OR NOT (company shown)`, so a rejected or
 * suspended company's posting reads as hidden; off, nothing, so the statement text is the one
 * before #3285. The Campus apply and Group-1 gates read it as their `hidden` fact.
 */
export function orPostingCompanyHidden(alias: string, enabled: boolean): SQL {
  const shown = postingCompanyShown(alias, enabled);
  return shown === undefined ? sql`` : sql` OR NOT ${shown}`;
}
