import Link from "next/link";
import { requireCapability } from "../../../../lib/auth";
import {
  CALL_STATE_FILTERS,
  LAST_PURCHASE_FILTERS,
  getOutOfCreditsSummary,
  listOutOfCredits,
  type CallStateFilter,
  type LastPurchaseFilter,
  type OutOfCreditsPage,
  type OutOfCreditsRow,
} from "../../../../lib/numbers";
import { isAdminRequestError, isAdminUnauthorized } from "../../../../lib/admin-http";
import { displayName } from "../../../../lib/identity";
import { customerHref } from "../../../../lib/customer";
import {
  formatCount,
  formatRelative,
  packCodeLabel,
  shortId,
  timestampTitle,
} from "../../../../lib/format";
import { CREDIT_CALL_RESULTS, CREDIT_CALL_RESULT_LABELS } from "../../../../lib/numbers-vocabulary";
import { PageHeader } from "../../../../components/page-header";
import { FilterPanel } from "../../../../components/filter-panel";
import { DataGrid, type GridColumn } from "../../../../components/data-grid";
import { Pager } from "../../../../components/pager";
import { SummaryCard, SummaryStrip } from "../../../../components/summary-cards";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import { NumbersTabs } from "../numbers-tabs";
import { LogCallButtons } from "../log-call-buttons";

export const dynamic = "force-dynamic";
export const metadata = { title: "Out-of-credits calls" };

/**
 * The out-of-credits call list (#2884; API #2755 part C).
 *
 * Companies whose usable balance is zero, newest first, keyset paged. The summary cards show
 * counts over the whole call list; the select filters narrow the list server-side. The route
 * never returns a phone: the "Phone" link opens the User accounts screen.
 */
