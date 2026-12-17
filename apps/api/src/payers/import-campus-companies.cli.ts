/**
 * #2754 items 4 to 14 — import companies from BadaBhai Campus.
 *
 *   pnpm --filter @badabhai/api build
 *   node apps/api/dist/payers/import-campus-companies.cli.js --bundle <folder> [--plan-quota <file>]
 *   node apps/api/dist/payers/import-campus-companies.cli.js --bundle <folder> --apply \
 *        --batch <key> --run-by <label> [--test | --rehearsal] [--agents <file>]
 *   node apps/api/dist/payers/import-campus-companies.cli.js --write-synthetic <empty folder> \
 *        --companies 3 --seed pilot-1 [--phones <file>]
 *
 * INPUT is the export bundle of RVMBeyond_jobportal#156 (`docs/api/company-export-bundle.md`),
 * NEVER the Campus database. The bundle is checked end to end before anything else happens: the
 * manifest's format and version, each file's sha256 and record count, every record's shape, and
 * every cross-file reference (`read-bundle.ts`).
 *
 * DRY RUN BY DEFAULT: it prints what an import would do, as counts and reason codes per company
 * keyed by the Campus source id. It never prints a name, phone, email or GSTIN.
 *
 * APPLY (#2754 items 6 and 9 so far: company accounts, then balances). Opens (or resumes) the
 * named batch and places
 * every company on a BadaBhai account, one transaction per company, matching an existing account
 * by phone, then e-mail, then GSTIN before creating one. A second run of the same batch over the
 * same bundle adds nothing. `--test` marks every placed company a test account with reason
 * `pilot_test` (our own dummy companies, ruling 17 Nov 2026), `--rehearsal` with reason
 * `rehearsal`. `--agents` is a JSON array of Campus company source ids the placement team named
 * as agencies or contractors (created as `agent`). It refuses until migration `company_import` is
 * applied. Then each company's unused Campus balance becomes ONE `migrated` credit lot per bundle
 * line (`campus_conversion:<line key>`, once ever), valid `--credit-validity-days` (default 90,
 * owner ruling 3 Dec 2026: 90 days from the switch-over day; floor 30). Then each live Campus job becomes a posting through
 * Campus's own creator (`createForCampus`, origin `campus_imported`), held from BadaBhai workers
 * until an admin opens it (#2891), with the RVM approval recorded.
 *
 * THE JOBS STEP RUNS ONLY WITH `--worker-hold-live`, AND ONLY WHEN #2891's TABLE EXISTS. The table
 * exists from the moment its migration is applied, which is BEFORE the API that honours the hold
 * (#2903) is deployed; in that window a `both` posting would reach every matching BadaBhai worker
 * through the deployed API even though its `off` row is written. So the operator passes
 * `--worker-hold-live` only after checking that the production build contains #2903: read the
 * build sha from the production /health and run
 * `git merge-base --is-ancestor fdabdc17b4167deaaf26f3c297fb1ffba797ec78 <build sha>` (#2903). Without the flag the jobs step
 * prints that it is waiting and imports no job. A created posting that is not held is closed and
 * the step stops.
 *
 * Then, only when the jobs step ran, each open application of a moved job moves onto its posting
 * with its stage (#2754 item 8): a moved or linked RVM student, or an outside candidate who already
 * has a consenting BadaBhai account on that phone; everyone else is held with no personal detail.
 * A contact the company had opened on Campus is carried over, opened for good and free (item 9).
 * Then each placed company gets #2750's welcome credits, once ever (item 10; owner ruling 9 Dec
 * 2026, #3121): every placed company that is not barred, on move day, valid `--credit-validity-days`
 * like its converted credits, when `credit_rules` is on for it. The sign-up grant never fires.
 * The batch is marked `applied` once a run has been through every step (jobs and applications
 * included); a run without `--worker-hold-live` leaves it `applying`.
 *
 * `--refresh-details` (#3272, owner ruling 17 Dec 2026), for a LATER batch: each company an
 * earlier batch CREATED gets its name, contact person, city and GSTIN from this bundle, each only
 * where nobody changed it on BadaBhai since (company or admin, read from the event trail). Never
 * the sign-in phone or e-mail; an empty Campus value never clears one; a GSTIN another company
 * holds is skipped. One `payer.campus_details_refreshed` (keys only) per changed company. Not
 * undone by `--rollback`. See `campus-import/refresh-details.ts`.
 *
 * PRECHECK (#3121 items 3 and 9), read only, before move day:
 *   node apps/api/dist/payers/import-campus-companies.cli.js --precheck --bundle <folder> [--out <empty folder>]
 * For every company: a new account, the existing account it would join (by phone, then e-mail), or
 * an exception. Writes `precheck.csv`, `gstin_clashes.csv` (a GSTIN already on a BadaBhai company:
 * never merged, an admin decides) and `no_phone.csv` (no usable sign-in phone). One READ ONLY
 * transaction; ids and codes only.
 *
 * REPORT (#2754 item 11), read only:
 *   node apps/api/dist/payers/import-campus-companies.cli.js --report --batch <key>  *        --bundle <the same folder> [--plan-quota <file>] [--out <empty folder>]
 * For every company of the bundle, Campus's side (from the bundle, by the import's own rules) next
 * to BadaBhai's (the ledger and the real rows it names), written as `companies.csv`, `jobs.csv` and
 * `differences.csv` (`verify-report.ts`). It refuses a bundle other than the one the batch was
 * opened with. Exit code 2 when any difference is unexplained: the runbook stops there.
 *
 * ROLLBACK (#2754 item 14), a write, under the same ops guard as `--apply`:
 *   node apps/api/dist/payers/import-campus-companies.cli.js --rollback --batch <key> --run-by <label>
 * Ends the opened contacts and removes the applications the batch moved, closes its postings,
 * takes back what its converted lots still hold, and archives the accounts it created unless they
 * are in use on their own (`rollback.ts`). Accounts it only matched are kept. Run it again after a
 * stop: it continues. The batch ends `rolled_back` and its key is spent.
 *
 * NOTIFY (#2787), after a clean report:
 *   node apps/api/dist/payers/import-campus-companies.cli.js --notify --batch <key> --signin-url <https address>
 *   node apps/api/dist/payers/import-campus-companies.cli.js --notify --send --batch <key> --run-by <label> \
 *        --signin-url <https address> [--sms-template-id <approved DLT template>]
 * Tells each company the batch placed (created or matched) how to sign in on BadaBhai: an email
 * always, an SMS to a proven phone once an approved template id is passed. Without `--send` it is
 * a read-only preview of what would go out. Once per company per channel, ever (`company_import_notices`);
 * a failed or skipped notice is tried again by the next `--send` run (`move-notice.ts`). Exit code 2
 * when any delivery failed. It refuses until migration `company_import_notices` is applied.
 *
 * TARGET SAFETY: `--apply` goes through the shared ops guard — a write to a production-like
 * database needs `--i-am-authorised-to-write-to-production` AND
 * `OPS_ALLOW_PRODUCTION=import-campus-companies`. Under D15 Prakash runs it in production.
 *
 * `--write-synthetic` writes a bundle of dummy companies in the same format, for the pilot of our
 * own dummy companies and for rehearsals. `--phones` is a JSON array of 10-digit numbers for the
 * owners, so a pilot can receive real SMS codes on our own team's phones.
 *
 * `--plan-quota` is a JSON object of Campus plan code to CV-view quota, used only for
 * `paid_plan_never_posted` lines; a plan code missing from it is an exception, never a guess.
 */
