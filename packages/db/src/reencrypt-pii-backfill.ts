/**
 * TD22-2 — PII re-encrypt backfill runner.
 *
 * Once an operator opts into the TD22-1 keyring (`PII_ENCRYPTION_KEYS` +
 * `PII_ENCRYPTION_ACTIVE_KID`), new writes mint `v2.<activeKid>...` tokens but
 * every row written BEFORE the opt-in stays on its old token (legacy `v1...` or
 * an earlier `v2.<oldKid>...`) forever — `decryptPiiWithKeyring` keeps reading
 * both, but an old kid can never be safely retired from the keyring while any
 * row still depends on it. This runner re-encrypts those rows onto the CURRENT
 * active kid so old kids eventually become retireable.
 *
 * DRY-RUN IS THE DEFAULT and never touches plaintext: classifying a token as
 * "needs rotation" vs "already current" is a prefix check on the token string,
 * no decrypt call. Only `--apply` decrypts (old key/kid) + re-encrypts (active
 * kid) + writes — one row at a time, immediately dropping the plaintext
 * reference after use.
 *
 * GUARDED, same posture as `retag-skills.ts`: refuses `NODE_ENV=production`
 * outright, and `--apply` additionally requires `PII_REENCRYPT_CONFIRM` to be
 * the exact string below. Neither gate is a substitute for the CLAUDE.md §7
 * human sign-off this is still an ops-run, staging-first, gated procedure. See
 * docs/pii-key-rotation-runbook.md for the full operator procedure.
 *
 * Every column this runner touches is enumerated in TARGETS — one entry per
 * (table, PII column). Optimistic concurrency (`WHERE id = ? AND col = ?`) on
 * the update means a row that changed since it was read is safely skipped
 * (reported, never clobbered) — re-run to pick it up.
 *
 * Resumable: safe to stop and re-run at any time — rows already on the active
 * kid are always skipped, so re-running only ever does the remaining work.
 *
 * PII-FREE LOGGING: every log line carries a table name, column name, row id,
 * and/or counts — NEVER a plaintext value or a ciphertext token (CLAUDE.md §2).
 *
 *   pnpm --filter @badabhai/db db:reencrypt:pii              # dry-run (counts only)
 *   pnpm --filter @badabhai/db db:reencrypt:pii --apply       # rotate (see runbook)
 *   (DATABASE_URL / PII_ENCRYPTION_KEY / PII_ENCRYPTION_KEYS / PII_ENCRYPTION_ACTIVE_KID
 *    from env/.env; --batch-size=<n> overrides the default 500; --table=<name>[,<name>...]
 *    scopes the run to specific tables.)
 */
import { config } from "dotenv";
import { and, asc, eq, gt, isNotNull } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

import { createDbClient, type Database } from "./client";
import {
  decryptPiiWithKeyring,
  encryptPiiWithKeyring,
  isEncryptedPii,
  type PiiKeyring,
} from "./crypto";
import { parsePiiKeyring } from "./pii-keyring-env";
import {
  adminUsers,
  agencyKyc,
  agencyProfiles,
  aiCallTraces,
  campusDriveRequests,
  launchTestCohort,
  rvmApplicantWaivers,
  invoices,
  paymentReceipts,
  payerBillingDetails,
  workerInstituteEmails,
  workerAdminOverrides,
  employerProfiles,
  payerMemberInvites,
  payerMembers,
  payerOrgs,
  payers,
  workerCertificates,
  workerEmployment,
  workerResumeImports,
  workers,
} from "./schema";

config({ path: "../../.env" });

const CONFIRM_TOKEN = "yes-reencrypt-prod-data";
const DEFAULT_BATCH_SIZE = 500;

interface Stats {
  total: number;
  nullValue: number;
  malformed: number;
  alreadyCurrent: number;
  needsRotation: number;
  rotated: number;
  concurrentSkipped: number;
  decryptFailed: number;
}

