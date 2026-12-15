import Link from "next/link";
import { requireCapability } from "../../../lib/auth";
import {
  getNumbersDefinitions,
  getWeeklyNumbers,
  type NumbersDefinitions,
} from "../../../lib/numbers";
import {
  isAdminRequestError,
  isAdminUnauthorized,
} from "../../../lib/admin-http";
import { readRefusal, type ReadRefusal } from "../../../lib/read-refusal";
import { formatCount, timestampTitle } from "../../../lib/format";
import {
  NUMBERS_CITY_LABELS,
  NUMBERS_TRADE_LABELS,
} from "../../../lib/numbers-vocabulary";
import { PageHeader } from "../../../components/page-header";
import { PaymentsPostureBanner } from "../../../components/payments-posture";
import { StatusPill } from "../../../components/status-pill";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import { NumbersFilterBar } from "./numbers-filter-bar";
import { NumbersTabs } from "./numbers-tabs";
import { NumbersExplorer } from "./numbers-explorer";
import { isUnknownValue } from "../../../lib/read-refusal";

export const dynamic = "force-dynamic";
export const metadata = { title: "Numbers" };

type ReadProblem = "off" | "unavailable" | "filters" | "error";

/**
 * Weekly numbers (#2884; API #2755 parts A and B).
 *
 * The figures are the `numbers_weekly` snapshot's own cells, never a live table read. KPI cards,
 * one large interactive chart and a grouped explorer replace the former wall of five-column
 * tables; the full definitions stay one click away.
 */
export default async function NumbersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("read_business_numbers");

  const sp = await searchParams;
  const one = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value[0] : value)?.trim() || undefined;

  const city = one(sp.city) ?? "all";
  const trade = one(sp.trade) ?? "all";
  const weeks = one(sp.weeks) ?? "12";
  const weeksNumber = Number(weeks);
  const weeksInvalid = !Number.isInteger(weeksNumber) || weeksNumber < 1 || weeksNumber > 26;
  const filtered =
    isUnknownValue(city, ["all", "ncr", "pune", "ahmedabad", "other", "unknown"]) ||
    isUnknownValue(trade, [
      "all",
      "cnc_operator",
      "cnc_cam_programmer",
      "sheet_metal",
      "cad_3d_designer",
      "other",
      "unknown",
    ]) ||
    weeksInvalid;

  const [weeklyRes, definitionsRes] = await Promise.allSettled([
    getWeeklyNumbers({ city, trade, weeks }),
    getNumbersDefinitions(),
  ]);

  if (weeklyRes.status === "rejected" && isAdminUnauthorized(weeklyRes.reason)) {
    throw weeklyRes.reason;
  }

  const weekly = weeklyRes.status === "fulfilled" ? weeklyRes.value : null;
  const definitions = definitionsRes.status === "fulfilled" ? definitionsRes.value : null;
  const problem: ReadProblem | null =
    weeklyRes.status === "rejected"
      ? requestProblem(weeklyRes.reason, filtered, Boolean(one(sp.cursor)))
      : null;
  const definitionsProblem: ReadProblem | null =
    definitionsRes.status === "rejected"
      ? requestProblem(definitionsRes.reason, false, false)
      : null;
  const refusal: ReadRefusal =
    weeklyRes.status === "rejected"
      ? readRefusal(weeklyRes.reason, { filtered, cursor: undefined })
      : null;

  const retryHref = queryHref({ city, trade, weeks });
  const posture = weekly?.payments_posture ?? definitions?.payments ?? null;
  const groupTitles: Record<string, string> = {};
  for (const group of definitions?.metric_groups ?? []) groupTitles[group.id] = group.title;

  return (
    <div className="page">
      <PageHeader
        title="Numbers"
        description="The company's weekly business figures, as the nightly snapshot counted them."
        info={
          <>
            <p>
              Every figure is the filtered cell&apos;s own stored value. A roll-up is counted from
              the source rows, never by adding suppressed cells together.
            </p>
            <p>
              The current week is always in progress. A week that ends before the first real
              payment is marked in the chart.
            </p>
          </>
        }
        filters={
          <NumbersFilterBar city={city} trade={trade} weeks={weeks} />
        }
      />
      <NumbersTabs active="weekly" />

      {posture && <PaymentsPostureBanner posture={posture} />}

      {problem ? (
        <ReadProblemPanel problem={problem} retryHref={retryHref} refusal={refusal} />
      ) : weekly ? (
        <>
          <section className="panel" aria-labelledby="numbers-headline">
            <div className="panel__head panel__head--row">
              <div>
                <h2 className="panel__title" id="numbers-headline">
                  Headline numbers
                </h2>
                <p className="panel__sub">
                  {NUMBERS_CITY_LABELS[city as keyof typeof NUMBERS_CITY_LABELS] ?? city} ·{" "}
                  {NUMBERS_TRADE_LABELS[trade as keyof typeof NUMBERS_TRADE_LABELS] ?? trade} · the
                  last {weeks} week{weeksNumber === 1 ? "" : "s"}.
                  {weekly.computed_at ? (
                    <>
                      {" "}
                      Computed{" "}
                      <time dateTime={weekly.computed_at} title={timestampTitle(weekly.computed_at)}>
                        {timestampTitle(weekly.computed_at).split(" · ")[0]}
                      </time>
                      .
                    </>
                  ) : null}
                </p>
              </div>
            </div>
            <NumbersExplorer
              metrics={weekly.metrics}
              groupTitles={groupTitles}
              mockMoney={weekly.payments_posture.mode === "mock"}
            />
          </section>

          <details className="dash-more">
            <summary>
              <Icon name={ACTION_ICON.disclosure} className="disclosure__caret" />
              About these numbers — definitions, exclusions and metric rules
            </summary>
            <AboutNumbers definitions={definitions} problem={definitionsProblem} />
          </details>
        </>
      ) : null}
    </div>
  );
}

