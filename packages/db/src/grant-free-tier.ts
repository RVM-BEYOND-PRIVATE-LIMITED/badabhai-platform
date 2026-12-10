/**
 * D6 — Matching V1 free-tier credit grant.
 *
 * Grants every EXISTING payer the V1 free-tier unlock credits (`match_config`
 * `free_unlock_credits`, 50 at launch): one `credit_ledger` row + a `payer_credits`
 * balance top-up.
 *
 * EXACTLY-ONCE IS A DB GUARANTEE, NOT A LOOP INVARIANT. Each ledger row carries
 * `idempotency_key = 'free_tier_grant:<payerId>'` ({@link freeTierIdempotencyKey}, shared with
 * `FreeTierService`). The grant goes through `grantCreditsWithinTx` (credit-wallet.ts, #2749),
 * which checks the key under the wallet row lock and writes nothing when it is already on the
 * ledger; `credit_ledger_idempotency_key_uq` (a full unique index on the nullable key, ADMIN-3a
 * H2) stays the backstop. So a re-run inserts NO second ledger row, NO second lot and moves NO
 * balance.
 *
 * Each payer's grant is ONE TRANSACTION: the wallet row, the `legacy` lot (no expiry), the
 * ledger line naming it and the balance move together, so the normal path cannot diverge at
 * all; `--repair-balances` exists for a pre-existing divergence, not for this script's own
 * failure mode.
 *
 * DRY-RUN IS THE DEFAULT; `--apply` writes.
 *
 * PRIVACY: opaque payer ids + integer credit amounts only. `payers` PII (encrypted email
 * / org name) is NEVER read — the script selects `payers.id` and nothing else.
 *
 *   pnpm db:grant:free-tier                       # dry run
 *   pnpm db:grant:free-tier --apply --signup-credits-open   # write
 *   pnpm db:grant:free-tier --apply --repair-balances       # balances only (no grant pending)
 *
 * DV-04 — production closes the sign-up credits (`SIGNUP_FREE_CREDITS_OFF`, compose default true),
 * and this script cannot read that switch. So `--apply` WRITES NO GRANT unless the operator also
 * passes `--signup-credits-open`, confirming the credits are meant to be given: without it a run
 * with grants pending fails before anything is written.
 */
import { eq, notInArray, sql as dsql } from "drizzle-orm";

import { createDbClient, type Database } from "./client";
import { freeTierIdempotencyKey, grantCreditsWithinTx, lotAlignmentWarning } from "./credit-wallet";
import { creditLedger, matchConfig, payerCredits, payers } from "./schema";
import {
  argFlag,
  asObject,
  finiteOrNull,
  parseCommonCli,
  printCounts,
  printFooter,
  printHeader,
} from "./match-v1-cli";

const NAME = "grant:free-tier";

/** DV-04 — the operator's confirmation that sign-up credits are open where this runs. */
export const SIGNUP_CREDITS_OPEN_FLAG = "signup-credits-open";

/**
 * DV-04 — refuse to write grants unless confirmed. A dry run, or an apply with nothing pending
 * (e.g. `--repair-balances` alone), is always allowed. Pure, so it is tested without a database.
 */
export function assertGrantsConfirmed(opts: {
  apply: boolean;
  pending: number;
  confirmed: boolean;
}): void {
  if (!opts.apply || opts.pending === 0 || opts.confirmed) return;
  throw new Error(
    `${opts.pending} grant(s) pending and --${SIGNUP_CREDITS_OPEN_FLAG} not given: sign-up ` +
      "credits are closed in production (SIGNUP_FREE_CREDITS_OFF). Nothing was written.",
  );
}

/** Fallback if `match_config` has not been seeded (D1 seeds 50). */
const FALLBACK_FREE_CREDITS = 50;

/**
 * The stable, per-payer idempotency key. Opaque; carries no PII and no value. Lives in
 * credit-wallet.ts since #2749 (the api's FreeTierService imports the same function); re-exported
 * here so this file's export surface is unchanged.
 */
export { freeTierIdempotencyKey };

async function readFreeCredits(db: Database): Promise<number> {
  const rows = await db
    .select({ config: matchConfig.config })
    .from(matchConfig)
    .where(eq(matchConfig.isActive, true))
    .limit(1);
  const cfg = asObject(rows[0]?.config);
  const n = cfg ? finiteOrNull(cfg.free_unlock_credits) : null;
  if (n === null || !Number.isInteger(n) || n < 1) {
    console.warn(
      `[${NAME}] no usable match_config.free_unlock_credits — falling back to ` +
        `${FALLBACK_FREE_CREDITS}. Run db:seed:match:vocabulary first.`,
    );
    return FALLBACK_FREE_CREDITS;
  }
  return n;
}