function emptyStats(): Stats {
  return {
    total: 0,
    nullValue: 0,
    malformed: 0,
    alreadyCurrent: 0,
    needsRotation: 0,
    rotated: 0,
    concurrentSkipped: 0,
    decryptFailed: 0,
  };
}

interface PiiTarget {
  tableName: string;
  columnName: string;
  fetchBatch: (
    afterId: string | null,
    limit: number,
  ) => Promise<{ id: string; value: string | null }[]>;
  /** Optimistic-concurrency update; returns true iff this call wrote the row. */
  applyOne: (id: string, before: string, after: string) => Promise<boolean>;
}

/** One target per (table, PII column). Keep in sync with schema.ts's *_enc / phone_e164 / full_name columns. */
function buildTargets(db: Database): PiiTarget[] {
  const target = (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- generic over any of the tables below
    table: any,
    idCol: PgColumn,
    dataCol: PgColumn,
    tableName: string,
    columnName: string,
    dataKey: string,
  ): PiiTarget => ({
    tableName,
    columnName,
    fetchBatch: async (afterId, limit) =>
      db
        .select({ id: idCol, value: dataCol })
        .from(table)
        .where(afterId ? and(isNotNull(dataCol), gt(idCol, afterId)) : isNotNull(dataCol))
        .orderBy(asc(idCol))
        .limit(limit) as Promise<{ id: string; value: string | null }[]>,
    applyOne: async (id, before, after) => {
      const updated = await db
        .update(table)
        .set({ [dataKey]: after })
        .where(and(eq(idCol, id), eq(dataCol, before)))
        .returning({ id: idCol });
      return updated.length === 1;
    },
  });

  return [
    target(workers, workers.id, workers.phoneE164, "workers", "phone_e164", "phoneE164"),
    target(workers, workers.id, workers.fullName, "workers", "full_name", "fullName"),
    // ADR-0042 D9 / Layer A (a) — the optional WhatsApp number (migration 0109). Added WITH
    // the column, while it is empty, which is the lesson the 0094 comment below records: a
    // target costs nothing on a column with no rows and makes the FIRST token written
    // rotatable. The alternative is finding the gap during a key retirement, when the answer
    // is "this kid can never be retired" and nobody can say why.
    target(workers, workers.id, workers.whatsappEnc, "workers", "whatsapp_enc", "whatsappEnc"),
    target(payers, payers.id, payers.emailEnc, "payers", "email_enc", "emailEnc"),
    target(payers, payers.id, payers.phoneEnc, "payers", "phone_enc", "phoneEnc"),
    target(payers, payers.id, payers.orgNameEnc, "payers", "org_name_enc", "orgNameEnc"),
    target(payerOrgs, payerOrgs.id, payerOrgs.nameEnc, "payer_orgs", "name_enc", "nameEnc"),
    target(
      payerMembers,
      payerMembers.id,
      payerMembers.emailEnc,
      "payer_members",
      "email_enc",
      "emailEnc",
    ),
    target(agencyKyc, agencyKyc.id, agencyKyc.panEnc, "agency_kyc", "pan_enc", "panEnc"),
    target(
      agencyKyc,
      agencyKyc.id,
      agencyKyc.bankAccountEnc,
      "agency_kyc",
      "bank_account_enc",
      "bankAccountEnc",
    ),
    target(agencyKyc, agencyKyc.id, agencyKyc.ifscEnc, "agency_kyc", "ifsc_enc", "ifscEnc"),
    target(
      agencyKyc,
      agencyKyc.id,
      agencyKyc.accountHolderNameEnc,
      "agency_kyc",
      "account_holder_name_enc",
      "accountHolderNameEnc",
    ),
    target(adminUsers, adminUsers.id, adminUsers.emailEnc, "admin_users", "email_enc", "emailEnc"),
    // `admin_users.name_enc` was missing from this list until the 2026-08-18 identity ruling gave
    // it a READ site. It was always a rotatable `encryptPii` token (`bootstrap-admin.ts` writes
    // one), but nothing ever decrypted it, so a rotation that skipped it was invisible. It is
    // rendered on `/admins` now, and a skipped column surfaces there as every row showing the
    // "No name on record" dash after a key retirement — the failure reported as benign absence.
    target(adminUsers, adminUsers.id, adminUsers.nameEnc, "admin_users", "name_enc", "nameEnc"),
    // ── ai_call_traces (0083): IN, and the volume argument is why it had to be argued ─────────
    //
    // These two hold the prompt and the completion of every AI call. They are `encryptPii`
    // tokens written by `AiTraceRecorder` through the same `PiiCryptoService` as every column
    // above, so they are rotatable in exactly the same sense — and the coverage guard's rule is
    // "rotatable, or a NAMED exception with a reason".
    //
    // THE ARGUMENT FOR LEAVING THEM OUT IS VOLUME, AND IT DOES NOT SURVIVE. This table grows
    // with every AI call and its own schema header says it will outgrow `ai_jobs`; retention is
    // indefinite by owner ruling, so it never sheds rows. A full re-encrypt is therefore the
    // largest run this script will ever do, by a wide margin, and it decrypts prompt text into
    // process memory to do it. But "this run is big" is an argument about HOW TO RUN IT, not
    // about whether the column may be rotated — and this runner already answers it: `--table=`
    // scopes a run to these two, `--batch-size=` bounds each round trip, and the optimistic
    // `WHERE id = ? AND col = ?` makes it resumable, so it can be split across as many windows
    // as an operator wants. See docs/pii-key-rotation-runbook.md before running it.
    //
    // EXCLUDING THEM WOULD HAVE COST THE THING ROTATION EXISTS FOR. A kid cannot be retired
    // while any row still depends on it, so an exception here would mean a compromised key can
    // never be retired for the MOST sensitive text on the spine while the least sensitive is
    // rotated on schedule. That is the inversion, and it is silent: nothing errors, the old kid
    // simply stays in the keyring forever with no one able to say why.
    //
    // ⚠ THE ONE PROPERTY THAT IS DIFFERENT, stated so a reader does not have to infer it: for
    // every other target the plaintext transiting this process is one short field (a phone, a
    // name, a PAN). Here it is a whole prompt or completion. The runner's PII-free logging rule
    // (a table, a column, a row id, a count — never a value, never a token) is doing more work
    // on these two rows than on any other, and `processTarget` drops the reference immediately
    // after re-encrypting. Do not add a value to a log line in this file.
    target(
      aiCallTraces,
      aiCallTraces.id,
      aiCallTraces.promptEnc,
      "ai_call_traces",
      "prompt_enc",
      "promptEnc",
    ),
    target(
      aiCallTraces,
      aiCallTraces.id,
      aiCallTraces.responseEnc,
      "ai_call_traces",
      "response_enc",
      "responseEnc",
    ),
    // ── GAP-DB-21 (0084): the two encrypted columns modelling made VISIBLE ────────────────────
    //
    // `employer_profiles.gst_number_enc` and `payer_member_invites.invited_email_enc` have
    // existed on production since those tables were created out of band. Because no schema file
    // described them, `declaredEncryptedColumns()` could not see them and the coverage guard
    // passed while two encrypted columns were unrotatable — a kid they depended on could never
    // have been retired, and nothing would have said why. Declaring the tables surfaced it on
    // the first test run.
    //
    // Both tables hold 0 rows, so these targets are no-ops today, and that is the point: added
    // while the table is empty they cost nothing and make the FIRST row written rotatable,
    // instead of the gap being found during a key retirement.
    target(
      employerProfiles,
      employerProfiles.payerId,
      employerProfiles.gstNumberEnc,
      "employer_profiles",
      "gst_number_enc",
      "gstNumberEnc",
    ),
    target(
      payerMemberInvites,
      payerMemberInvites.id,
      payerMemberInvites.invitedEmailEnc,
      "payer_member_invites",
      "invited_email_enc",
      "invitedEmailEnc",
    ),
    // ── #2564: the company record (owner ruling D4 wires both profile tables) ──────────────────
    //
    // `employer_profiles.gst_number_enc` above was already a target; the admin Companies surface
    // now WRITES it, plus four contact columns on each profile table and the agency's own GSTIN.
    // Every one is declared here in the same change that creates it, so the first company record
    // ever saved is rotatable. Spelled out call by call (not generated from a list): the coverage
    // test matches the literal `"<table>","<column>"` pair in this file.
    target(
      employerProfiles,
      employerProfiles.payerId,
      employerProfiles.addressEnc,
      "employer_profiles",
      "address_enc",
      "addressEnc",
    ),
    target(
      employerProfiles,
      employerProfiles.payerId,
      employerProfiles.companyPhoneEnc,
      "employer_profiles",
      "company_phone_enc",
      "companyPhoneEnc",
    ),
    target(
      employerProfiles,
      employerProfiles.payerId,
      employerProfiles.companyEmailEnc,
      "employer_profiles",
      "company_email_enc",
      "companyEmailEnc",
    ),
    target(
      employerProfiles,
      employerProfiles.payerId,
      employerProfiles.contactPersonEnc,
      "employer_profiles",
      "contact_person_enc",
      "contactPersonEnc",
    ),
    target(
      agencyProfiles,
      agencyProfiles.payerId,
      agencyProfiles.addressEnc,
      "agency_profiles",
      "address_enc",
      "addressEnc",
    ),
    target(
      agencyProfiles,
      agencyProfiles.payerId,
      agencyProfiles.companyPhoneEnc,
      "agency_profiles",
      "company_phone_enc",
      "companyPhoneEnc",
    ),
    target(
      agencyProfiles,
      agencyProfiles.payerId,
      agencyProfiles.companyEmailEnc,
      "agency_profiles",
      "company_email_enc",
      "companyEmailEnc",
    ),
    target(
      agencyProfiles,
      agencyProfiles.payerId,
      agencyProfiles.contactPersonEnc,
      "agency_profiles",
      "contact_person_enc",
      "contactPersonEnc",
    ),
    target(
      agencyProfiles,
      agencyProfiles.payerId,
      agencyProfiles.gstNumberEnc,
      "agency_profiles",
      "gst_number_enc",
      "gstNumberEnc",
    ),
    // ── 0094: the work history the résumé prints ─────────────────────────────────────────────
    //
    // `worker_employment.employer_name_enc` is the first encrypted column outside `workers` to
    // hold a WORKER's own record — "Ramesh worked at Sandhar Technologies from January 2023" is
    // personal data under DPDP even though the company name alone is not.
    //
    // ADDED WITH THE TABLE, WHILE IT IS EMPTY, which is exactly the lesson the two targets above
    // record: a target costs nothing on a table with no rows and makes the FIRST row written
    // rotatable. The alternative is discovering the gap during a key retirement, when the answer
    // is "this kid can never be retired" and nobody can say why. The coverage guard in
    // `reencrypt-pii-backfill.test.ts` caught this omission on the first run after the migration.
    target(
      workerEmployment,
      workerEmployment.id,
      workerEmployment.employerNameEnc,
      "worker_employment",
      "employer_name_enc",
      "employerNameEnc",
    ),
    // ADR-0042 D9 / Layer A (d) — the licence number on a certificate (migration 0112). Added
    // WITH the column, while it is empty, exactly as the 0094 entry above was: a target costs
    // nothing on a column with no rows and makes the FIRST token rotatable.
    target(
      workerCertificates,
      workerCertificates.id,
      workerCertificates.licenceNumberEnc,
      "worker_certificate",
      "licence_number_enc",
      "licenceNumberEnc",
    ),
    // ADR-0041 — the staged suggestions read out of an uploaded résumé. ONE encrypted column
    // rather than an encrypted-leaf jsonb, so rotation is the same single-column job as every
    // entry above rather than a walk over a nested shape.
    //
    // IT MATTERS MORE HERE THAN THE ROW COUNT SUGGESTS. Ruling D6 retains résumé imports
    // PERMANENTLY — there is no expiry sweep and no post-parse delete — so these rows never age
    // out of the estate the way a transient one would. An omission here would mean the old kid
    // can never be retired for as long as any worker has ever uploaded a résumé, which is to
    // say forever. The coverage guard caught exactly this, on the first run after the migration.
    target(
      workerResumeImports,
      workerResumeImports.id,
      workerResumeImports.suggestionsEnc,
      "worker_resume_import",
      "suggestions_enc",
      "suggestionsEnc",
    ),
    // #2561 / ADR-0062 §3.1 — the correction envelope. Added WITH the migration, while the
    // table is empty (the 0094/0109 lesson): the first correction ever saved is rotatable,
    // instead of the gap surfacing during a key retirement.
    target(
      workerAdminOverrides,
      workerAdminOverrides.id,
      workerAdminOverrides.valueEnc,
      "worker_admin_override",
      "value_enc",
      "valueEnc",
    ),
    // #2746 — a campus-drive request's contact person (migration 0162). Added WITH the
    // migration, while the table is empty, for the same reason as the entry above.
    target(
      campusDriveRequests,
      campusDriveRequests.id,
      campusDriveRequests.contactNameEnc,
      "campus_drive_requests",
      "contact_name_enc",
      "contactNameEnc",
    ),
    target(
      campusDriveRequests,
      campusDriveRequests.id,
      campusDriveRequests.contactPhoneEnc,
      "campus_drive_requests",
      "contact_phone_enc",
      "contactPhoneEnc",
    ),
    // #2755 item 9 — launch test A's factory name and phone (migration `*_launch_tests`). Added
    // WITH the migration, while the table is empty, for the same reason as the entries above.
    target(
      launchTestCohort,
      launchTestCohort.id,
      launchTestCohort.factoryNameEnc,
      "launch_test_cohort",
      "factory_name_enc",
      "factoryNameEnc",
    ),
    target(
      launchTestCohort,
      launchTestCohort.id,
      launchTestCohort.factoryPhoneEnc,
      "launch_test_cohort",
      "factory_phone_enc",
      "factoryPhoneEnc",
    ),
    // #2750 item 5 — the staff names on the placement team's waivers (migration
    // `*_rvm_applicant_waivers`). Added WITH the migration, while the table is empty, for the same
    // reason as the entries above.
    target(
      rvmApplicantWaivers,
      rvmApplicantWaivers.id,
      rvmApplicantWaivers.setByLabelEnc,
      "rvm_applicant_waivers",
      "set_by_label_enc",
      "setByLabelEnc",
    ),
    target(
      rvmApplicantWaivers,
      rvmApplicantWaivers.id,
      rvmApplicantWaivers.clearedByLabelEnc,
      "rvm_applicant_waivers",
      "cleared_by_label_enc",
      "clearedByLabelEnc",
    ),
    // #2749 part 4 — a company's billing details (keyed by its tenant key) and the buyer snapshot
    // each GST invoice keeps (migration `*_invoices`). Added WITH the migration, while the tables
    // are empty, for the same reason as the entries above. An invoice's snapshot is the billing
    // row's ciphertext copied at settle time, so both are rotated.
    target(
      payerBillingDetails,
      payerBillingDetails.payerId,
      payerBillingDetails.gstinEnc,
      "payer_billing_details",
      "gstin_enc",
      "gstinEnc",
    ),
    target(
      payerBillingDetails,
      payerBillingDetails.payerId,
      payerBillingDetails.legalNameEnc,
      "payer_billing_details",
      "legal_name_enc",
      "legalNameEnc",
    ),
    target(
      payerBillingDetails,
      payerBillingDetails.payerId,
      payerBillingDetails.addressEnc,
      "payer_billing_details",
      "address_enc",
      "addressEnc",
    ),
    target(
      invoices,
      invoices.id,
      invoices.buyerGstinEnc,
      "invoices",
      "buyer_gstin_enc",
      "buyerGstinEnc",
    ),
    target(
      invoices,
      invoices.id,
      invoices.buyerLegalNameEnc,
      "invoices",
      "buyer_legal_name_enc",
      "buyerLegalNameEnc",
    ),
    target(
      invoices,
      invoices.id,
      invoices.buyerAddressEnc,
      "invoices",
      "buyer_address_enc",
      "buyerAddressEnc",
    ),
    // #3223 — the buyer snapshot each payment receipt keeps (migration `*_payment_receipts`): the
    // billing row's name and address ciphertext copied at settle time, like an invoice's. Added
    // WITH the migration, while the table is empty.
    target(
      paymentReceipts,
      paymentReceipts.id,
      paymentReceipts.buyerLegalNameEnc,
      "payment_receipts",
      "buyer_legal_name_enc",
      "buyerLegalNameEnc",
    ),
    target(
      paymentReceipts,
      paymentReceipts.id,
      paymentReceipts.buyerAddressEnc,
      "payment_receipts",
      "buyer_address_enc",
      "buyerAddressEnc",
    ),
    // #3227 — a Campus student's email for online interviews (migration `*_online_interviews`).
    // Added WITH the migration, while the table is empty.
    target(
      workerInstituteEmails,
      workerInstituteEmails.workerId,
      workerInstituteEmails.emailEnc,
      "worker_institute_emails",
      "email_enc",
      "emailEnc",
    ),
  ];
}