import { readFileSync } from "node:fs";
import { StorageService } from "../storage/storage.service";
import { PayerLogoRepository } from "./payer-logo.repository";
import { fetchLogoOverHttps, formatLogoSummary, importLogos } from "./campus-import/import-logos";
import { parseArgs } from "node:util";
import { loadServerConfig, type ServerConfig } from "@badabhai/config";
import { PRODUCTION_WRITE_FLAG, createDbClient, enforceOpsGuard } from "@badabhai/db";
import { PiiCryptoService } from "../common/pii-crypto.service";
import { NameTokenService } from "../admin/candidate-index/name-token.service";
import { EventsRepository } from "../events/events.repository";
import { EventsService } from "../events/events.service";
import { PayersRepository } from "./payers.repository";
import { PayerOrgsRepository } from "./payer-orgs.repository";
import { PayerPhoneProofsRepository } from "./payer-phone-proofs.repository";
import { readCampusBundle } from "./campus-import/read-bundle";
import { buildImportPlan, type ImportPlan } from "./campus-import/plan";
import { writeSyntheticBundle } from "./campus-import/synthetic-bundle";
import { importCompanies, type CompanyImportSummary } from "./campus-import/import-companies";
import {
  importBalances,
  DEFAULT_CONVERTED_VALIDITY_DAYS,
  MIN_CONVERTED_VALIDITY_DAYS,
  type BalanceImportSummary,
} from "./campus-import/import-balances";
import {
  CampusImportRefusal,
  findBatch,
  importLedgerExists,
  markBatchApplied,
  openBatch,
} from "./campus-import/import-ledger.repository";
import { rollbackCompanyImport, type RollbackSummary } from "./campus-import/rollback";
import {
  compareSides,
  readBadaBhaiFacts,
  REPORT_FILES,
  writeReportFiles,
  type VerificationReport,
} from "./campus-import/verify-report";
import {
  importJobs,
  workerVisibilityTableExists,
  type JobImportSummary,
} from "./campus-import/import-jobs";
import { buildJobImportDeps, buildRollbackDeps, buildWelcomeCredits } from "./campus-import/job-import-wiring";
import { offerWelcomeCredits } from "./campus-import/import-welcome";
import { PRECHECK_FILES, formatPrecheck, precheckCompanies, writePrecheckFiles } from "./campus-import/precheck";
import {
  moveNoticeLogExists,
  notifyMovedCompanies,
  parseSignInUrl,
  type MoveNoticeSummary,
} from "./campus-import/move-notice";
import { EmailNotificationService } from "../notifications/email-notification.service";
import { Fast2SmsProvider } from "../sms/fast2sms.provider";
import {
  importApplications,
  type ApplicationImportSummary,
} from "./campus-import/import-applications";

