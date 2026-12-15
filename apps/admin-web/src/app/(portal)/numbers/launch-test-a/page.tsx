import Link from "next/link";
import { requireCapability } from "../../../../lib/auth";
import {
  getLaunchCohortSummary,
  listLaunchCohort,
  type LaunchCohortPage,
  type LaunchFactory,
} from "../../../../lib/numbers";
import { isAdminRequestError, isAdminUnauthorized } from "../../../../lib/admin-http";
import { displayName } from "../../../../lib/identity";
import {
  formatCount,
  formatDate,
  formatRelative,
  shortId,
  timestampTitle,
} from "../../../../lib/format";
import { SummaryCard, SummaryStrip } from "../../../../components/summary-cards";
import { FilterPanel } from "../../../../components/filter-panel";
import {
  LAUNCH_TEST_CITY_GROUPS,
  LAUNCH_TEST_RESULT_LABELS,
  LAUNCH_TEST_RESULTS,
  LAUNCH_TEST_TRADE_GROUPS,
  NUMBERS_CITY_LABELS,
  NUMBERS_TRADE_LABELS,
  type LaunchTestCityGroup,
  type LaunchTestResult,
  type LaunchTestTradeGroup,
  type NumbersCityGroup,
  type NumbersTradeGroup,
} from "../../../../lib/numbers-vocabulary";
import { PageHeader } from "../../../../components/page-header";
import { DataGrid, type GridColumn } from "../../../../components/data-grid";
import { Pager } from "../../../../components/pager";
import { StatusPill } from "../../../../components/status-pill";
import { CopyId } from "../../../../components/copy-id";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import { NumbersTabs } from "../numbers-tabs";
import { RecordFactoryForm } from "./record-factory-form";
import { UpdateFactory } from "./update-factory";

export const dynamic = "force-dynamic";
export const metadata = { title: "Launch test A" };

/**
 * Launch test A (#2884; API #2755 part D) — the factories the desk sent profiles to.
 *
 * The desk records by hand what it did by hand: nothing here sends a profile, creates a payment
 * link or charges anyone. A factory's name is shown only when the route disclosed it; otherwise
 * the id is shown. The phone is never returned at all, only whether one is on file.
 */