/** The keyring this rotation writes under. Validation lives in `pii-keyring-env.ts` (shared with
 * the #1432 title-case backfill); the "must be active" refusal is this runner's own, because a
 * rotation without a keyring has no kid to rotate onto. Fails closed; never echoes key material. */
function parseKeyring(): PiiKeyring {
  const rawKeys = process.env.PII_ENCRYPTION_KEYS;
  const rawKid = process.env.PII_ENCRYPTION_ACTIVE_KID;
  if (!rawKeys || !rawKid) {
    throw new Error(
      "[reencrypt] PII_ENCRYPTION_KEYS + PII_ENCRYPTION_ACTIVE_KID must both be set — " +
        "this backfill only makes sense once the TD22-1 keyring is active.",
    );
  }
  return parsePiiKeyring(rawKeys, rawKid, "reencrypt");
}

async function processTarget(
  t: PiiTarget,
  opts: { apply: boolean; batchSize: number; keyring: PiiKeyring; legacyKey: string },
): Promise<Stats> {
  const stats = emptyStats();
  let afterId: string | null = null;
  const activePrefix = `v2.${opts.keyring.activeKid}.`;
  for (;;) {
    const rows = await t.fetchBatch(afterId, opts.batchSize);
    if (rows.length === 0) break;
    for (const row of rows) {
      stats.total++;
      afterId = row.id;
      const value = row.value;
      if (value === null) {
        stats.nullValue++;
        continue;
      }
      if (!isEncryptedPii(value)) {
        stats.malformed++;
        console.warn(
          `[reencrypt] WARNING malformed value at ${t.tableName}.${t.columnName} id=${row.id} (not a PII token — skipped)`,
        );
        continue;
      }
      if (value.startsWith(activePrefix)) {
        stats.alreadyCurrent++;
        continue;
      }
      stats.needsRotation++;
      if (!opts.apply) continue;

      let plaintext: string;
      try {
        plaintext = decryptPiiWithKeyring(value, opts.keyring, opts.legacyKey);
      } catch {
        stats.decryptFailed++;
        console.error(
          `[reencrypt] ERROR decrypt failed at ${t.tableName}.${t.columnName} id=${row.id} (skipped — investigate manually, do not retry blindly)`,
        );
        continue;
      }
      const newToken = encryptPiiWithKeyring(plaintext, opts.keyring);
      plaintext = ""; // drop the reference as soon as it is no longer needed
      const wrote = await t.applyOne(row.id, value, newToken);
      if (wrote) stats.rotated++;
      else stats.concurrentSkipped++;
    }
    if (rows.length < opts.batchSize) break;
  }
  return stats;
}