export const IMPORT_CAMPUS_COMPANIES_SCRIPT = "import-campus-companies";

export type ImportCampusCompaniesArgs =
  | { mode: "plan"; bundle: string; planQuota: Record<string, number> }
  | {
      mode: "apply";
      bundle: string;
      planQuota: Record<string, number>;
      batch: string;
      runBy: string;
      testReason: "pilot_test" | "rehearsal" | null;
      agents: string[];
      creditValidityDays: number;
      workerHoldLive: boolean;
      /** #3272 — refresh earlier-created companies' details (`--refresh-details`). */
      refreshDetails: boolean;
    }
  | { mode: "synthetic"; out: string; companies: number; seed: string; phones: string[] }
  | { mode: "report"; bundle: string; planQuota: Record<string, number>; batch: string; out: string }
  | { mode: "precheck"; bundle: string; out: string }
  | { mode: "rollback"; batch: string; runBy: string }
  | {
      mode: "notify";
      batch: string;
      send: boolean;
      runBy: string;
      signInUrl: string;
      smsTemplateId: string | null;
    };

const BATCH_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/;

function readJson(path: string, what: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`${what}: cannot read ${path} as JSON`);
  }
}

/** Strict argv parsing: an unknown or malformed flag is an error, never a guess. */
export function parseImportCampusCompaniesArgs(argv: readonly string[]): ImportCampusCompaniesArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      bundle: { type: "string" },
      "plan-quota": { type: "string" },
      apply: { type: "boolean", default: false },
      report: { type: "boolean", default: false },
      precheck: { type: "boolean", default: false },
      rollback: { type: "boolean", default: false },
      batch: { type: "string" },
      "run-by": { type: "string" },
      test: { type: "boolean", default: false },
      rehearsal: { type: "boolean", default: false },
      agents: { type: "string" },
      "credit-validity-days": { type: "string" },
      "worker-hold-live": { type: "boolean", default: false },
      "refresh-details": { type: "boolean", default: false },
      "write-synthetic": { type: "string" },
      companies: { type: "string" },
      seed: { type: "string" },
      phones: { type: "string" },
      out: { type: "string" },
      notify: { type: "boolean", default: false },
      send: { type: "boolean", default: false },
      "signin-url": { type: "string" },
      "sms-template-id": { type: "string" },
      [PRODUCTION_WRITE_FLAG.replace(/^--/, "")]: { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values["refresh-details"] && !values.apply) throw new Error("--refresh-details needs --apply");
  if (values.notify) {
    if (values.apply || values.report || values.rollback) {
      throw new Error("--notify cannot be combined with --apply, --report or --rollback");
    }
    for (const flag of ["bundle", "plan-quota", "agents", "credit-validity-days", "out", "write-synthetic"] as const) {
      if (values[flag] !== undefined) throw new Error(`--${flag} cannot be used with --notify`);
    }
    if (values.test || values.rehearsal || values["worker-hold-live"]) {
      throw new Error("--test, --rehearsal and --worker-hold-live cannot be used with --notify");
    }
    if (!values.batch || !BATCH_KEY.test(values.batch)) {
      throw new Error("--notify needs --batch <key>: lower-case letters, digits and dashes, up to 64");
    }
    if (!values["signin-url"]) throw new Error("--notify needs --signin-url <the company sign-in address>");
    const signInUrl = parseSignInUrl(values["signin-url"]);
    const runBy = values["run-by"]?.trim() ?? "";
    if (values.send && (runBy.length < 1 || runBy.length > 128)) {
      throw new Error("--notify --send needs --run-by <who is running it>");
    }
    const smsTemplateId = values["sms-template-id"]?.trim() || null;
    if (smsTemplateId !== null && !/^[0-9]{1,32}$/.test(smsTemplateId)) {
      throw new Error("--sms-template-id must be the approved template's numeric id");
    }
    return { mode: "notify", batch: values.batch, send: values.send === true, runBy: runBy || "preview", signInUrl, smsTemplateId };
  }
  for (const flag of ["signin-url", "sms-template-id"] as const) {
    if (values[flag] !== undefined) throw new Error(`--${flag} needs --notify`);
  }
  if (values.send) throw new Error("--send needs --notify");
  if (values.precheck) {
    if (values.apply || values.report || values.rollback) {
      throw new Error("--precheck cannot be combined with --apply, --report or --rollback");
    }
    for (const flag of ["plan-quota", "batch", "run-by", "agents", "credit-validity-days", "write-synthetic"] as const) {
      if (values[flag] !== undefined) throw new Error(`--${flag} cannot be used with --precheck`);
    }
    if (values.test || values.rehearsal || values["worker-hold-live"]) {
      throw new Error("--test, --rehearsal and --worker-hold-live cannot be used with --precheck");
    }
    if (!values.bundle) throw new Error("--precheck needs --bundle <folder>");
    return { mode: "precheck", bundle: values.bundle, out: values.out ?? "campus-import-precheck" };
  }
  if (values.rollback) {
    if (values.apply || values.report) throw new Error("--rollback cannot be combined with --apply or --report");
    if (values.bundle !== undefined) throw new Error("--rollback reads the import ledger, not a bundle: drop --bundle");
    for (const flag of ["plan-quota", "agents", "credit-validity-days", "out", "write-synthetic"] as const) {
      if (values[flag] !== undefined) throw new Error(`--${flag} cannot be used with --rollback`);
    }
    if (values.test || values.rehearsal || values["worker-hold-live"]) {
      throw new Error("--test, --rehearsal and --worker-hold-live cannot be used with --rollback");
    }
    if (!values.batch || !BATCH_KEY.test(values.batch)) {
      throw new Error("--rollback needs --batch <key>: lower-case letters, digits and dashes, up to 64");
    }
    const runBy = values["run-by"]?.trim() ?? "";
    if (runBy.length < 1 || runBy.length > 128) throw new Error("--rollback needs --run-by <who is running it>");
    return { mode: "rollback", batch: values.batch, runBy };
  }
  if (values["write-synthetic"] !== undefined) {
    if (values.bundle !== undefined) throw new Error("--write-synthetic and --bundle cannot be combined");
    if (values.apply) throw new Error("--write-synthetic and --apply cannot be combined");
    const companies = Number(values.companies ?? "3");
    if (!Number.isInteger(companies) || companies < 1 || companies > 20) {
      throw new Error("--companies must be an integer from 1 to 20");
    }
    if (!values.seed) throw new Error("--seed is required with --write-synthetic");
    let phones: string[] = [];
    if (values.phones !== undefined) {
      const raw = readJson(values.phones, "--phones");
      if (!Array.isArray(raw) || !raw.every((p) => typeof p === "string" && /^[6-9]\d{9}$/.test(p))) {
        throw new Error("--phones must be a JSON array of 10-digit Indian mobile numbers");
      }
      phones = raw as string[];
    }
    return { mode: "synthetic", out: values["write-synthetic"], companies, seed: values.seed, phones };
  }
  if (!values.bundle) throw new Error("--bundle <folder> is required");
  let planQuota: Record<string, number> = {};
  if (values["plan-quota"] !== undefined) {
    const raw = readJson(values["plan-quota"], "--plan-quota");
    if (
      raw === null ||
      typeof raw !== "object" ||
      Array.isArray(raw) ||
      !Object.values(raw).every((v) => Number.isInteger(v) && (v as number) >= 0)
    ) {
      throw new Error("--plan-quota must be a JSON object of plan code to a whole number of CV views");
    }
    planQuota = raw as Record<string, number>;
  }
  if (values.report) {
    if (values.apply) throw new Error("--report and --apply cannot be combined");
    for (const flag of ["run-by", "agents", "credit-validity-days"] as const) {
      if (values[flag] !== undefined) throw new Error(`--${flag} needs --apply`);
    }
    if (values.test || values.rehearsal || values["worker-hold-live"]) {
      throw new Error("--test, --rehearsal and --worker-hold-live need --apply");
    }
    if (!values.batch || !BATCH_KEY.test(values.batch)) {
      throw new Error("--report needs --batch <key>: lower-case letters, digits and dashes, up to 64");
    }
    const out = values.out ?? `campus-import-report-${values.batch}`;
    return { mode: "report", bundle: values.bundle, planQuota, batch: values.batch, out };
  }
  if (values.out !== undefined) throw new Error("--out needs --report");
  if (!values.apply) {
    for (const flag of ["batch", "run-by", "agents", "credit-validity-days"] as const) {
      if (values[flag] !== undefined) throw new Error(`--${flag} needs --apply`);
    }
    if (values.test || values.rehearsal) throw new Error("--test and --rehearsal need --apply");
    if (values["worker-hold-live"]) throw new Error("--worker-hold-live needs --apply");
    return { mode: "plan", bundle: values.bundle, planQuota };
  }
  if (!values.batch || !BATCH_KEY.test(values.batch)) {
    throw new Error("--apply needs --batch <key>: lower-case letters, digits and dashes, up to 64");
  }
  const runBy = values["run-by"]?.trim() ?? "";
  if (runBy.length < 1 || runBy.length > 128) {
    throw new Error("--apply needs --run-by <who is running it>");
  }
  if (values.test && values.rehearsal) throw new Error("--test and --rehearsal cannot be combined");
  let agents: string[] = [];
  if (values.agents !== undefined) {
    const raw = readJson(values.agents, "--agents");
    if (!Array.isArray(raw) || !raw.every((v) => typeof v === "string" && v.length > 0)) {
      throw new Error("--agents must be a JSON array of Campus company source ids");
    }
    agents = raw as string[];
  }
  const creditValidityDays = Number(values["credit-validity-days"] ?? String(DEFAULT_CONVERTED_VALIDITY_DAYS));
  if (!Number.isInteger(creditValidityDays) || creditValidityDays < MIN_CONVERTED_VALIDITY_DAYS || creditValidityDays > 365) {
    throw new Error(`--credit-validity-days must be a whole number from ${MIN_CONVERTED_VALIDITY_DAYS} to 365`);
  }
  return {
    mode: "apply",
    bundle: values.bundle,
    planQuota,
    batch: values.batch,
    runBy,
    testReason: values.test ? "pilot_test" : values.rehearsal ? "rehearsal" : null,
    agents,
    creditValidityDays,
    workerHoldLive: values["worker-hold-live"] === true,
    refreshDetails: values["refresh-details"] === true,
  };
}

