import type { PayerProfileVerificationStatus } from "@badabhai/db";
import {
  PUBLISH_EVIDENCE_SOURCES,
  type PublishEvidenceSource,
  type PublishedCompanyRow,
} from "./grandfather-verified.repository";

/**
 * #3285 ruling 3 (owner, 17 Dec 2026) — THE CORE of the one-time approval step
 * (`grandfather-verified-companies.cli.ts`). Kept apart from the CLI so the unit test drives it
 * with fakes: a dry run must write nothing, and every line must carry ids and counts only.
 *
 * THE RULE. Every company (employer or agency) that has EVER published a job, or has an open job
 * now, is marked `verified`. ONLY `pending` moves (a company with no profile row reads `pending`
 * and the PATCH path creates the row). Never touched, each listed by id for the owner:
 *  - `verified` (already done; a count only);
 *  - `rejected` and `suspended` approvals (an admin's decision);
 *  - an ACCOUNT an admin suspended (`payers.status = suspended`, ADR-0037): its frozen postings
 *    are evidence, but approving an account an admin froze would let it skip the gate when it is
 *    reinstated, so an admin decides it;
 *  - an archived account (the admin PATCH refuses it, 409);
 *  - a login that is an active team member of another org (not a company; the PATCH answers 404);
 *  - a company with rows in BOTH profile tables (the read and the write could disagree).
 * Re-running changes nothing: the second run finds no `pending` company left to move.
 */

export interface GrandfatherVerifiedDeps {
  /** Every company with publish evidence, in id order. */
  listPublishedCompanies(): Promise<PublishedCompanyRow[]>;
  /**
   * Apply only, inside the apply transaction: lock the companies' profile rows and return the
   * approval each has NOW (null = no profile row).
   */
  lockCurrentApproval(
    companyIds: readonly string[],
  ): Promise<Map<string, PayerProfileVerificationStatus | null>>;
  /** Apply only: the admin PATCH's write for `verification_status: verified` (row + audit + events). */
  verify(companyId: string): Promise<void>;
  /** One output line. Ids and counts only. */
  log(line: string): void;
}

export interface GrandfatherVerifiedSummary {
  readonly apply: boolean;
  /** Companies with any publish evidence. */
  readonly withEvidence: number;
  /** Companies each source found (a company can be found by several). */
  readonly bySource: Readonly<Record<PublishEvidenceSource, number>>;
  /** Companies ONLY that source found. */
  readonly onlyBySource: Readonly<Record<PublishEvidenceSource, number>>;
  /** Verified by this run (apply), or that would be (dry run). In id order. */
  readonly verified: readonly string[];
  /** Of `verified`, the ones with no profile row (the PATCH path creates it). */
  readonly withoutProfileRow: number;
  /** Of `verified`, the ones marked as test companies (#2755). */
  readonly testAccounts: number;
  readonly alreadyVerified: number;
  readonly rejected: readonly string[];
  readonly suspended: readonly string[];
  readonly accountSuspended: readonly string[];
  readonly archived: readonly string[];
  readonly teamLogins: readonly string[];
  readonly bothProfiles: readonly string[];
  /** Pending at the read, but no longer pending under the apply's lock: left as they are. */
  readonly changedSinceRead: readonly string[];
}

type Bucket =
  | "verify"
  | "already_verified"
  | "rejected"
  | "suspended"
  | "account_suspended"
  | "archived"
  | "team_login"
  | "both_profiles";

/** Where one company lands. The admin's decisions come first: a rejection is never re-read. */
export function bucketOf(row: PublishedCompanyRow): Bucket {
  if (row.verificationStatus === "verified") return "already_verified";
  if (row.verificationStatus === "rejected") return "rejected";
  if (row.verificationStatus === "suspended") return "suspended";
  if (row.payerStatus === "archived") return "archived";
  if (row.payerStatus === "suspended") return "account_suspended";
  if (row.isTeamLogin) return "team_login";
  if (row.hasBothProfiles) return "both_profiles";
  return "verify";
}

function zeroBySource(): Record<PublishEvidenceSource, number> {
  return Object.fromEntries(PUBLISH_EVIDENCE_SOURCES.map((s) => [s, 0])) as Record<
    PublishEvidenceSource,
    number
  >;
}