function requestProblem(err: unknown, filtered: boolean, hasCursor: boolean): ReadProblem {
  if (isAdminRequestError(err)) {
    if (err.status === 404) return "off";
    if (err.status === 503) return "unavailable";
    if (err.status === 400 && (filtered || hasCursor)) return "filters";
  }
  return "error";
}

function ReadProblemPanel({
  problem,
  retryHref,
  refusal,
}: {
  problem: ReadProblem;
  retryHref: string;
  refusal: ReadRefusal;
}) {
  if (problem === "off") {
    return (
      <section className="panel" aria-labelledby="numbers-off">
        <div className="panel__head">
          <h2 className="panel__title" id="numbers-off">
            Not switched on yet
          </h2>
        </div>
        <div className="state">
          <h3 className="state__title">The numbers screen is switched off</h3>
          <p className="state__body">
            This deployment has not turned the numbers screen on. Nothing is wrong with your
            access, and no figure was read.
          </p>
        </div>
      </section>
    );
  }
  if (problem === "unavailable") {
    return (
      <section className="panel" aria-labelledby="numbers-unavailable">
        <div className="panel__head">
          <h2 className="panel__title" id="numbers-unavailable">
            Try again later
          </h2>
        </div>
        <div className="state state--error">
          <h3 className="state__title">The numbers tables are not ready yet</h3>
          <p className="state__body">
            A migration this screen reads has not been applied, so nothing was fetched. This is
            not an empty week — it is a missing table.
          </p>
        </div>
      </section>
    );
  }
  if (problem === "filters") {
    return (
      <section className="panel" aria-labelledby="numbers-filter-error">
        <div className="panel__head">
          <h2 className="panel__title" id="numbers-filter-error">
            The server rejected that filter
          </h2>
        </div>
        <div className="state state--error">
          <h3 className="state__title">
            {refusal === "filters" ? "One of the filter values is not known" : "The page cursor was refused"}
          </h3>
          <p className="state__body">
            Nothing was fetched. City, trade and weeks are closed values; use the filters above or
            clear them.
          </p>
          <div className="state__actions">
            <Link className="btn btn--ghost" href="/numbers">
              <Icon name={ACTION_ICON.clearFilters} />
              Clear filters
            </Link>
          </div>
        </div>
      </section>
    );
  }
  return (
    <section className="panel" aria-labelledby="numbers-error">
      <div className="panel__head">
        <h2 className="panel__title" id="numbers-error">
          The weekly numbers are unavailable
        </h2>
      </div>
      <div className="state state--error">
        <h3 className="state__title">The figures did not load</h3>
        <p className="state__body">
          This is a fault on our side rather than anything in the filters. Retry reads the same
          week again.
        </p>
        <div className="state__actions">
          <Link className="btn btn--ghost" href={retryHref}>
            <Icon name={ACTION_ICON.retry} />
            Retry
          </Link>
        </div>
      </div>
    </section>
  );
}