const fmt = (tally: Record<string, number>): string => {
  const keys = Object.keys(tally).sort();
  return keys.length === 0 ? "none" : keys.map((k) => `${k}=${tally[k]}`).join(" ");
};

/** The dry-run printout: counts and reason codes only, and Campus source ids (opaque uuids). */
export function formatImportPlan(plan: ImportPlan): string[] {
  const lines = [
    `companies: total=${plan.companies.total} to_place=${plan.companies.toPlace} exceptions: ${fmt(plan.companies.exceptions)}`,
    `  verification: verified=${plan.verification.verified} pending=${plan.verification.pending}`,
    `  phones: proven=${plan.phones.proven} unproven=${plan.phones.unproven} none: ${fmt(plan.phones.none)}`,
    `jobs: total=${plan.jobs.total} move=${plan.jobs.move} skipped: ${fmt(plan.jobs.skipped)}`,
    `applications: total=${plan.applications.total} move=${plan.applications.move} ` +
      `(rvm_students=${plan.applications.rvmStudents} external=${plan.applications.external}) ` +
      `held_on_campus=${plan.applications.heldOnCampus} skipped: ${fmt(plan.applications.skipped)}`,
    `carried_access (already opened on Campus): ${plan.carriedAccess}`,
    `balances: lines=${plan.balances.lines} convert=${plan.balances.convert} credits=${plan.balances.credits} ` +
      `skipped: ${fmt(plan.balances.skipped)}`,
    `problems in the bundle: ${fmt(plan.problems)}`,
    "per company (Campus source id):",
  ];
  for (const c of plan.perCompany) {
    const head = c.decision.move
      ? `place ${c.decision.verification} phone=${c.decision.phone === null ? (c.decision.noPhoneReason ?? "none") : c.decision.phoneProven ? "proven" : "unproven"}`
      : `exception ${c.decision.reason}`;
    lines.push(
      `  ${c.sourceId}: ${head}; jobs move=${c.jobs.move}; applications move=${c.applications.move} ` +
        `held_on_campus=${c.applications.heldOnCampus}; carried_access=${c.carriedAccess}; credits=${c.balances.credits}`,
    );
  }
  return lines;
}