function printSummary(rows: { target: PiiTarget; stats: Stats }[], apply: boolean): void {
  console.log("");
  console.log(`[reencrypt] ${apply ? "APPLY" : "DRY-RUN"} summary:`);
  console.log(
    "table.column".padEnd(40) +
      "total".padStart(8) +
      "current".padStart(10) +
      "rotate".padStart(9) +
      (apply ? "rotated".padStart(9) + "skipped".padStart(9) + "failed".padStart(8) : ""),
  );
  let totalNeedsRotation = 0;
  let totalRotated = 0;
  for (const { target: t, stats: s } of rows) {
    totalNeedsRotation += s.needsRotation;
    totalRotated += s.rotated;
    console.log(
      `${t.tableName}.${t.columnName}`.padEnd(40) +
        String(s.total).padStart(8) +
        String(s.alreadyCurrent).padStart(10) +
        String(s.needsRotation).padStart(9) +
        (apply
          ? String(s.rotated).padStart(9) +
            String(s.concurrentSkipped).padStart(9) +
            String(s.decryptFailed).padStart(8)
          : ""),
    );
    if (s.malformed > 0) {
      console.log(
        `  ⚠ ${s.malformed} malformed value(s) in ${t.tableName}.${t.columnName} — see warnings above`,
      );
    }
  }
  console.log("");
  if (!apply) {
    console.log(
      totalNeedsRotation === 0
        ? "[reencrypt] nothing to rotate — every row is already on the active kid."
        : `[reencrypt] DRY RUN — ${totalNeedsRotation} row(s) would be rotated. Re-run with --apply (see docs/pii-key-rotation-runbook.md) to perform them.`,
    );
  } else {
    console.log(
      `[reencrypt] APPLY complete — ${totalRotated}/${totalNeedsRotation} row(s) rotated.`,
    );
  }
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "[reencrypt] refusing to run in production (run is §7-gated ops — see the runbook).",
    );
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("[reencrypt] DATABASE_URL is not set");
  const legacyKey = process.env.PII_ENCRYPTION_KEY;
  if (!legacyKey) {
    throw new Error(
      "[reencrypt] PII_ENCRYPTION_KEY is not set — required to decrypt any remaining legacy v1 tokens.",
    );
  }
  const keyring = parseKeyring();

  const apply = process.argv.includes("--apply");
  if (apply && process.env.PII_REENCRYPT_CONFIRM !== CONFIRM_TOKEN) {
    throw new Error(
      `[reencrypt] --apply requires PII_REENCRYPT_CONFIRM=${CONFIRM_TOKEN} — this is a deliberate, ` +
        "sign-off-gated step (CLAUDE.md §7). See docs/pii-key-rotation-runbook.md.",
    );
  }
  const batchArg = process.argv.find((a) => a.startsWith("--batch-size="));
  const batchSize = batchArg ? Number(batchArg.split("=")[1]) : DEFAULT_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error("[reencrypt] --batch-size must be a positive integer");
  }
  const tableArg = process.argv.find((a) => a.startsWith("--table="));
  const tableFilter = tableArg ? new Set(tableArg.split("=")[1]!.split(",")) : null;

  console.log(
    `[reencrypt] ${apply ? "APPLY" : "DRY-RUN"} starting — active kid set, keys known: ${Object.keys(keyring.keys).length} (kid values never logged)`,
  );

  const { db, sql: pg } = createDbClient(url, { max: 1 });
  try {
    let targets = buildTargets(db);
    if (tableFilter) {
      targets = targets.filter((t) => tableFilter.has(t.tableName));
      if (targets.length === 0) {
        throw new Error(
          `[reencrypt] --table filter matched no known target (checked: ${tableFilter.size} name(s))`,
        );
      }
    }
    const results: { target: PiiTarget; stats: Stats }[] = [];
    for (const t of targets) {
      const stats = await processTarget(t, { apply, batchSize, keyring, legacyKey });
      results.push({ target: t, stats });
    }
    printSummary(results, apply);
    const anyFailures = results.some((r) => r.stats.decryptFailed > 0);
    if (anyFailures) {
      console.error("[reencrypt] completed with decrypt failures — see ERROR lines above.");
      process.exitCode = 1;
    }
  } finally {
    await pg.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
