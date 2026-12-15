"use client";

import { useMemo, useState } from "react";
import type { NumbersWeeklyMetric, NumbersWeeklyPoint } from "../../../lib/numbers";
import {
  describePoint,
  formatMetricChange,
  formatMetricValue,
  formatPercent,
} from "../../../lib/numbers-format";
import { MetricTrendChart } from "../../../components/charts";
import { packCodeLabel } from "../../../lib/format";
import { NumbersSparkline } from "./numbers-sparkline";

const KPI_IDS = [
  "paying_companies",
  "revenue_by_pack",
  "completed_profiles",
  "confirmed_hires",
  "contacts_per_hire",
] as const;

/**
 * Weekly Numbers explorer: KPI cards, one large interactive chart and a grouped metric list.
 * Every value comes from the server's stored cell; missing/suppressed/pending states are shown
 * as statements, never as zero.
 */
export function NumbersExplorer({
  metrics,
  groupTitles,
  mockMoney,
}: {
  metrics: readonly NumbersWeeklyMetric[];
  groupTitles: Record<string, string>;
  mockMoney: boolean;
}) {
  const liveMetrics = useMemo(
    () => metrics.filter((m) => m.availability === "live" && !m.pack),
    [metrics],
  );
  const initial =
    KPI_IDS.map((id) => liveMetrics.find((m) => m.id === id)).find(Boolean) ??
    liveMetrics.find((m) => m.kind === "headline") ??
    liveMetrics[0] ??
    metrics[0];
  const [selectedId, setSelectedId] = useState<string>(initial?.id ?? "");
  const [group, setGroup] = useState<string>("all");
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  const kpis = KPI_IDS.map((id) => liveMetrics.find((m) => m.id === id)).filter(
    (m): m is NumbersWeeklyMetric => m !== undefined,
  );
  const selected = metrics.find((m) => m.id === selectedId) ?? initial ?? metrics[0] ?? null;

  const groups: { id: string; title: string; diagnostic: boolean; metrics: NumbersWeeklyMetric[] }[] = [];
  for (const metric of metrics) {
    if (group !== "all" && metric.group !== group) continue;
    const last = groups.at(-1);
    if (last && last.id === metric.group) last.metrics.push(metric);
    else
      groups.push({
        id: metric.group,
        title: groupTitles[metric.group] ?? metric.group.replace(/_/g, " "),
        diagnostic: metric.kind === "diagnostic",
        metrics: [metric],
      });
  }
  const groupOptions = [...new Set(metrics.map((m) => m.group))];

  return (
    <div className="dash-escalation">
      <div className="numbers-kpi-grid" role="group" aria-label="Headline numbers">
        {kpis.map((metric) => {
          const latest = latestValue(metric);
          const change = metric.change;
          return (
            <button
              key={metric.id}
              type="button"
              className={`numbers-kpi${selectedId === metric.id ? " is-selected" : ""}`}
              aria-pressed={selectedId === metric.id}
              onClick={() => setSelectedId(metric.id)}
            >
              <span className="numbers-kpi__head">
                <span className="numbers-kpi__label">{metric.title}</span>
                {latest.tag ? <span className="pill">{latest.tag}</span> : null}
              </span>
              <span className="numbers-kpi__value">{latest.value}</span>
              <span className="numbers-kpi__foot">
                {change && metric.availability === "live" ? (
                  <span>
                    {formatMetricChange(change.absolute, metric.unit)}{" "}
                    {change.percent !== null ? `(${formatPercent(change.percent)})` : ""} vs last week
                  </span>
                ) : (
                  <span>{latest.note}</span>
                )}
                {mockMoney && metric.unit === "paise" ? <span className="pill pill--warn">simulated</span> : null}
              </span>
              {metric.series.length > 0 ? (
                <span className="numbers-kpi__spark" aria-hidden="true">
                  <Sparkline points={metric.series} unit={metric.unit} />
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {selected ? (
        <section className="panel" aria-labelledby="numbers-chart-heading">
          <div className="panel__head panel__head--row">
            <div>
              <h2 className="panel__title" id="numbers-chart-heading">
                {selected.title} over time
              </h2>
              <p className="panel__sub">
                {selected.availability === "live"
                  ? "Solid dots are stored values. Muted baseline dots are suppressed, pending or not computed — never zero."
                  : "Not available yet."}
              </p>
            </div>
            {selected.latest_complete ? (
              <span className="pill">
                Latest complete cohort: {selected.latest_complete.week_start} ·{" "}
                {describePoint(selected.latest_complete, selected.unit)}
              </span>
            ) : null}
          </div>
          {selected.availability === "live" && selected.series.length > 0 ? (
            <MetricTrendChart points={selected.series} unit={selected.unit} title={selected.title} />
          ) : (
            <div className="state">
              <h3 className="state__title">No series can be drawn</h3>
              <p className="state__body">
                {selected.reason ?? "This metric has no stored values for the selected filter."}
                {selected.waits_on ? ` Waits on ${selected.waits_on}.` : ""}
              </p>
            </div>
          )}
        </section>
      ) : null}

      <section className="panel metric-explorer" aria-labelledby="numbers-explorer-heading">
        <div className="panel__head panel__head--row">
          <div>
            <h2 className="panel__title" id="numbers-explorer-heading">
              All metrics
            </h2>
            <p className="panel__sub">
              Pick a metric to draw it above. Values stay the filtered cell&apos;s own stored value.
            </p>
          </div>
          <label className="bank-filters__check">
            <input
              type="checkbox"
              checked={showDiagnostics}
              onChange={(e) => setShowDiagnostics(e.target.checked)}
            />
            Show diagnostics
          </label>
        </div>
        <div className="chiprow" role="group" aria-label="Metric groups">
          <button
            type="button"
            className={`chip chip--action${group === "all" ? " chip--selected" : ""}`}
            aria-pressed={group === "all"}
            onClick={() => setGroup("all")}
          >
            All groups
          </button>
          {groupOptions.map((id) => (
            <button
              key={id}
              type="button"
              className={`chip chip--action${group === id ? " chip--selected" : ""}`}
              aria-pressed={group === id}
              onClick={() => setGroup(id)}
            >
              {groupTitles[id] ?? id.replace(/_/g, " ")}
            </button>
          ))}
        </div>

        {groups.map((g) => (
          <div className="metric-group" key={g.id} hidden={g.diagnostic && !showDiagnostics}>
            <h3 className="metric-group__title">
              {g.diagnostic ? "Diagnostics · " : ""}
              {g.title}
            </h3>
            <ul className="metric-rows">
              {g.metrics.map((metric) => {
                const latest = latestValue(metric);
                return (
                  <li
                    key={metric.id}
                    className={`metric-row${selectedId === metric.id ? " is-selected" : ""}`}
                    hidden={metric.kind === "diagnostic" && !showDiagnostics}
                  >
                    <button
                      type="button"
                      className="metric-row__title"
                      onClick={() => setSelectedId(metric.id)}
                      aria-pressed={selectedId === metric.id}
                    >
                      {metric.title}
                      {metric.pack ? ` · ${packCodeLabel(metric.pack)}` : ""}
                      {metric.unit === "paise" && mockMoney ? <span className="pill pill--warn">simulated</span> : null}
                    </button>
                    <span className="metric-row__value">
                      {latest.value}
                      {latest.tag ? <span className="metric-row__meta"> · {latest.tag}</span> : null}
                    </span>
                    <span className="metric-row__meta">
                      {metric.change
                        ? `${formatMetricChange(metric.change.absolute, metric.unit)} (${formatPercent(metric.change.percent)})`
                        : metric.availability === "not_available"
                          ? (metric.waits_on ? `waits on ${metric.waits_on}` : "Not available")
                          : "—"}
                    </span>
                    <span aria-hidden="true">
                      {metric.series.length > 0 ? <Sparkline points={metric.series} unit={metric.unit} /> : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {groups.length === 0 ? <p className="empty">No metrics in this group.</p> : null}
      </section>
    </div>
  );
}

function latestValue(metric: NumbersWeeklyMetric): { value: string; tag?: string; note?: string } {
  if (metric.availability === "not_available") {
    return {
      value: "Not available yet",
      tag: "unavailable",
      note: `${metric.reason ?? "No source"}${metric.waits_on ? ` — waits on ${metric.waits_on}` : ""}`,
    };
  }
  if (metric.latest_complete !== undefined && metric.latest_complete !== null) {
    return {
      value: describePoint(metric.latest_complete, metric.unit),
      tag: "latest complete cohort",
      note: `cohort week ${metric.latest_complete.week_start}`,
    };
  }
  if (metric.latest_complete === null) {
    return { value: "No complete cohort yet", tag: "pending", note: "The newest cohorts are still open." };
  }
  const point = metric.series.at(-1);
  if (point?.suppressed) {
    return { value: "fewer than 5", tag: "withheld", note: "Withheld to protect individuals." };
  }
  if (point?.pending) return { value: "Window not closed", tag: "pending", note: "Cohort window still open." };
  if (metric.this_week === null) {
    const prev = metric.series.at(-2);
    if (prev?.suppressed) return { value: "fewer than 5", tag: "withheld", note: "Withheld to protect individuals." };
    return {
      value: point && point.definition_version === null ? "Not computed" : "—",
      tag: "no value yet",
      note: point && point.definition_version === null ? "This week was not computed." : "No stored value.",
    };
  }
  return {
    value: formatMetricValue(metric.this_week, metric.unit),
    tag: metric.kind === "headline" && metric.availability === "live" ? "partial" : undefined,
    note: "This week is still running.",
  };
}

function Sparkline({ points, unit }: { points: readonly NumbersWeeklyPoint[]; unit: string }) {
  return (
    <span className="numbers-spark-mini">
      <NumbersSparkline points={points} unit={unit} label="" />
    </span>
  );
}