async function main(): Promise<void> {
  const opts = parseCommonCli(NAME);
  printHeader(NAME, opts);
  const repairBalances = argFlag("repair-balances");

  const { db, sql } = createDbClient(opts.databaseUrl, { max: 1 });
  try {
    const credits = await readFreeCredits(db);

    // ids ONLY — never touch the encrypted PII columns on `payers`.
    //
    // ADR-0037 — SUSPENDED payers are excluded. This runner grants real spendable credits
    // in BULK and unattended, so without the predicate every re-run tops up every account
    // the platform has banned. It is the one money path that no request guard can protect,
    // because it has no request and no principal: the only place to enforce the lifecycle
    // is in this query.
    //
    // `pending` is deliberately still included — a not-yet-verified signup is exactly who
    // the free tier is FOR, and the credits are unspendable until they verify (every
    // spending route is behind PayerAuthGuard, which requires `active`).
    //
    // NOT reversible by a later re-run: the grant is idempotency-keyed per payer, so a
    // payer suspended today and reinstated tomorrow simply becomes eligible on the next
    // run. Nothing is lost, only deferred.
    const allPayers = await db
      .select({ id: payers.id })
      .from(payers)
      // #2564 - an ARCHIVED company is not granted credits either.
      .where(notInArray(payers.status, ["suspended", "archived"]));

    const granted = await db
      .select({ key: creditLedger.idempotencyKey })
      .from(creditLedger)
      .where(dsql`${creditLedger.idempotencyKey} LIKE 'free_tier_grant:%'`);
    const alreadyGranted = new Set(granted.map((r) => r.key as string));

    const pending = allPayers.filter((p) => !alreadyGranted.has(freeTierIdempotencyKey(p.id)));

    assertGrantsConfirmed({
      apply: opts.apply,
      pending: pending.length,
      confirmed: argFlag(SIGNUP_CREDITS_OPEN_FLAG),
    });

    let ledgerWritten = 0;
    let balanceRowsWritten = 0;
    let raced = 0;

    if (opts.apply) {
      for (const p of pending) {
        await db.transaction(async (tx) => {
          // The same grant FreeTierService makes at signup: a never-expiring `legacy` lot, one
          // `grant` line naming it, the balance — or nothing at all when the key is on the ledger.
          const grant = await grantCreditsWithinTx(tx, {
            payerId: p.id,
            credits,
            lot: { source: "legacy", expiresAt: null },
            ledger: { reason: "grant", idempotencyKey: freeTierIdempotencyKey(p.id) },
          });
          const realigned = lotAlignmentWarning(p.id, grant.alignment);
          if (realigned) console.error(`[${NAME}] ${realigned}`);

          // The guarantee: the key already on the ledger ⇒ NO lot and NO balance movement.
          if (!grant.applied) {
            raced += 1;
            return;
          }
          ledgerWritten += 1;
          balanceRowsWritten += 1;
        });
      }
    }

    // Optional reconciliation: balance vs the ledger sum. Read-only unless --apply.
    let divergent = 0;
    let repaired = 0;
    if (repairBalances) {
      const rows = await sql<{ payer_id: string; balance: number; ledger_sum: number }[]>`
        SELECT pc.payer_id,
               pc.balance,
               COALESCE((SELECT sum(cl.delta)::int FROM credit_ledger cl
                         WHERE cl.payer_id = pc.payer_id), 0) AS ledger_sum
        FROM payer_credits pc
        WHERE pc.balance <> COALESCE((SELECT sum(cl.delta)::int FROM credit_ledger cl
                                      WHERE cl.payer_id = pc.payer_id), 0)
      `;
      divergent = rows.length;
      if (opts.apply) {
        for (const r of rows) {
          // The ledger is the source of truth (ADR-0010 §D5); balance is its
          // materialization. Never repair in the other direction.
          //
          // #2749 — this moves the balance WITHOUT touching the wallet's lots. That is
          // deliberate: the next wallet touch (a spend, a grant, the expiry sweep) re-aligns
          // the lots with the repaired balance under the wallet lock (`alignLotsWithBalance`)
          // and logs it, so a repair cannot leave the two apart for long.
          await db
            .update(payerCredits)
            .set({ balance: r.ledger_sum, updatedAt: dsql`now()` })
            .where(eq(payerCredits.payerId, r.payer_id));
          repaired += 1;
        }
      }
    }

    printCounts(NAME, {
      free_unlock_credits: credits,
      // Renamed from "payers total": the set is now payers ELIGIBLE for a grant, which
      // excludes suspended accounts. Reporting it as a total would silently understate
      // the payer base and hide that the runner is deliberately skipping people.
      "payers eligible (excl. suspended)": allPayers.length,
      "already granted (no-op)": allPayers.length - pending.length,
      "pending grant": pending.length,
      "ledger rows written": ledgerWritten,
      "balance rows written": balanceRowsWritten,
      "raced / already keyed": raced,
      ...(repairBalances
        ? { "balances divergent from ledger": divergent, "balances repaired": repaired }
        : {}),
    });
    printFooter(NAME, opts, ledgerWritten + repaired);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

// GUARDED ENTRYPOINT. This file exports `freeTierIdempotencyKey`, so it is importable — and an
// unguarded `main()` means importing that one helper GRANTS FREE TIER. Nothing imports it today;
// the guard is here so that staying true does not depend on anyone noticing.
if (require.main === module) {
  main().catch((err) => {
    // nosemgrep: javascript.lang.security.audit.unsafe-formatstring.unsafe-formatstring -- `SCRIPT` is a module-level string constant declared in this file, never input. This is the CLI's terminal error line; no user- or worker-supplied value reaches the template.
    console.error(`[${NAME}] failed:`, err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