/** The `--apply` printout: counts and reason codes only. */
export function formatCompanySummary(s: CompanyImportSummary, refreshDetails = false): string[] {
  const lines = [
    `companies: created=${s.created} matched=${s.matched} already_done=${s.alreadyDone} exceptions: ${fmt(s.exceptions)}`,
    `  phone proof not recorded: ${fmt(s.proofNotRecorded)}`,
  ];
  if (refreshDetails) {
    lines.push(
      `  details refreshed (#3272): companies=${s.detailsRefreshed}; per field: ${fmt(s.detailsDecisions)}`,
    );
  }
  return lines;
}

export function formatJobSummary(s: JobImportSummary): string[] {
  return [
    `jobs: created=${s.created} already_done=${s.alreadyDone} not moved: ${fmt(s.notMoved)}`,
    `  fields dropped by the company form: ${fmt(s.droppedFields)}; inactive branch ids dropped: ${s.droppedBranchIds}`,
  ];
}

export function formatApplicationSummary(s: ApplicationImportSummary): string[] {
  return [
    `applications: moved=${s.moved} (reused an existing apply=${s.reusedApplication}) already_done=${s.alreadyDone} ` +
      `held: ${fmt(s.held)} skipped: ${fmt(s.skipped)}`,
    `  stages: ${fmt(s.stages)}; contacts carried over as opened: ${s.carriedAccess}`,
  ];
}

export function formatBalanceSummary(s: BalanceImportSummary): string {
  return (
    `balances: converted=${s.converted} credits=${s.credits} already_done=${s.alreadyDone} ` +
    `not converted: ${fmt(s.notConverted)}`
  );
}

