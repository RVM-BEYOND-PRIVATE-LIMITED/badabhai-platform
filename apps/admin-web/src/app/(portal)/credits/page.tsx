import Link from "next/link";
import { requireCapability } from "../../../lib/auth";
import { isAssignedScope } from "../../../lib/auth/scope";
import {
  getFinanceSummary,
  listLedger,
  type FinanceSummary,
  type LedgerRow,
  type ReasonBucket,
} from "../../../lib/entities";
import {
  creditReasonLabel,
  formatCount,
  formatDelta,
  formatRelative,
  formatRupees,
  packCodeLabel,
  shortId,
  timestampTitle,
} from "../../../lib/format";
import { PaymentsPostureBanner, MockMoneyTag } from "../../../components/payments-posture";
import { StatusPill } from "../../../components/status-pill";
import { CustomerLink } from "../../../components/customer-link";
import { Pager } from "../../../components/pager";
import { Stat } from "../../../components/stat";
import { PageHeader } from "../../../components/page-header";
import { DataGrid, type GridColumn } from "../../../components/data-grid";
import { NavPendingCue } from "../../../components/nav-pending";
import { CURSOR_REFUSAL, FirstPageAction, RetryActions } from "../../../components/retry-actions";
import { isUnknownValue, readRefusal } from "../../../lib/read-refusal";
import { LEDGER_REASONS } from "../../../lib/list-filter-values";
import { FilterChip } from "../../../components/filter-chip-link";
import { ACTION_ICON, Icon } from "@badabhai/icons";

export const dynamic = "force-dynamic";
export const metadata = { title: "Credits" };

const WINDOWS = [7, 30, 90];

/**
 * Credits — the platform's credit position and the movements behind it.
 *
 * Credits are REAL platform state: a balance genuinely entitles a payer to unlock contacts.
 * The ₹ amounts attached to them are not, while payments are mocked — hence the banner, and
 * the `simulated` tag on every rupee tile, which travels with a screenshot in a way a
 * page-top banner does not.
 *
 * The two are shown together deliberately: the balance is a MATERIALIZATION of the ledger,
 * and an operator asking "why is this number wrong" needs both sides to see a divergence.
 */