function AboutNumbers({
  definitions,
  problem,
}: {
  definitions: NumbersDefinitions | null;
  problem: ReadProblem | null;
}) {
  if (problem || !definitions) {
    return (
      <section className="panel" aria-labelledby="numbers-about-error">
        <div className="panel__head">
          <h2 className="panel__title" id="numbers-about-error">
            About these numbers
          </h2>
        </div>
        {problem === "off" ? (
          <div className="state">
            <h3 className="state__title">Not switched on yet</h3>
            <p className="state__body">
              This deployment has not turned the numbers screen on, so the definitions are not
              available either.
            </p>
          </div>
        ) : problem === "unavailable" ? (
          <div className="state state--error">
            <h3 className="state__title">Try again later</h3>
            <p className="state__body">
              The definitions table is not ready yet, so this panel could not be read.
            </p>
          </div>
        ) : (
          <div className="state state--error">
            <h3 className="state__title">The definitions could not be loaded</h3>
            <p className="state__body">
              The figures above are unaffected. This panel explains how they are counted, and
              that read failed.
            </p>
            <div className="state__actions">
              <Link className="btn btn--ghost" href="/numbers">
                <Icon name={ACTION_ICON.retry} />
                Retry
              </Link>
            </div>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="panel" aria-labelledby="numbers-about">
      <div className="panel__head">
        <h2 className="panel__title" id="numbers-about">
          About these numbers
        </h2>
        <p className="panel__sub">
          Version {definitions.definition_version}. Every figure on this screen is counted under
          these rules.
        </p>
      </div>

      <div className="panel-section">
        <h3 className="panel__section-title">The week</h3>
        <dl className="detail-list">
          <div><dt>Rule</dt><dd>{definitions.week.rule}</dd></div>
          <div><dt>Time zone</dt><dd>{definitions.week.time_zone} ({definitions.week.utc_offset})</dd></div>
          <div><dt>Starts on</dt><dd>{definitions.week.starts_on}</dd></div>
          <div><dt>Small cell floor</dt><dd>{formatCount(definitions.small_cell_floor)} workers</dd></div>
        </dl>
      </div>

      <div className="panel-section">
        <h3 className="panel__section-title">Who is left out</h3>
        <p className="panel__sub"><strong>Companies:</strong> {definitions.exclusions.companies}</p>
        <p className="panel__sub"><strong>Workers:</strong> {definitions.exclusions.workers}</p>
      </div>

      <div className="panel-section">
        <h3 className="panel__section-title">City groups</h3>
        <p className="panel__sub">{definitions.cities.buckets}</p>
        <p className="panel__sub">{definitions.cities.normalisation}</p>
        <ul className="chips">
          {definitions.cities.groups.map((group) => (
            <li className="chip" key={group.id}>
              <strong>{group.title}</strong>
              {group.members.length > 0 ? ` · ${group.members.join(", ")}` : null}
            </li>
          ))}
        </ul>
      </div>

      <div className="panel-section">
        <h3 className="panel__section-title">Trade groups</h3>
        <p className="panel__sub">{definitions.trades.buckets}</p>
        <ul className="chips">
          {definitions.trades.groups.map((group) => (
            <li className="chip" key={group.id}>
              <strong>{group.title}</strong>
              {group.role_kinds.length + group.taxonomy_roles.length > 0
                ? ` · ${[...group.role_kinds, ...group.taxonomy_roles].join(", ")}`
                : null}
            </li>
          ))}
        </ul>
      </div>

      <div className="panel-section">
        <h3 className="panel__section-title">What each figure means</h3>
        {definitions.metric_groups.map((group) => (
          <details key={group.id} className="chart-table">
            <summary>
              <Icon name={ACTION_ICON.disclosure} className="disclosure__caret" />
              {group.number}. {group.title} ({group.metrics.length})
            </summary>
            <ul className="list">
              {group.metrics.map((metric) => (
                <li key={metric.id}>
                  <strong>{metric.title}</strong>{" "}
                  <StatusPill
                    value={metric.availability.status}
                    label={metric.availability.status === "live" ? "Live" : "Not available"}
                    tone={metric.availability.status === "live" ? "ok" : "warn"}
                  />{" "}
                  <span className="table__meta">{metric.unit}</span>
                  <p className="panel__sub">{metric.source}</p>
                  <p className="panel__sub">{metric.rule}</p>
                  {metric.availability.status === "not_available" ? (
                    <p className="field__help">
                      Not available yet: {metric.availability.reason} (waits on {metric.availability.waits_on}).
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>
    </section>
  );
}

function queryHref({ city, trade, weeks }: { city: string; trade: string; weeks: string }): string {
  const q = new URLSearchParams();
  if (city !== "all") q.set("city", city);
  if (trade !== "all") q.set("trade", trade);
  if (weeks !== "12") q.set("weeks", weeks);
  const s = q.toString();
  return s ? `/numbers?${s}` : "/numbers";
}