async function apply(
  args: Extract<ImportCampusCompaniesArgs, { mode: "apply" }>,
  log: (line: string) => void,
): Promise<number> {
  const bundle = readCampusBundle(args.bundle);
  const { connectionString } = enforceOpsGuard({
    script: IMPORT_CAMPUS_COMPANIES_SCRIPT,
    connectionString: process.env.DATABASE_URL,
    mutating: true,
  });
  const config: ServerConfig = loadServerConfig();
  const client = createDbClient(connectionString, { max: 2 });
  try {
    const db = client.db;
    if (!(await importLedgerExists(db))) {
      throw new CampusImportRefusal("migration company_import is not applied on this database");
    }
    const pii = new PiiCryptoService(config);
    const events = new EventsService(new EventsRepository(db), config);
    const batch = await openBatch(db, {
      batchKey: args.batch,
      bundleFormat: bundle.manifest.format,
      bundleVersion: bundle.manifest.version,
      bundleGeneratedAt: new Date(bundle.manifest.generated_at),
      manifestSha256: bundle.manifestSha256,
      isTest: args.testReason !== null,
      runBy: args.runBy,
      manifestCounts: bundle.manifest.counts,
    });
    log(
      `[${IMPORT_CAMPUS_COMPANIES_SCRIPT}] APPLY batch ${batch.batchKey} ` +
        `(${batch.resumed ? "resumed" : "new"}${batch.isTest ? ", test" : ""})`,
    );
    const summary = await importCompanies(
      {
        db,
        pii,
        payers: new PayersRepository(db, pii, new NameTokenService(config)),
        phoneProofs: new PayerPhoneProofsRepository(db),
        events,
        orgs: new PayerOrgsRepository(db),
      },
      batch,
      bundle,
      {
        agentSourceIds: new Set(args.agents),
        testReason: args.testReason,
        refreshDetails: args.refreshDetails,
      },
    );
    for (const line of formatCompanySummary(summary, args.refreshDetails)) log(line);
    const balances = await importBalances(db, batch, bundle, summary.placed, {
      planQuota: args.planQuota,
      validityDays: args.creditValidityDays,
    });
    log(formatBalanceSummary(balances));
    // #3121 — copy each moved company's Campus logo into the private company-logos bucket. Never
    // overwrites an existing logo, never fatal, dormant while COMPANY_LOGOS_BUCKET is empty.
    if (!config.COMPANY_LOGOS_BUCKET) {
      log("logos: NOT COPIED — COMPANY_LOGOS_BUCKET is not set on this box");
    } else {
      const storage = new StorageService(config);
      const logoRepo = new PayerLogoRepository(db);
      const logos = await importLogos(
        {
          bucket: config.COMPANY_LOGOS_BUCKET,
          fetchLogo: fetchLogoOverHttps,
          upload: (key, bytes, type, bucket) => storage.uploadObject(key, bytes, type, bucket),
          hasLogo: async (payerId) => (await logoRepo.find(payerId)) !== null,
          record: async (payerId, logo) => {
            await logoRepo.upsert(payerId, logo);
          },
        },
        bundle,
        summary.placed,
      );
      log(formatLogoSummary(logos));
    }
    if (!args.workerHoldLive) {
      log(
        "jobs: NOT IMPORTED — pass --worker-hold-live only after the production build contains " +
          "#2903 (git merge-base --is-ancestor fdabdc17b4167deaaf26f3c297fb1ffba797ec78 <the /health build sha>). Before " +
          "then a moved job could reach BadaBhai workers.",
      );
    } else if (!(await workerVisibilityTableExists(db))) {
      log(
        "jobs: NOT IMPORTED — #2891's job_posting_worker_visibility table is missing on this " +
          "database; apply its migration first.",
      );
    } else {
      const jobs = await importJobs(buildJobImportDeps(db, config, events), batch, bundle, summary.placed, {
        requestId: `campus-import:${batch.batchKey}`,
        correlationId: batch.id,
      });
      for (const line of formatJobSummary(jobs)) log(line);
      const apps = await importApplications(db, pii, batch, bundle, summary.placed, jobs.placed);
      for (const line of formatApplicationSummary(apps)) log(line);
      const welcome = await offerWelcomeCredits(
        buildWelcomeCredits(db, config, events),
        summary.placed,
        args.creditValidityDays,
        { requestId: `campus-import:${batch.batchKey}:welcome`, correlationId: batch.id },
      );
      log(
        `welcome credits (every placed company, ${args.creditValidityDays} days, behind credit_rules): ${fmt(welcome as Record<string, number>)}`,
      );
      if ((welcome.rules_off ?? 0) > 0) {
        log(`  WARNING: credit_rules is not on for ${welcome.rules_off} companies: they got no welcome credits`);
      }
      await markBatchApplied(db, batch.id);
      log(`batch ${batch.batchKey} applied; next: --report --batch ${batch.batchKey} on the same bundle`);
      return 0;
    }
    log(`batch ${batch.batchKey} stays applying until a run with the jobs step`);
    return 0;
  } finally {
    await client.sql.end({ timeout: 5 });
  }
}