export default async function CreditsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireCapability("read_entities", "finance");
  const assigned = isAssignedScope(session);

  const sp = await searchParams;
  const one = (v: string | string[] | undefined) =>
    (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

  const windowDays = WINDOWS.includes(Number(one(sp.windowDays))) ? Number(one(sp.windowDays)) : 30;
  const cursor = one(sp.cursor);
  const reason = one(sp.reason);

  /**
   * The CURRENT query, rebuilt — so a "Retry" repeats what failed instead of resetting it.
   * The two retry links below pointed at `/credits?windowDays=N`, which silently dropped
   * `reason` and `cursor`: an operator filtered to a reason and three pages into the ledger
   * was returned, unannounced, to an unfiltered page one that looked like a successful
   * reload. `cursor` is included deliberately — retrying should land you where you were.
   */
  const queryHref = (() => {
    const qs = new URLSearchParams({ windowDays: String(windowDays) });
    if (reason) qs.set("reason", reason);
    return `/credits?${qs.toString()}`;
  })();
  const retryHref = cursor ? `${queryHref}&cursor=${encodeURIComponent(cursor)}` : queryHref;

  // Independent reads: a failing ledger must not blank the position, and vice versa.
  const [summaryRes, ledgerRes] = await Promise.allSettled([
    getFinanceSummary({ windowDays }),
    listLedger({ reason, cursor, limit: 25 }),
  ]);
  const summary = summaryRes.status === "fulfilled" ? summaryRes.value : null;
  const ledger = ledgerRes.status === "fulfilled" ? ledgerRes.value : null;
  /**
   * A refused ledger read is not an outage (final re-sweep O-3). The reason is the one filter that
   * reaches the ledger (the window is the position's, and only 7/30/90 are ever sent), and only a
   * reason the chips do not offer can be refused: a 400 with one refused the reason, one with
   * only a cursor (a chip's reason or none) refused the cursor, and one with neither is ours.
   */
  const ledgerRefusal =
    ledgerRes.status === "rejected"
      ? readRefusal(ledgerRes.reason, { filtered: isUnknownValue(reason, LEDGER_REASONS), cursor })
      : null;

  // The posture comes from whichever response arrived. If NEITHER did, nothing below renders
  // a rupee, so there is no unlabelled money on the page.
  const posture = summary?.payments ?? ledger?.payments ?? null;

  /**
   * ONE LINK PER TARGET ON THE SCREEN. Both of these states can render at once — on a fresh
   * platform the balances AND the ledger are empty, and in an outage both reads fail — and each
   * used to carry its own copy of the same action.
   *  - The empty ledger owns "Open payment orders": a purchase is what fills it, so that is
   *    where the link answers the question. The empty balances state offers it only when the
   *    ledger is not showing it.
   *  - The ledger's failure owns "Retry": it is the paged list, and its Retry repeats this whole
   *    address, cursor included — which re-reads the summary too. The summary's failure offers
   *    its own Retry only when the ledger is not showing one — and a REFUSED ledger shows none.
   */
  const ledgerOffersOrders = ledger !== null && ledger.items.length === 0 && !reason;
  const ledgerOffersRetry = ledger === null && ledgerRefusal === null;

  /**
   * The ONE way to drop the reason: in the ledger head while a reason is set, and inside the
   * refusal state instead when the server refused it — there it is the way out. It keeps the
   * window, so it is named for the one filter it removes.
   */
  const clearReason = reason ? (
    <Link className="btn btn--ghost" href={`/credits?windowDays=${windowDays}`}>
      <Icon name={ACTION_ICON.clearFilters} />
      Clear the reason filter
      <NavPendingCue message="Clearing the reason filter…" />
    </Link>
  ) : null;

  return (
    <div className="page">
      <PageHeader
        title="Credits"
        description="The platform's outstanding credit liability and every movement behind it."
        filters={
          /* The reporting window is a FILTER on the position below, not an action, so it sits
             in the filter row under the header rather than in the actions slot. */
          <nav className="filters--inline" aria-label="Reporting window">
            {WINDOWS.map((w) => (
              <FilterChip
                cursor={cursor}
                key={w}
                selected={w === windowDays}
                size="md"
                /* Keeps the ledger's reason filter; the two rows used to reset each other. */
                href={`/credits?windowDays=${w}${reason ? `&reason=${encodeURIComponent(reason)}` : ""}`}
              >
                <Icon name={ACTION_ICON.calendar} />
                {w}d
              </FilterChip>
            ))}
          </nav>
        }
      />

      {posture && <PaymentsPostureBanner posture={posture} />}

      {summary ? (
        <>
          <section aria-labelledby="cr-position">
            <h2 className="sr-only" id="cr-position">
              Credit position
            </h2>
            <div className="stats">
              <Stat label="Credits outstanding" value={formatCount(summary.outstanding_credits)} />
              <Stat
                label="Customers holding credits"
                value={formatCount(summary.payers_with_balance)}
              />
              <Stat
                label={`Settled in ${summary.window_days}d (${formatCount(summary.paid_orders.count)} orders)`}
                value={formatRupees(summary.paid_orders.amount_inr)}
                adornment={<MockMoneyTag posture={summary.payments} />}
                wide
              />
              <Stat
                label="Unsettled orders — started, never completed"
                value={formatCount(summary.unsettled_orders.count)}
                tone={summary.unsettled_orders.count > 0 ? "warn" : undefined}
              />
            </div>
          </section>

          <div className="cols">
            <section className="panel" aria-labelledby="cr-reason">
              <div className="panel__head">
                <h2 className="panel__title" id="cr-reason">
                  Movement by reason
                </h2>
                <p className="panel__sub">
                  Net credit change over the last {summary.window_days} days.
                </p>
              </div>
              {summary.by_reason.length === 0 ? (
                <div className="state">
                  <h3 className="state__title">
                    {assigned
                      ? "No credit movement in your assigned scope in this window"
                      : "No credit movement in this window"}
                  </h3>
                  {/* No "Widen to 90 days" button: it linked the same address as the 90d chip in
                      the reporting window above (and dropped the ledger's reason) — one target,
                      one link (final re-sweep O-2). The copy points at the chips instead. */}
                  <p className="state__body">
                    {assigned
                      ? `Nothing was granted, purchased, spent on an unlock or refunded for your assigned companies in the last ${summary.window_days} days. A quiet window is a real answer${windowDays !== 90 ? " — pick a longer reporting window above before treating it as a fault." : "."}`
                      : `Nothing was granted, purchased, spent on an unlock or refunded in the last ${summary.window_days} days. A quiet window is a real answer${windowDays !== 90 ? " — pick a longer reporting window above before treating it as a fault." : "."}`}
                  </p>
                </div>
              ) : (
                <DataGrid
                  id="credits-by-reason"
                  caption="Credit movement by reason"
                  columns={REASON_COLUMNS}
                  rows={summary.by_reason}
                  rowKey={(b) => b.reason}
                  viewControls={false}
                />
              )}
            </section>

            <section className="panel" aria-labelledby="cr-holders">
              <div className="panel__head">
                <h2 className="panel__title" id="cr-holders">
                  Largest balances
                </h2>
                <p className="panel__sub">Who is holding the outstanding credits.</p>
              </div>
              {summary.top_balances.length === 0 ? (
                <div className="state">
                  <h3 className="state__title">
                    {assigned
                      ? "No assigned customer holds a credit balance yet"
                      : "No customer holds a credit balance yet"}
                  </h3>
                  <p className="state__body">
                    {assigned
                      ? "Nothing has been granted or purchased for the companies and jobs in your assigned scope, so none of them holds credits to spend on an unlock. The ledger below is the place to confirm that."
                      : "Nothing has been granted or purchased, so no customer has credits to spend on an unlock. The ledger below is the place to confirm that."}
                  </p>
                  {ledgerOffersOrders ? null : (
                    <div className="state__actions">
                      <Link className="btn btn--ghost" href="/transactions">
                        <Icon name="receipt" />
                        Open payment orders
                      </Link>
                    </div>
                  )}
                </div>
              ) : (
                <DataGrid
                  id="credits-top-balances"
                  caption="Largest credit balances"
                  columns={BALANCE_COLUMNS}
                  rows={summary.top_balances}
                  rowKey={(b) => b.payer_id}
                  viewControls={false}
                />
              )}
            </section>
          </div>
        </>
      ) : (
        // The summary and the ledger are read independently on purpose, so this failure
        // states its own scope: the ledger below may well still be rendering.
        <section className="panel" aria-labelledby="cr-position-error">
          <div className="panel__head">
            <h2 className="panel__title" id="cr-position-error">
              Credit position
            </h2>
          </div>
          <div className="state state--error">
            <h3 className="state__title">The credit position is unavailable</h3>
            <p className="state__body">
              {ledgerOffersRetry
                ? "The finance summary did not load, so the outstanding balance and the movement breakdown are missing. The credit ledger below did not load either; its Retry reads both again."
                : ledgerRefusal
                  ? "The finance summary did not load, so the outstanding balance and the movement breakdown are missing. The credit ledger below is a separate read."
                  : "The finance summary did not load, so the outstanding balance and the movement breakdown are missing. The credit ledger below is a separate read and is unaffected."}
            </p>
            {ledgerOffersRetry ? null : (
              <div className="state__actions">
                <Link className="btn btn--ghost" href={retryHref}>
                  <Icon name={ACTION_ICON.retry} />
                  Retry
                </Link>
              </div>
            )}
          </div>
        </section>
      )}

      <section className="panel" aria-labelledby="cr-ledger" aria-live="polite">
        <div className="panel__head panel__head--row">
          <div>
            <h2 className="panel__title" id="cr-ledger">
              Credit ledger
            </h2>
            <p className="panel__sub">
              Append-only. Every grant, purchase, unlock debit and refund, newest first.
            </p>
          </div>
          {/* Clears the ledger's reason and KEEPS the reporting window above — one filter, so it
              is named for it ("Clear filters" means every filter, the bare route). */}
          {ledgerRefusal === "filters" ? null : clearReason}
        </div>

        <div className="filters filters--inline">
          {LEDGER_REASONS.map((r) => (
            <FilterChip
              key={r}
              selected={r === reason}
              href={`/credits?windowDays=${windowDays}&reason=${r}`}
              cursor={cursor}
            >
              {creditReasonLabel(r)}
            </FilterChip>
          ))}
        </div>

        {ledgerRefusal ? (
          <div className="state state--error">
            <h3 className="state__title">
              {ledgerRefusal === "filters"
                ? "The server rejected the reason filter"
                : CURSOR_REFUSAL.title}
            </h3>
            <p className="state__body">
              {ledgerRefusal === "filters"
                ? "Nothing was fetched. The reason in the address is not one the ledger records. Clear it to see every movement, newest first."
                : CURSOR_REFUSAL.body}
            </p>
            {/* No Retry: the request was refused and would be refused again. */}
            {ledgerRefusal === "filters" ? (
              <div className="state__actions">{clearReason}</div>
            ) : (
              <FirstPageAction href={queryHref} cursor={cursor} />
            )}
          </div>
        ) : ledger === null ? (
          <div className="state state--error">
            <h3 className="state__title">The ledger is unavailable</h3>
            <p className="state__body">
              {summary
                ? "The credit movements did not load. The position above is a separate read and is unaffected, so a balance shown there is still current."
                : "The credit movements did not load, and neither did the position above. Retry reads both again."}
            </p>
            {/* The ledger is the paged list on this page: Retry keeps its cursor, and with one
                in the query the first page is offered too. */}
            <RetryActions href={queryHref} cursor={cursor} />
          </div>
        ) : ledger.items.length === 0 ? (
          reason ? (
            <div className="state">
              <h3 className="state__title">No movements with this reason</h3>
              {/* The selected reason is not echoed back into the copy: it comes straight
                  from the query string, and the highlighted chip above already says which
                  one is active. */}
              <p className="state__body">
                Nothing has been recorded under the selected reason. Clear it to see every movement,
                newest first.
              </p>
            </div>
          ) : (
            <div className="state">
              <h3 className="state__title">
                {assigned
                  ? "No credit movements in your assigned scope yet"
                  : "No credit movements recorded yet"}
              </h3>
              <p className="state__body">
                {assigned
                  ? "Credits for the companies and jobs assigned to you appear here. If Campus has not sent your first assignment snapshot yet, there is nothing to show until it arrives."
                  : "The ledger is append-only and still empty: no pack has been purchased, no grant issued and no contact unlocked. It fills from the first purchase."}
              </p>
              <div className="state__actions">
                <Link className="btn btn--ghost" href="/transactions">
                  <Icon name="receipt" />
                  Open payment orders
                </Link>
              </div>
            </div>
          )
        ) : (
          <DataGrid
            id="credit-ledger"
            caption="Credit ledger, newest first"
            columns={LEDGER_COLUMNS}
            rows={ledger.items}
            rowKey={(row) => row.id}
            pager={
              <Pager
                basePath="/credits"
                params={{ reason, windowDays: String(windowDays) }}
                cursor={cursor}
                nextCursor={ledger.nextCursor}
                note="The ledger is append-only, so a keyset page is stable even as new movements arrive."
              />
            }
          />
        )}
      </section>
    </div>
  );
}

