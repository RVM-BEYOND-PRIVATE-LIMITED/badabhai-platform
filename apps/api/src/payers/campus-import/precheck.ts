/**
 * #3121 items 3 and 9 — the PRE-CHECK: before move day, what the move would find on BadaBhai for
 * each Campus company of one export bundle, so the owner reviews the clash list and the no-phone
 * list first ("done when").
 *
 *   - a new account, or an existing one it would join (by phone, then e-mail);
 *   - a GSTIN CLASH: the company's GSTIN is already on a BadaBhai company record. The move never
 *     merges it automatically (it is an exception there too, `findExistingAccount`): an admin
 *     decides from `gstin_clashes.csv`, which names the existing account(s);
 *   - its sign-in phone state, and every company without a usable phone (`no_phone.csv`).
 *
 * READ ONLY. Every lookup runs in ONE `READ ONLY` transaction, so a pre-check against production
 * can write nothing. It needs no batch and no import ledger. It prints and writes ids, counts and
 * codes only: never a name, phone, e-mail or GSTIN.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { payers, type Database } from "@badabhai/db";
import type { PiiCryptoService } from "../../common/pii-crypto.service";
import type { CampusBundle } from "./bundle.schema";
import { cleanGstin, companyPhoneState, findExistingAccount } from "./import-companies";
import { decideCompany } from "./mapping";
import {
  GSTIN_CLASH_REASONS,
  csvText,
  isNoPhoneState,
  prepareEmptyFolder,
  writeOwnerLists,
  type OwnerListCompany,
} from "./verify-report";

export type PrecheckOutcome = "new_account" | "joins_account" | "exception" | "not_moved";

export interface PrecheckLine extends OwnerListCompany {
  outcome: PrecheckOutcome;
  /** The exception or not-moved reason code; null for a new or joined account. */
  reason: string | null;
  /** The existing account it would join (`joins_account`); null otherwise. */
  joinsPayerId: string | null;
  matchedBy: string | null;
}

export const PRECHECK_FILES = ["precheck.csv", "gstin_clashes.csv", "no_phone.csv"] as const;

/** Look every company up, read only. */
export async function precheckCompanies(
  db: Database,
  pii: PiiCryptoService,
  bundle: CampusBundle,
): Promise<PrecheckLine[]> {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Database;
    await tx.execute(sql`SET TRANSACTION READ ONLY`);
    const lines: PrecheckLine[] = [];
    for (const company of bundle.companies) {
      const decision = decideCompany(company, bundle.logins);
      const base = { companySourceId: company.source_id, clashReason: null, clashPayerIds: null, joinsPayerId: null, matchedBy: null };
      if (!decision.move) {
        lines.push({ ...base, outcome: "not_moved", reason: decision.reason, phone: null });
        continue;
      }
      const phone = companyPhoneState(decision);
      const match = await findExistingAccount(tx, pii, decision.phone, decision.email, cleanGstin(company.gst?.gstin));
      if (match.kind === "exception") {
        const clash = GSTIN_CLASH_REASONS.has(match.reason);
        lines.push({
          ...base,
          outcome: "exception",
          reason: match.reason,
          phone,
          clashReason: clash ? match.reason : null,
          clashPayerIds: clash && match.badabhaiPayerIds ? match.badabhaiPayerIds.join(" ") : null,
        });
      } else if (match.kind === "matched") {
        // As the import does: an archived or suspended account is never joined (an exception).
        const [existing] = await tx
          .select({ status: payers.status })
          .from(payers)
          .where(eq(payers.id, match.payerId))
          .limit(1);
        if (existing && (existing.status === "archived" || existing.status === "suspended")) {
          lines.push({ ...base, outcome: "exception", reason: `matched_account_${existing.status}`, phone, matchedBy: match.by });
        } else {
          lines.push({ ...base, outcome: "joins_account", reason: null, phone, joinsPayerId: match.payerId, matchedBy: match.by });
        }
      } else {
        lines.push({ ...base, outcome: "new_account", reason: null, phone });
      }
    }
    return lines;
  });
}

/** Counts for the console: ids and codes only. */
export function formatPrecheck(lines: readonly PrecheckLine[]): string[] {
  const tally = (pick: (l: PrecheckLine) => string | null) => {
    const t: Record<string, number> = {};
    for (const l of lines) {
      const k = pick(l);
      if (k !== null) t[k] = (t[k] ?? 0) + 1;
    }
    return Object.entries(t)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, n]) => `${k}=${n}`)
      .join(" ") || "none";
  };
  return [
    `companies: ${lines.length} ${tally((l) => l.outcome)}`,
    `  found an existing account by: ${tally((l) => l.matchedBy)}`,
    `  exceptions: ${tally((l) => (l.outcome === "exception" ? l.reason : null))}`,
    `GSTIN clashes (never merged; an admin decides): ${lines.filter((l) => l.clashReason !== null).length}`,
    `no usable sign-in phone (e-mail sign-in): ${tally((l) => (isNoPhoneState(l.phone) ? l.phone : null))}`,
  ];
}

/** Write `precheck.csv` (every company) and the two owner lists into an empty folder. */
export function writePrecheckFiles(dir: string, lines: readonly PrecheckLine[]): void {
  prepareEmptyFolder(dir);
  writeFileSync(
    join(dir, "precheck.csv"),
    csvText(
      ["company_source_id", "outcome", "reason", "joins_payer_id", "matched_by", "phone", "clash_payer_ids"],
      lines.map((l) => [l.companySourceId, l.outcome, l.reason, l.joinsPayerId, l.matchedBy, l.phone, l.clashPayerIds]),
    ),
    { flag: "wx" },
  );
  writeOwnerLists(dir, lines);
}