/** The `--rollback` printout: counts and outcome codes only. */
export function formatRollbackSummary(s: RollbackSummary): string[] {
  if (s.alreadyRolledBack) return [`batch ${s.batchKey} was already rolled back: nothing to do`];
  return [
    `opened contacts: ended=${s.access.ended} kept (existed before)=${s.access.keptExisting}`,
    `applications: removed=${s.applications.removed} kept (existed before)=${s.applications.keptExisting}`,
    `postings: closed=${s.postings.closed} already_closed=${s.postings.alreadyClosed} ` +
      `not closeable (suspended)=${s.postings.notCloseable}`,
    `balances: reversed=${s.balances.reversed} credits taken back=${s.balances.creditsTakenBack} ` +
      `already spent (kept)=${s.balances.creditsAlreadySpent} not reversed: ${fmt(s.balances.notReversed)}`,
    `accounts: archived=${s.accounts.archived} already_archived=${s.accounts.alreadyArchived} ` +
      `kept (existed before)=${s.accounts.keptExisting} kept (in use on BadaBhai)=${s.accounts.keptInUse}`,
    `welcome credits: reversed=${s.welcome.reversed} credits taken back=${s.welcome.creditsTakenBack} ` +
      `already spent (kept)=${s.welcome.creditsAlreadySpent}`,
  ];
}

async function rollback(
  args: Extract<ImportCampusCompaniesArgs, { mode: "rollback" }>,
  log: (line: string) => void,
): Promise<number> {
  const { connectionString } = enforceOpsGuard({
    script: IMPORT_CAMPUS_COMPANIES_SCRIPT,
    connectionString: process.env.DATABASE_URL,
    mutating: true,
  });
  const config: ServerConfig = loadServerConfig();
  const client = createDbClient(connectionString, { max: 2 });
  try {
    const db = client.db;
    if (!(await importLedgerExists(db))) {
      throw new CampusImportRefusal("migration company_import is not applied on this database");
    }
    const events = new EventsService(new EventsRepository(db), config);
    log(`[${IMPORT_CAMPUS_COMPANIES_SCRIPT}] ROLLBACK batch ${args.batch}`);
    const summary = await rollbackCompanyImport(buildRollbackDeps(db, config, events), args.batch, args.runBy);
    for (const line of formatRollbackSummary(summary)) log(line);
    return 0;
  } finally {
    await client.sql.end({ timeout: 5 });
  }
}

/** The `--notify` printout: counts and outcome codes per channel only. */
export function formatNoticeSummary(s: MoveNoticeSummary): string[] {
  return [`email: ${fmt(s.email as Record<string, number>)}`, `sms: ${fmt(s.sms as Record<string, number>)}`];
}

async function notify(
  args: Extract<ImportCampusCompaniesArgs, { mode: "notify" }>,
  log: (line: string) => void,
): Promise<number> {
  const { connectionString } = enforceOpsGuard({
    script: IMPORT_CAMPUS_COMPANIES_SCRIPT,
    connectionString: process.env.DATABASE_URL,
    mutating: args.send,
  });
  const config: ServerConfig = loadServerConfig();
  if (args.send && args.smsTemplateId !== null && (!config.FAST2SMS_API_KEY || !config.FAST2SMS_SENDER_ID)) {
    throw new CampusImportRefusal("--sms-template-id needs FAST2SMS_API_KEY and FAST2SMS_SENDER_ID in this environment");
  }
  const client = createDbClient(connectionString, { max: 2 });
  try {
    const db = client.db;
    if (!(await importLedgerExists(db))) {
      throw new CampusImportRefusal("migration company_import is not applied on this database");
    }
    if (!(await moveNoticeLogExists(db))) {
      throw new CampusImportRefusal("migration company_import_notices is not applied on this database");
    }
    const batch = await findBatch(db, args.batch);
    if (!batch) throw new CampusImportRefusal(`no import batch ${args.batch}`);
    if (batch.state !== "applied") {
      throw new CampusImportRefusal(`batch ${args.batch} is ${batch.state}: notify only an applied batch, after a clean --report`);
    }
    const pii = new PiiCryptoService(config);
    log(
      `[${IMPORT_CAMPUS_COMPANIES_SCRIPT}] NOTIFY batch ${batch.batchKey}${batch.isTest ? " (test)" : ""} ` +
        `${args.send ? "SENDING" : "PREVIEW (nothing is sent; add --send)"}; sms ${args.smsTemplateId ? "on" : "off (no --sms-template-id)"}`,
    );
    const summary = await notifyMovedCompanies(
      {
        db,
        pii,
        email: new EmailNotificationService(config, pii),
        sms: new Fast2SmsProvider(config, pii),
        events: new EventsService(new EventsRepository(db), config),
      },
      batch,
      { signInUrl: args.signInUrl, smsTemplateId: args.smsTemplateId, runBy: args.runBy, send: args.send },
    );
    for (const line of formatNoticeSummary(summary)) log(line);
    if ((summary.email.failed ?? 0) + (summary.sms.failed ?? 0) > 0) {
      log("SOME DELIVERIES FAILED: run --notify --send again to retry them");
      return 2;
    }
    return 0;
  } finally {
    await client.sql.end({ timeout: 5 });
  }
}