/** "Movement by reason" — the window's net change per reason, a bounded table on the grid (A4). */
const REASON_COLUMNS: readonly GridColumn<ReasonBucket>[] = [
  { id: "reason", header: "Reason", cell: (b) => creditReasonLabel(b.reason) },
  {
    id: "movements",
    header: "Movements",
    width: "number",
    className: "ui-num",
    cell: (b) => formatCount(b.movements),
  },
  {
    id: "net",
    header: "Net credits",
    width: "number",
    className: "ui-num",
    cell: (b) => formatDelta(b.credits_delta),
  },
  {
    id: "amount",
    header: "Amount",
    width: "money",
    className: "table__meta ui-num",
    // Only purchases carry a stamped price; a debit or a grant has no rupee amount, and showing
    // ₹0 would claim one.
    cell: (b) => (b.amount_inr > 0 ? formatRupees(b.amount_inr) : "—"),
  },
];

type TopBalance = FinanceSummary["top_balances"][number];

/** "Largest balances" — who holds the outstanding credits, a bounded table on the grid (A4). */
const BALANCE_COLUMNS: readonly GridColumn<TopBalance>[] = [
  {
    id: "customer",
    header: "Customer",
    width: "customer",
    // The summary serves the balance's role (#2106), so the cell goes straight to the Company or
    // the Agency; without one it keeps the address that redirects an agency on, and names no
    // persona.
    cell: (b) => <CustomerLink payerId={b.payer_id} payerRole={b.payer_role} />,
  },
  {
    id: "balance",
    header: "Balance",
    width: "number",
    className: "ui-num",
    cell: (b) => formatCount(b.balance),
  },
];