export default async function LaunchTestAPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("read_business_numbers");

  const sp = await searchParams;
  const one = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
  const cursor = one(sp.cursor);
  const resultRaw = one(sp.result);
  const result = (LAUNCH_TEST_RESULTS as readonly string[]).includes(resultRaw ?? "")
    ? (resultRaw as LaunchTestResult)
    : undefined;
  const cityRaw = one(sp.city_group);
  const cityGroup = (LAUNCH_TEST_CITY_GROUPS as readonly string[]).includes(cityRaw ?? "")
    ? (cityRaw as LaunchTestCityGroup)
    : undefined;
  const tradeRaw = one(sp.trade_group);
  const tradeGroup = (LAUNCH_TEST_TRADE_GROUPS as readonly string[]).includes(tradeRaw ?? "")
    ? (tradeRaw as LaunchTestTradeGroup)
    : undefined;
  const filtered = result !== undefined || cityGroup !== undefined || tradeGroup !== undefined;

  let page: LaunchCohortPage | null = null;
  let summary: Awaited<ReturnType<typeof getLaunchCohortSummary>> | null = null;
  let problem: "off" | "unavailable" | "cursor" | "error" | null = null;

  try {
    const [pageData, summaryData] = await Promise.all([
      listLaunchCohort({
        cursor,
        ...(result ? { result } : {}),
        ...(cityGroup ? { cityGroup } : {}),
        ...(tradeGroup ? { tradeGroup } : {}),
      }),
      Promise.resolve()
        .then(() => getLaunchCohortSummary())
        .catch(() => null),
    ]);
    page = pageData;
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

  const rows = page?.rows ?? [];
  const resultCount = (key: LaunchTestResult) =>
    summary
      ? (summary.by_result.find((b) => b.key === key)?.count ?? 0)
      : rows.filter((r) => r.result === key).length;
  const totalFactories = summary ? summary.total : rows.length;
  const profilesSent = summary ? summary.profiles_sent : rows.reduce((n, r) => n + r.share_count, 0);
  const scopeHint = summary ? "Whole cohort" : filtered ? "On this page" : "On this page";

  const hrefFor = (patch: { result?: string; city_group?: string; trade_group?: string }) => {
    const q = new URLSearchParams();
    const r = "result" in patch ? patch.result : result;
    const c = "city_group" in patch ? patch.city_group : cityGroup;
    const t = "trade_group" in patch ? patch.trade_group : tradeGroup;
    if (r) q.set("result", r);
    if (c) q.set("city_group", c);
    if (t) q.set("trade_group", t);
    const qs = q.toString();
    return qs ? `/numbers/launch-test-a?${qs}` : "/numbers/launch-test-a";
  };
  const chips: { key: string; label: string; href: string }[] = [];
  if (result) {
    chips.push({ key: "result", label: `Result: ${LAUNCH_TEST_RESULT_LABELS[result]}`, href: hrefFor({ result: "" }) });
  }
  if (cityGroup) {
    chips.push({
      key: "city",
      label: `City: ${NUMBERS_CITY_LABELS[cityGroup as NumbersCityGroup] ?? cityGroup}`,
      href: hrefFor({ city_group: "" }),
    });
  }
  if (tradeGroup) {
    chips.push({ key: "trade", label: `Trade: ${tradeGroup.replace(/_/g, " ")}`, href: hrefFor({ trade_group: "" }) });
  }

  return (
    <div className="page">
      <PageHeader
        back={{ href: "/numbers", label: "Numbers" }}
        title="Launch test A"
        description="The factories the desk sent worker profiles to, and what each did with its link."
        info={
          <>
            <p>
              This screen records the desk's own work. It never sends a profile, creates a
              payment link or charges anyone.
            </p>
            <p>
              A factory's phone is never returned. The record carries whether one is on file; the
              desk keeps its call sheet elsewhere.
            </p>
          </>
        }
        filters={
          <>
            <FilterPanel
              headingId="lta-filter-heading"
              heading="Filter launch test A"
              filters={{ result, city_group: cityGroup, trade_group: tradeGroup }}
            >
              <form className="filters" method="get">
                <label className="field">
                  <span className="field__label">Result</span>
                  <select className="field__input" name="result" defaultValue={result ?? ""}>
                    <option value="">Any result</option>
                    {LAUNCH_TEST_RESULTS.map((value) => (
                      <option key={value} value={value}>
                        {LAUNCH_TEST_RESULT_LABELS[value]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">City group</span>
                  <select className="field__input" name="city_group" defaultValue={cityGroup ?? ""}>
                    <option value="">Any city</option>
                    {LAUNCH_TEST_CITY_GROUPS.map((value) => (
                      <option key={value} value={value}>
                        {NUMBERS_CITY_LABELS[value as NumbersCityGroup] ?? value}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">Trade group</span>
                  <select className="field__input" name="trade_group" defaultValue={tradeGroup ?? ""}>
                    <option value="">Any trade</option>
                    {LAUNCH_TEST_TRADE_GROUPS.map((value) => (
                      <option key={value} value={value}>
                        {NUMBERS_TRADE_LABELS[value as NumbersTradeGroup] ?? value}
                      </option>
                    ))}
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
                  <Link className="btn btn--ghost btn--sm" href="/numbers/launch-test-a">
                    <Icon name={ACTION_ICON.clearFilters} />
                    Clear filters
                  </Link>
                </li>
              </ul>
            ) : null}
          </>
        }
      />
      <NumbersTabs active="launch-test-a" />

      {page || summary ? (
        <SummaryStrip label="Launch test A at a glance">
          <SummaryCard
            label="Factories recorded"
            value={formatCount(totalFactories)}
            countUpTo={totalFactories}
            hint={scopeHint}
            href="/numbers/launch-test-a"
            active={!filtered}
          />
          <SummaryCard
            label="Paid"
            value={formatCount(resultCount("paid"))}
            countUpTo={resultCount("paid")}
            hint="Payment link paid"
            tone="ok"
            href={hrefFor({ result: "paid", city_group: "", trade_group: "" })}
            active={result === "paid"}
          />
          <SummaryCard
            label="Pending"
            value={formatCount(resultCount("pending"))}
            countUpTo={resultCount("pending")}
            hint="Result still pending"
            href={hrefFor({ result: "pending", city_group: "", trade_group: "" })}
            active={result === "pending"}
          />
          <SummaryCard
            label="Declined / no response"
            value={formatCount(resultCount("declined") + resultCount("no_response"))}
            countUpTo={resultCount("declined") + resultCount("no_response")}
            hint="Closed without a payment"
            href={hrefFor({ result: "declined", city_group: "", trade_group: "" })}
            active={result === "declined" || result === "no_response"}
          />
          <SummaryCard
            label="Profiles sent"
            value={formatCount(profilesSent)}
            countUpTo={profilesSent}
            hint="Workers sent with those factories"
          />
        </SummaryStrip>
      ) : null}

      <details className="dash-more" style={{ marginBottom: "var(--space-5)" }}>
        <summary className="btn btn--primary">
          <Icon name={ACTION_ICON.disclosure} className="disclosure__caret" />
          Record a factory
        </summary>
        <section className="panel" aria-labelledby="lta-add" style={{ marginTop: "var(--space-4)" }}>
          <div className="panel__head">
            <h2 className="panel__title" id="lta-add">
              Add factory
            </h2>
            <p className="panel__sub">
              Record one factory and the 1–5 workers whose profiles were sent to it.
            </p>
          </div>
          <RecordFactoryForm />
        </section>
      </details>

      <section className="panel" aria-labelledby="lta-list" aria-live="polite">
        <div className="panel__head">
          <h2 className="panel__title" id="lta-list">
            Factories
          </h2>
          <p className="panel__sub">
            {page
              ? `${formatCount(page.rows.length)} factor${page.rows.length === 1 ? "y" : "ies"} on this page${filtered ? " under these filters" : ""}.${summary ? ` ${formatCount(summary.total)} recorded in all.` : ""}`
              : "Nothing was fetched."}
          </p>
        </div>

        {problem ? (
          <Problem problem={problem} />
        ) : page && page.rows.length > 0 ? (
          <DataGrid
            id="launch-test-a"
            caption="Launch test A factories, newest first"
            columns={COLUMNS}
            rows={page.rows}
            rowKey={(row) => row.id}
            pager={
              <Pager
                basePath="/numbers/launch-test-a"
                params={{
                  ...(result ? { result } : {}),
                  ...(cityGroup ? { city_group: cityGroup } : {}),
                  ...(tradeGroup ? { trade_group: tradeGroup } : {}),
                }}
                cursor={cursor}
                nextCursor={page.next_cursor}
                note="The cohort is keyset paged, so recording a factory mid-scan cannot skip or repeat one."
              />
            }
          />
        ) : (
          <div className="state">
            <h3 className="state__title">No factory recorded yet</h3>
            <p className="state__body">
              Record the first factory above once the desk has sent its profiles.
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
          A migration the launch tests read has not been applied, so nothing was fetched.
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
          <Link className="btn btn--ghost" href="/numbers/launch-test-a">
            <Icon name={ACTION_ICON.back} />
            First page
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div className="state state--error">
      <h3 className="state__title">The factories did not load</h3>
      <p className="state__body">This is a fault on our side. Retry reads the same page again.</p>
      <div className="state__actions">
        <Link className="btn btn--ghost" href="/numbers/launch-test-a">
          <Icon name={ACTION_ICON.retry} />
          Retry
        </Link>
      </div>
    </div>
  );
}

const COLUMNS: readonly GridColumn<LaunchFactory>[] = [
  {
    id: "factory",
    header: "Factory",
    text: "truncate",
    rowHeader: true,
    cell: (row) => {
      const name = row.factory_name === undefined ? null : displayName(row.factory_name);
      return name ? (
        <span>{name}</span>
      ) : (
        <span className="mono" title={row.id}>
          {shortId(row.id)}
        </span>
      );
    },
    trail: (row) => <CopyId id={row.id} label="factory id" />,
    title: (row) => row.factory_name ?? row.id,
  },
  {
    id: "phone",
    header: "Phone",
    width: "short",
    cell: (row) => (
      <span className="table__meta">{row.has_phone ? "Phone on file" : "No phone"}</span>
    ),
  },
  {
    id: "city",
    header: "City group",
    width: "short",
    cell: (row) =>
      NUMBERS_CITY_LABELS[row.city_group as NumbersCityGroup] ?? row.city_group,
  },
  {
    id: "trade",
    header: "Trade group",
    width: "short",
    cell: (row) =>
      NUMBERS_TRADE_LABELS[row.trade_group as NumbersTradeGroup] ?? row.trade_group,
  },
  {
    id: "sent",
    header: "Profiles sent",
    width: "date",
    cell: (row) => (
      <span title={timestampTitle(row.sent_at)}>
        {formatRelative(row.sent_at)} ·{" "}
        <span className="mono">{shortId(row.sent_by_admin_id)}</span>
      </span>
    ),
  },
  {
    id: "link",
    header: "Payment link",
    text: "truncate",
    cell: (row) =>
      row.payment_link_ref ? (
        <span title={row.payment_link_ref}>
          {row.payment_link_ref.length > 32
            ? `${row.payment_link_ref.slice(0, 31)}…`
            : row.payment_link_ref}
          {row.link_created_at ? ` · ${formatDate(row.link_created_at)}` : ""}
        </span>
      ) : (
        <span className="table__meta">No link</span>
      ),
  },
  {
    id: "result",
    header: "Result",
    width: "status",
    cell: (row) => (
      <StatusPill
        value={row.result}
        label={LAUNCH_TEST_RESULT_LABELS[row.result]}
        tone={row.result === "paid" ? "ok" : row.result === "declined" ? "bad" : "warn"}
      />
    ),
  },
  {
    id: "paid",
    header: "Paid",
    width: "date",
    cell: (row) =>
      row.paid_at ? (
        <time dateTime={row.paid_at} title={timestampTitle(row.paid_at)}>
          {formatDate(row.paid_at)}
        </time>
      ) : (
        <span className="table__meta">—</span>
      ),
  },
  {
    id: "workers",
    header: "Workers sent",
    text: "wrap",
    cell: (row) => (
      <span title={row.worker_ids.join(", ")}>
        {row.worker_ids.map((workerId) => shortId(workerId)).join(", ")}
      </span>
    ),
  },
  {
    id: "actions",
    header: "Actions",
    width: "actions",
    cell: (row) => <UpdateFactory factory={row} />,
  },
];