/** The `--report` printout: totals only; the per-company detail is in the files. */
export function formatReportTotals(report: VerificationReport): string[] {
  const t = report.totals;
  return [
    `companies: ${t.companies} in the bundle, ${t.companiesOnBadaBhai} on BadaBhai`,
    `live jobs: campus=${t.campusLiveJobs} badabhai_open=${t.badabhaiOpenPostings}`,
    `applicants of live jobs: campus=${t.campusApplicants} badabhai_moved=${t.badabhaiApplicantsMoved} ` +
      `held=${t.badabhaiApplicantsHeld}`,
    `converted credits: campus=${t.campusCredits} badabhai=${t.badabhaiCredits}`,
    `differences: explained=${t.explained} unexplained=${t.unexplained}`,
  ];
}

async function report(
  args: Extract<ImportCampusCompaniesArgs, { mode: "report" }>,
  log: (line: string) => void,
): Promise<number> {
  const bundle = readCampusBundle(args.bundle);
  const { connectionString } = enforceOpsGuard({
    script: IMPORT_CAMPUS_COMPANIES_SCRIPT,
    connectionString: process.env.DATABASE_URL,
    mutating: false,
  });
  const client = createDbClient(connectionString, { max: 1 });
  try {
    const db = client.db;
    if (!(await importLedgerExists(db))) {
      throw new CampusImportRefusal("migration company_import is not applied on this database");
    }
    const batch = await findBatch(db, args.batch);
    if (!batch) throw new CampusImportRefusal(`no import batch ${args.batch}`);
    if (batch.manifestSha256 !== bundle.manifestSha256) {
      throw new CampusImportRefusal(
        `batch ${args.batch} was opened with another bundle; report on the bundle it imported`,
      );
    }
    const result = compareSides(bundle, args.planQuota, await readBadaBhaiFacts(db, bundle));
    writeReportFiles(args.out, result);
    log(
      `[${IMPORT_CAMPUS_COMPANIES_SCRIPT}] REPORT batch ${args.batch} (${batch.state}${batch.isTest ? ", test" : ""}) ` +
        `written to ${args.out}: ${REPORT_FILES.join(", ")}`,
    );
    for (const line of formatReportTotals(result)) log(line);
    if (result.totals.unexplained > 0) {
      log("UNEXPLAINED DIFFERENCES: read differences.csv (explained=false) before going on");
      return 2;
    }
    return 0;
  } finally {
    await client.sql.end({ timeout: 5 });
  }
}

/**
 * `--precheck` (#3121 items 3 and 9), READ ONLY: what the move would find on BadaBhai for each
 * company, and the owner's two review lists, before move day. One `READ ONLY` transaction.
 */
async function precheck(
  args: Extract<ImportCampusCompaniesArgs, { mode: "precheck" }>,
  log: (line: string) => void,
): Promise<number> {
  const bundle = readCampusBundle(args.bundle);
  const { connectionString } = enforceOpsGuard({
    script: IMPORT_CAMPUS_COMPANIES_SCRIPT,
    connectionString: process.env.DATABASE_URL,
    mutating: false,
  });
  const config: ServerConfig = loadServerConfig();
  const client = createDbClient(connectionString, { max: 1 });
  try {
    const lines = await precheckCompanies(client.db, new PiiCryptoService(config), bundle);
    writePrecheckFiles(args.out, lines);
    log(
      `[${IMPORT_CAMPUS_COMPANIES_SCRIPT}] PRECHECK (read only) of bundle sha256 ${bundle.manifestSha256.slice(0, 12)}… ` +
        `written to ${args.out}: ${PRECHECK_FILES.join(", ")}`,
    );
    for (const line of formatPrecheck(lines)) log(line);
    return 0;
  } finally {
    await client.sql.end({ timeout: 5 });
  }
}

export async function run(
  argv: readonly string[],
  log: (line: string) => void = console.log,
): Promise<number> {
  const args = parseImportCampusCompaniesArgs(argv);
  if (args.mode === "apply") return apply(args, log);
  if (args.mode === "report") return report(args, log);
  if (args.mode === "precheck") return precheck(args, log);
  if (args.mode === "rollback") return rollback(args, log);
  if (args.mode === "notify") return notify(args, log);
  if (args.mode === "synthetic") {
    writeSyntheticBundle(args.out, {
      companies: args.companies,
      seed: args.seed,
      phones: args.phones,
    });
    log(
      `[${IMPORT_CAMPUS_COMPANIES_SCRIPT}] wrote a synthetic bundle of ${args.companies} dummy ` +
        `companies (seed ${args.seed})`,
    );
    return 0;
  }
  const bundle = readCampusBundle(args.bundle);
  log(
    `[${IMPORT_CAMPUS_COMPANIES_SCRIPT}] DRY RUN — bundle v${bundle.manifest.version} generated ` +
      `${bundle.manifest.generated_at}, manifest sha256 ${bundle.manifestSha256.slice(0, 12)}…, checks passed`,
  );
  for (const line of formatImportPlan(buildImportPlan(bundle, args.planQuota))) log(line);
  return 0;
}

if (require.main === module) {
  run(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      console.error(
        `[${IMPORT_CAMPUS_COMPANIES_SCRIPT}] FAILED: ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exitCode = 1;
    });
}