export async function grandfatherVerifiedCompanies(
  deps: GrandfatherVerifiedDeps,
  opts: { readonly apply: boolean },
): Promise<GrandfatherVerifiedSummary> {
  const rows = await deps.listPublishedCompanies();

  const bySource = zeroBySource();
  const onlyBySource = zeroBySource();
  const buckets: Record<Bucket, PublishedCompanyRow[]> = {
    verify: [],
    already_verified: [],
    rejected: [],
    suspended: [],
    account_suspended: [],
    archived: [],
    team_login: [],
    both_profiles: [],
  };
  for (const row of rows) {
    for (const s of row.sources) bySource[s] += 1;
    if (row.sources.length === 1) onlyBySource[row.sources[0]!] += 1;
    buckets[bucketOf(row)].push(row);
  }

  let toVerify = buckets.verify;
  const changedSinceRead: string[] = [];
  if (opts.apply && toVerify.length > 0) {
    const now = await deps.lockCurrentApproval(toVerify.map((r) => r.companyId));
    toVerify = toVerify.filter((r) => {
      const current = now.get(r.companyId) ?? null;
      if (current === null || current === "pending") return true;
      changedSinceRead.push(r.companyId);
      return false;
    });
  }

  const verified: string[] = [];
  let withoutProfileRow = 0;
  let testAccounts = 0;
  for (const row of toVerify) {
    const sources = row.sources.join(",");
    const noRow = row.verificationStatus === null ? " (no profile row: created)" : "";
    const test = row.isTestAccount ? " test_account" : "";
    if (opts.apply) {
      // Any failure throws out of here, and the CLI's one transaction rolls every write back.
      // The company id goes with it, so the operator knows which one stopped the run.
      try {
        await deps.verify(row.companyId);
      } catch (err) {
        throw new Error(
          `company ${row.companyId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      deps.log(
        `  ${row.companyId} ${row.role} pending -> verified (in the transaction)${test} ` +
          `sources=${sources}${noRow}`,
      );
    } else {
      deps.log(
        `  ${row.companyId} ${row.role} would be verified${test} sources=${sources}${noRow}`,
      );
    }
    verified.push(row.companyId);
    if (row.verificationStatus === null) withoutProfileRow += 1;
    if (row.isTestAccount) testAccounts += 1;
  }

  const ids = (b: Bucket) => buckets[b].map((r) => r.companyId);
  return {
    apply: opts.apply,
    withEvidence: rows.length,
    bySource,
    onlyBySource,
    verified,
    withoutProfileRow,
    testAccounts,
    alreadyVerified: buckets.already_verified.length,
    rejected: ids("rejected"),
    suspended: ids("suspended"),
    accountSuspended: ids("account_suspended"),
    archived: ids("archived"),
    teamLogins: ids("team_login"),
    bothProfiles: ids("both_profiles"),
    changedSinceRead,
  };
}

/**
 * The report's tail: every not-touched list by id, the evidence counts and one summary line. The
 * CLI prints it AFTER the transaction ends, so "APPLIED" is only ever said of a committed run.
 */
export function printGrandfatherSummary(
  s: GrandfatherVerifiedSummary,
  log: (line: string) => void,
): void {
  const list = (label: string, ids: readonly string[]): void => {
    log(`  ${label}: ${ids.length}`);
    for (const id of ids) log(`    ${id}`);
  };
  list("not touched, approval rejected", s.rejected);
  list("not touched, approval suspended", s.suspended);
  list("not touched, account suspended by an admin (an admin decides)", s.accountSuspended);
  list("not touched, account archived (the admin PATCH refuses it)", s.archived);
  list("not touched, a team login of another org (not a company)", s.teamLogins);
  list("not touched, rows in both profile tables (an admin decides)", s.bothProfiles);
  if (s.apply) list("not touched, no longer pending under the lock", s.changedSinceRead);

  const fmt = (r: Readonly<Record<PublishEvidenceSource, number>>) =>
    PUBLISH_EVIDENCE_SOURCES.map((src) => `${src}=${r[src]}`).join(" ");
  log(`  evidence by source (companies): ${fmt(s.bySource)}`);
  log(`  evidence ONLY from that source (companies): ${fmt(s.onlyBySource)}`);
  log(
    `  summary: ${s.apply ? "APPLIED (committed)" : "DRY RUN"} with_evidence=${s.withEvidence} ` +
      `${s.apply ? "verified" : "would_verify"}=${s.verified.length} ` +
      `(no_profile_row=${s.withoutProfileRow} test_accounts=${s.testAccounts}) ` +
      `already_verified=${s.alreadyVerified} rejected=${s.rejected.length} ` +
      `suspended=${s.suspended.length} account_suspended=${s.accountSuspended.length} ` +
      `archived=${s.archived.length} team_logins=${s.teamLogins.length} ` +
      `both_profiles=${s.bothProfiles.length}` +
      (s.apply
        ? ` changed_since_read=${s.changedSinceRead.length}`
        : " (nothing written; re-run with --apply)"),
  );
}