export default async function OutOfCreditsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("read_business_numbers");

  const sp = await searchParams;
  const one = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
  const cursor = one(sp.cursor);
  const callStateRaw = one(sp.call_state);
  const callState = (CALL_STATE_FILTERS as readonly string[]).includes(callStateRaw ?? "")
    ? (callStateRaw as CallStateFilter)
    : undefined;
  const lastPurchaseRaw = one(sp.last_purchase);
  const lastPurchase = (LAST_PURCHASE_FILTERS as readonly string[]).includes(lastPurchaseRaw ?? "")
    ? (lastPurchaseRaw as LastPurchaseFilter)
    : undefined;
  const filtered = callState !== undefined || lastPurchase !== undefined;

  let page: OutOfCreditsPage | null = null;
  let summary: Awaited<ReturnType<typeof getOutOfCreditsSummary>> | null = null;
  let problem: "off" | "unavailable" | "cursor" | "error" | null = null;

  try {
    const [listData, summaryData] = await Promise.all([
      listOutOfCredits({ cursor, callState, lastPurchase }),
      Promise.resolve()
        .then(() => getOutOfCreditsSummary())
        .catch(() => null),
    ]);
    page = listData;
    summary = summaryData;
  } catch (err) {
    if (isAdminUnauthorized(err)) throw err;
    if (isAdminRequestError(err)) {
      if (err.status === 404) problem = "off";
      else if (err.status === 503) problem = "unavailable";
      else if (err.status === 400 && cursor) problem = "cursor";
      else problem = "error";
    } else {
      problem = "error";
    }
  }

  const stateCount = (key: CallStateFilter) =>
    summary?.by_call_state.find((b) => b.key === key)?.count ?? null;
  const otherCalls =
    summary === null
      ? null
      : (stateCount("no_answer") ?? 0) + (stateCount("wrong_number") ?? 0);
  const rows = page?.rows ?? [];

  const hrefFor = (patch: { call_state?: string; last_purchase?: string }) => {
    const q = new URLSearchParams();
    const cs = "call_state" in patch ? patch.call_state : callState;
    const lp = "last_purchase" in patch ? patch.last_purchase : lastPurchase;
    if (cs) q.set("call_state", cs);
    if (lp) q.set("last_purchase", lp);
    const qs = q.toString();
    return qs ? `/numbers/out-of-credits?${qs}` : "/numbers/out-of-credits";
  };

  const chips: { key: string; label: string; href: string }[] = [];
  if (callState) {
    chips.push({
      key: "call_state",
      label: `Call state: ${callState === "none" ? "No call yet" : CREDIT_CALL_RESULT_LABELS[callState]}`,
      href: hrefFor({ call_state: "" }),
    });
  }
  if (lastPurchase) {
    chips.push({
      key: "last_purchase",
      label: lastPurchase === "paid" ? "Has paid before" : "Never paid",
      href: hrefFor({ last_purchase: "" }),
    });
  }

  return (
    <div className="page page--list">
      <PageHeader
        back={{ href: "/numbers", label: "Numbers" }}
        title="Out-of-credits calls"
        description="Companies whose usable credits are zero, newest first, with their latest call."
        info={
          <>
            <p>
              These routes never carry a phone. Use the Phone link to open the company on User
              accounts, where the login and its contact details live.
            </p>
            <p>Logging a call records the result only — a closed code, never free text.</p>
          </>
        }
        filters={
          <>
            <FilterPanel
              headingId="ooc-filter-heading"
              heading="Filter the call list"
              filters={{ call_state: callState, last_purchase: lastPurchase }}
            >
              <form className="filters" method="get">
                <label className="field">
                  <span className="field__label">Call state</span>
                  <select className="field__input" name="call_state" defaultValue={callState ?? ""}>
                    <option value="">Any call state</option>
                    <option value="none">No call yet</option>
                    {CREDIT_CALL_RESULTS.map((result) => (
                      <option key={result} value={result}>
                        {CREDIT_CALL_RESULT_LABELS[result]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">Purchase history</span>
                  <select className="field__input" name="last_purchase" defaultValue={lastPurchase ?? ""}>
                    <option value="">Any</option>
                    <option value="paid">Has paid before</option>
                    <option value="never">Never paid</option>
                  </select>
                </label>
                <div className="filters__actions">
                  <button className="btn btn--primary" type="submit">
                    <Icon name={ACTION_ICON.filter} />
                    Apply filters
                  </button>
                </div>
              </form>
            </FilterPanel>
            {chips.length > 0 ? (
              <ul className="chiprow" aria-label="Active filters">
                {chips.map((chip) => (
                  <li key={chip.key}>
                    <Link className="chip chip--action" href={chip.href}>
                      {chip.label} <span aria-hidden="true">×</span>
                    </Link>
                  </li>
                ))}
                <li>
                  <Link className="btn btn--ghost btn--sm" href="/numbers/out-of-credits">
                    <Icon name={ACTION_ICON.clearFilters} />
                    Clear filters
                  </Link>
                </li>
              </ul>
            ) : null}
          </>
        }
      />
      <NumbersTabs active="out-of-credits" />

      {summary ? (
        <SummaryStrip label="Call list at a glance">
          <SummaryCard
            label="Out of credits"
            value={formatCount(summary.total)}
            countUpTo={summary.total}
            hint="Whole call list"
            href="/numbers/out-of-credits"
            active={!filtered}
          />
          <SummaryCard
            label="No call yet"
            value={formatCount(stateCount("none") ?? 0)}
            countUpTo={stateCount("none") ?? 0}
            hint="Awaiting a first call"
            href={hrefFor({ call_state: "none", last_purchase: "" })}
            active={callState === "none"}
            tone={(stateCount("none") ?? 0) > 0 ? "warn" : undefined}
          />
          <SummaryCard
            label="Reached — will buy"
            value={formatCount(stateCount("reached_will_buy") ?? 0)}
            countUpTo={stateCount("reached_will_buy") ?? 0}
            hint="Latest call result"
            href={hrefFor({ call_state: "reached_will_buy", last_purchase: "" })}
            active={callState === "reached_will_buy"}
            tone="ok"
          />
          <SummaryCard
            label="Reached — not now"
            value={formatCount(stateCount("reached_not_now") ?? 0)}
            countUpTo={stateCount("reached_not_now") ?? 0}
            hint="Latest call result"
            href={hrefFor({ call_state: "reached_not_now", last_purchase: "" })}
            active={callState === "reached_not_now"}
          />
          <SummaryCard
            label="Reached — declined"
            value={formatCount(stateCount("reached_declined") ?? 0)}
            countUpTo={stateCount("reached_declined") ?? 0}
            hint="Latest call result"
            href={hrefFor({ call_state: "reached_declined", last_purchase: "" })}
            active={callState === "reached_declined"}
          />
          <SummaryCard
            label="Not reached"
            value={formatCount(otherCalls ?? 0)}
            countUpTo={otherCalls ?? undefined}
            hint="No answer or wrong number"
            href={hrefFor({ call_state: "no_answer", last_purchase: "" })}
            active={callState === "no_answer" || callState === "wrong_number"}
          />
        </SummaryStrip>
      ) : null}

      <section className="panel" aria-labelledby="ooc-results" aria-live="polite">
        <div className="panel__head panel__head--row">
          <div>
            <h2 className="panel__title" id="ooc-results">
              Call list
            </h2>
            <p className="panel__sub">
              {page
                ? `${formatCount(rows.length)} compan${rows.length === 1 ? "y" : "ies"} on this page${filtered ? " under these filters" : ""}${page.next_cursor ? " · more pages follow" : ""}.${summary ? ` ${formatCount(summary.total)} in all.` : ""}`
                : "Nothing was fetched."}
            </p>
          </div>
        </div>

        {problem ? (
          <Problem problem={problem} />
        ) : page && page.rows.length > 0 ? (
          <DataGrid
            id="out-of-credits"
            caption="Companies whose credits ran out, newest first"
            columns={COLUMNS}
            rows={page.rows}
            rowKey={(row) => row.payer_id}
            rowLink={{
              column: "company",
              href: (row) => customerHref(row.payer_id),
              name: (row) =>
                (row.org_name === undefined ? null : displayName(row.org_name)) ??
                `company ${shortId(row.payer_id)}`,
              label: (row) =>
                row.org_name === undefined || displayName(row.org_name) === null
                  ? `Company ${shortId(row.payer_id)}`
                  : undefined,
            }}
            pager={
              <Pager
                basePath="/numbers/out-of-credits"
                params={{
                  ...(callState ? { call_state: callState } : {}),
                  ...(lastPurchase ? { last_purchase: lastPurchase } : {}),
                }}
                cursor={cursor}
                nextCursor={page.next_cursor}
                note="The list is keyset paged, so a call logged mid-scan cannot skip or repeat a company."
              />
            }
          />
        ) : filtered ? (
          <div className="state">
            <h3 className="state__title">No companies match these filters</h3>
            <p className="state__body">
              Nothing on the call list has this call state or purchase history. Clear the filters to
              see the whole list.
            </p>
            <div className="state__actions">
              <Link className="btn btn--ghost" href="/numbers/out-of-credits">
                <Icon name={ACTION_ICON.clearFilters} />
                Clear filters
              </Link>
            </div>
          </div>
        ) : (
          <div className="state">
            <h3 className="state__title">No company is out of credits</h3>
            <p className="state__body">
              Every countable company has a usable balance. This list fills when one spends or
              loses its last credit.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

function Problem({ problem }: { problem: "off" | "unavailable" | "cursor" | "error" }) {
  if (problem === "off") {
    return (
      <div className="state">
        <h3 className="state__title">Not switched on yet</h3>
        <p className="state__body">
          This deployment has not turned the numbers screen on. Nothing is wrong with your
          access.
        </p>
      </div>
    );
  }
  if (problem === "unavailable") {
    return (
      <div className="state state--error">
        <h3 className="state__title">Try again later</h3>
        <p className="state__body">
          A migration the call list reads has not been applied, so nothing was fetched.
        </p>
      </div>
    );
  }
  if (problem === "cursor") {
    return (
      <div className="state state--error">
        <h3 className="state__title">The page cursor was refused</h3>
        <p className="state__body">Nothing was fetched. Start from the first page.</p>
        <div className="state__actions">
          <Link className="btn btn--ghost" href="/numbers/out-of-credits">
            <Icon name={ACTION_ICON.back} />
            First page
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div className="state state--error">
      <h3 className="state__title">The call list did not load</h3>
      <p className="state__body">This is a fault on our side. Retry reads the same page again.</p>
      <div className="state__actions">
        <Link className="btn btn--ghost" href="/numbers/out-of-credits">
          <Icon name={ACTION_ICON.retry} />
          Retry
        </Link>
      </div>
    </div>
  );
}

const COLUMNS: readonly GridColumn<OutOfCreditsRow>[] = [
  {
    id: "company",
    header: "Company",
    text: "truncate",
    rowHeader: true,
    // The row's link (UI revamp P2a): the whole row opens the company, so the name is its text.
    cell: (row) => {
      const name = row.org_name === undefined ? null : displayName(row.org_name);
      return name ?? <span className="mono">{shortId(row.payer_id)}</span>;
    },
    title: (row) => (row.org_name === undefined ? row.payer_id : (row.org_name ?? row.payer_id)),
  },
  {
    id: "ran-out",
    header: "Ran out",
    width: "date",
    cell: (row) => (
      <time dateTime={row.ran_out_at} title={timestampTitle(row.ran_out_at)}>
        {formatRelative(row.ran_out_at)}
      </time>
    ),
  },
  {
    id: "last-purchase",
    header: "Last purchase",
    width: "date",
    cell: (row) =>
      row.last_purchase ? (
        <span title={timestampTitle(row.last_purchase.at)}>
          {formatRelative(row.last_purchase.at)}
          {row.last_purchase.pack_code ? ` · ${packCodeLabel(row.last_purchase.pack_code)}` : ""}
        </span>
      ) : (
        <span className="table__meta">Never paid</span>
      ),
  },
  {
    id: "last-open",
    header: "Last contact opened",
    width: "date",
    cell: (row) =>
      row.last_open_at ? (
        <time dateTime={row.last_open_at} title={timestampTitle(row.last_open_at)}>
          {formatRelative(row.last_open_at)}
        </time>
      ) : (
        <span className="table__meta">Never</span>
      ),
  },
  {
    id: "last-call",
    header: "Last call",
    width: "date",
    cell: (row) =>
      row.last_call ? (
        <span title={timestampTitle(row.last_call.called_at)}>
          {formatRelative(row.last_call.called_at)} ·{" "}
          {CREDIT_CALL_RESULT_LABELS[row.last_call.result]} ·{" "}
          <span className="mono">{shortId(row.last_call.admin_id)}</span>
        </span>
      ) : (
        <span className="table__meta">No call yet</span>
      ),
  },
  {
    id: "phone",
    header: "Phone",
    width: "short",
    cell: (row) => (
      <Link
        className="btn btn--ghost btn--sm"
        href={`/accounts?org_id=${encodeURIComponent(row.payer_id)}`}
        title="The phone is on the User accounts screen; this route never returns it."
      >
        <Icon name={ACTION_ICON.call} />
        <span>Phone</span>
      </Link>
    ),
  },
  {
    id: "log-call",
    header: "Log call",
    width: "actions",
    cell: (row) => <LogCallButtons payerId={row.payer_id} />,
  },
];