/** The credit ledger on the grid (A4, #2574): append-only movements, newest first. */
const LEDGER_COLUMNS: readonly GridColumn<LedgerRow>[] = [
  {
    id: "when",
    header: "When",
    width: "date",
    cell: (row) => (
      <time dateTime={row.created_at} title={timestampTitle(row.created_at)}>
        {formatRelative(row.created_at)}
      </time>
    ),
  },
  {
    id: "customer",
    header: "Customer",
    width: "customer",
    cell: (row) => <CustomerLink payerId={row.payer_id} payerRole={row.payer_role} />,
  },
  {
    id: "reason",
    header: "Reason",
    width: "short",
    // The pill shows the REASON, toned by direction — a debit spends credits, everything else
    // adds them. It used to borrow the applications tone map by value, which rendered the word
    // "applied" next to an ops grant.
    cell: (row) => (
      <StatusPill
        value={row.reason}
        label={creditReasonLabel(row.reason)}
        tone={row.delta < 0 ? "warn" : "ok"}
        title={`${row.reason} · ${row.delta < 0 ? "spends" : "adds"} credits`}
      />
    ),
  },
  {
    id: "credits",
    header: "Credits",
    width: "number",
    className: "ui-num",
    cell: (row) => formatDelta(row.delta),
  },
  {
    id: "amount",
    header: "Amount",
    width: "money",
    className: "table__meta ui-num",
    // A null price is a legacy row or a non-purchase. Rendering the current catalog price here
    // would retroactively rewrite what a past purchase appears to have cost.
    cell: (row) => (row.price_inr === null ? "—" : formatRupees(row.price_inr)),
  },
  {
    id: "reference",
    header: "Reference",
    className: "table__meta",
    cell: (row) => ledgerReference(row),
    title: (row) => ledgerReference(row),
  },
];

/** What a movement points at: the pack bought, the unlock paid for, or nothing. */
function ledgerReference(row: LedgerRow): string {
  if (row.pack_code) return packCodeLabel(row.pack_code);
  if (row.unlock_id) return `unlock ${shortId(row.unlock_id)}`;
  return "—";
}
