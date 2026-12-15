"use client";

import { useMemo, useState } from "react";
import { Icon } from "@badabhai/icons";
import { describePoint, formatMetricValue } from "../lib/numbers-format";

/**
 * Dependency-free chart primitives for the admin console.
 * All values are plain data; no chart draws an absent/pending/suppressed value as zero.
 */

export function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const exponent = Math.floor(Math.log10(value));
  const base = 10 ** exponent;
  const scaled = value / base;
  const step = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 2.5 ? 2.5 : scaled <= 5 ? 5 : 10;
  return step * base;
}

export function formatAxisValue(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_00_00_000) return `${(value / 1_00_00_000).toFixed(1).replace(/\.0$/, "")}Cr`;
  if (abs >= 1_00_000) return `${(value / 1_00_000).toFixed(1).replace(/\.0$/, "")}L`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export interface ColumnPoint {
  key: string;
  /** Short axis label. */
  label: string;
  /** Full name for tooltip/table. */
  title?: string;
  value: number;
}

/** Vertical bars over time/categories. Bars are buttons, so hover, touch and keyboard all work. */
export function ColumnChart({
  points,
  seriesName,
  unit = "",
  height = "var(--chart-h-sm)",
}: {
  points: readonly ColumnPoint[];
  seriesName: string;
  unit?: string;
  height?: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const max = useMemo(() => niceMax(Math.max(...points.map((p) => p.value), 0)), [points]);
  const ticks = [max, max * 0.75, max * 0.5, max * 0.25, 0];
  const total = points.reduce((n, p) => n + p.value, 0);
  const shown = active !== null ? points[active] : null;
  const labelEvery = Math.max(1, Math.ceil(points.length / 8));
  const summary = `${seriesName}: ${points.length} periods, total ${total}${unit ? ` ${unit}` : ""}.`;

  return (
    <div className="chart" role="group" aria-label={summary} style={{ ["--chart-cols" as string]: String(points.length) }}>
      <div className="chart__readout" aria-live="polite">
        {shown ? (
          <>
            <strong>{shown.title ?? shown.label}</strong>
            <span>
              {shown.value.toLocaleString("en-IN")} {unit}
            </span>
          </>
        ) : (
          <>
            <span>{points.length} periods</span>
            <span>
              Total {total.toLocaleString("en-IN")} {unit}
            </span>
          </>
        )}
      </div>
      <div className="colchart" style={{ height }}>
        <div className="colchart__axis" aria-hidden="true">
          {ticks.map((t, i) => (
            <span key={i}>{formatAxisValue(t)}</span>
          ))}
        </div>
        <div className="colchart__plot">
          <div className="colchart__grid" aria-hidden="true">
            {ticks.map((_, i) => (
              <span key={i} />
            ))}
          </div>
          <div className="colchart__bars">
            {points.map((p, i) => (
              <button
                key={p.key}
                type="button"
                className={`colchart__bar${active === i ? " is-active" : ""}`}
                onMouseEnter={() => setActive(i)}
                onMouseLeave={() => setActive(null)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
                onClick={() => setActive((cur) => (cur === i ? null : i))}
                aria-label={`${p.title ?? p.label}: ${p.value.toLocaleString("en-IN")} ${unit}`}
              >
                <span
                  className="colchart__fill"
                  style={{ height: `${Math.max(p.value <= 0 ? 0 : 2, (p.value / max) * 100)}%` }}
                />
              </button>
            ))}
          </div>
          <div className="colchart__x" aria-hidden="true">
            {points.map((p, i) => (
              <span key={p.key}>{i % labelEvery === 0 || i === points.length - 1 ? p.label : ""}</span>
            ))}
          </div>
        </div>
      </div>
      <details className="chart-table">
        <summary><Icon name="caret-down" className="disclosure__caret" />View as table</summary>
        <div className="tablewrap">
          <table className="table">
            <caption className="sr-only">{seriesName}</caption>
            <thead>
              <tr>
                <th scope="col">Period</th>
                <th scope="col">{seriesName}</th>
              </tr>
            </thead>
            <tbody>
              {points.map((p) => (
                <tr key={p.key}>
                  <td>{p.title ?? p.label}</td>
                  <td className="ui-num">
                    {p.value.toLocaleString("en-IN")} {unit}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

export interface TrendPoint {
  week_start: string;
  value: number | null;
  suppressed: boolean;
  pending: boolean;
  before_real_payments?: boolean;
  frozen?: boolean;
  definition_version?: number | null;
}

/** The large Numbers chart: a line per run of plottable points, gaps never drawn as zero. */
export function MetricTrendChart({
  points,
  unit,
  title,
}: {
  points: readonly TrendPoint[];
  unit: string;
  title: string;
}) {
  const formatValue = (value: number) => formatMetricValue(value, unit);
  const describe = (point: TrendPoint) =>
    describePoint(
      {
        value: point.value,
        suppressed: point.suppressed,
        pending: point.pending,
        definition_version: point.definition_version ?? 1,
      },
      unit,
    );
  const [active, setActive] = useState<number | null>(null);
  const width = 720;
  const height = 260;
  const pad = { left: 62, right: 18, top: 18, bottom: 34 };
  const usable = points.filter(
    (p) => p.value !== null && !p.suppressed && !p.pending,
  ) as (TrendPoint & { value: number })[];
  const minRaw = usable.length > 0 ? Math.min(...usable.map((p) => p.value)) : 0;
  const maxRaw = usable.length > 0 ? Math.max(...usable.map((p) => p.value)) : 0;
  const min = unit === "share" || unit === "count" || unit === "paise" ? 0 : Math.min(0, minRaw);
  const max = unit === "share" ? 1 : niceMax(Math.max(maxRaw, min + 1));
  const span = max - min || 1;
  const x = (i: number) =>
    points.length <= 1
      ? width / 2
      : pad.left + (i * (width - pad.left - pad.right)) / (points.length - 1);
  const y = (value: number) =>
    height - pad.bottom - ((value - min) / span) * (height - pad.top - pad.bottom);

  const runs: { i: number; value: number }[][] = [];
  let current: { i: number; value: number }[] = [];
  points.forEach((p, i) => {
    if (p.value === null || p.suppressed || p.pending) {
      if (current.length > 0) runs.push(current);
      current = [];
      return;
    }
    current.push({ i, value: p.value });
  });
  if (current.length > 0) runs.push(current);

  const ticks = [max, max - span * 0.25, max - span * 0.5, max - span * 0.75, min];
  const activePoint = active !== null ? points[active] : null;
  const firstWeek = points[0]?.week_start ?? "";
  const lastWeek = points[points.length - 1]?.week_start ?? "";

  return (
    <div className="trend-chart" role="group" aria-label={`${title} over ${points.length} weeks`}>
      <div className="trend-chart__readout" aria-live="polite">
        {activePoint ? (
          <>
            <strong>Week of {activePoint.week_start}</strong>
            <span>{describe(activePoint)}</span>
            {activePoint.frozen ? <span className="pill">frozen</span> : null}
          </>
        ) : (
          <>
            <span>
              {firstWeek} to {lastWeek}
            </span>
            <span>{usable.length} plotted weeks</span>
          </>
        )}
      </div>
      <div className="trend-chart__scroll">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${title}: ${points.map((p, i) => `${points[i]?.week_start}: ${describe(p)}`).join("; ")}`}
          className="trend-chart__svg"
        >
          {points.map((p, i) =>
            p.before_real_payments ? (
              <rect
                key={`band-${p.week_start}`}
                x={x(i) - (points.length > 1 ? (width - pad.left - pad.right) / (points.length - 1) / 2 : 8)}
                y={pad.top}
                width={points.length > 1 ? (width - pad.left - pad.right) / (points.length - 1) : 16}
                height={height - pad.top - pad.bottom}
                className="trend-chart__band"
              >
                <title>Week ended before real payments</title>
              </rect>
            ) : null,
          )}
          {ticks.map((t, i) => (
            <g key={i}>
              <line
                x1={pad.left}
                x2={width - pad.right}
                y1={y(t)}
                y2={y(t)}
                className="trend-chart__grid"
              />
              <text x={pad.left - 8} y={y(t) + 4} textAnchor="end" className="trend-chart__tick">
                <tspan>{unit === "share" ? `${Math.round(t * 100)}%` : formatValue(t)}</tspan>
              </text>
            </g>
          ))}
          {points.map((p, i) =>
            i % Math.max(1, Math.ceil(points.length / 6)) === 0 || i === points.length - 1 ? (
              <text key={`x-${p.week_start}`} x={x(i)} y={height - 10} textAnchor="middle" className="trend-chart__tick">
                <tspan>{p.week_start.slice(5)}</tspan>
              </text>
            ) : null,
          )}
          {runs.map((run, index) => (
            <polyline
              key={`run-${index}`}
              points={run.map((p) => `${x(p.i)},${y(p.value)}`).join(" ")}
              fill="none"
              className="trend-chart__line"
            />
          ))}
          {points.map((p, i) => {
            const missing = p.value === null || p.suppressed || p.pending;
            return (
              <g
                key={p.week_start}
                className={`trend-chart__point${active === i ? " is-active" : ""}`}
                tabIndex={0}
                role="button"
                aria-label={`${p.week_start}: ${describe(p)}`}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
                onMouseEnter={() => setActive(i)}
                onMouseLeave={() => setActive(null)}
                onClick={() => setActive((cur) => (cur === i ? null : i))}
                onKeyDown={(e) => {
                  if (e.key === "ArrowRight") setActive(Math.min(points.length - 1, i + 1));
                  if (e.key === "ArrowLeft") setActive(Math.max(0, i - 1));
                  if (e.key === "Escape") setActive(null);
                }}
              >
                <circle cx={x(i)} cy={missing ? height - pad.bottom : y(p.value as number)} r={12} className="trend-chart__hit" />
                <circle
                  cx={x(i)}
                  cy={missing ? height - pad.bottom : y(p.value as number)}
                  r={missing ? 3 : active === i ? 5.5 : 4}
                  className={`trend-chart__dot${missing ? " is-missing" : ""}${p.before_real_payments ? " is-before" : ""}`}
                />
              </g>
            );
          })}
        </svg>
      </div>
      <div className="trend-chart__legend" aria-hidden="true">
        <span><i className="legend-swatch legend-swatch--line" /> Plotted value</span>
        <span><i className="legend-swatch legend-swatch--missing" /> Suppressed / pending / not computed (not zero)</span>
        <span><i className="legend-swatch legend-swatch--band" /> Before real payments</span>
      </div>
      <details className="chart-table">
        <summary><Icon name="caret-down" className="disclosure__caret" />View as table</summary>
        <div className="tablewrap">
          <table className="table">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr>
                <th scope="col">Week</th>
                <th scope="col">Value</th>
              </tr>
            </thead>
            <tbody>
              {points.map((p) => (
                <tr key={p.week_start}>
                  <td>{p.week_start}</td>
                  <td className="ui-num">{describe(p)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
