"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { CountUp } from "./count-up";

/**
 * Reusable summary cards for Directory pages and the Dashboard.
 * Cards may be links (a filter shortcut), buttons or static tiles.
 * Values are pre-formatted strings so money keeps its exact representation.
 */

export interface SummarySegment {
  label: string;
  count: number;
  tone?: "ok" | "warn" | "bad" | "neutral" | "brand";
}

export interface SummaryCardProps {
  label: string;
  value: string;
  /** Numeric form for count-up; omit for values that are sentences or exact money strings. */
  countUpTo?: number;
  hint?: ReactNode;
  href?: string;
  onClick?: () => void;
  active?: boolean;
  tone?: "warn" | "bad" | "ok";
  segments?: readonly SummarySegment[];
  footer?: ReactNode;
  info?: string;
  className?: string;
}

export function SummaryCard({
  label,
  value,
  countUpTo,
  hint,
  href,
  onClick,
  active,
  tone,
  segments,
  footer,
  info,
  className,
}: SummaryCardProps) {
  const body = (
    <>
      <span className="summary-card__top">
        <span className="summary-card__label">{label}</span>
        {info ? (
          <span className="summary-card__info" title={info} aria-label={info}>
            i
          </span>
        ) : null}
      </span>
      <span className="summary-card__value">
        {countUpTo !== undefined ? <CountUp to={countUpTo} text={value} kind="count" /> : value}
      </span>
      {hint ? <span className="summary-card__hint">{hint}</span> : null}
      {segments && segments.length > 0 ? <SummaryBar segments={segments} /> : null}
      {footer ? <span className="summary-card__footer">{footer}</span> : null}
    </>
  );
  const classes = [
    "summary-card",
    tone ? `summary-card--${tone}` : "",
    href || onClick ? "summary-card--link" : "",
    active ? "is-active" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
  if (href) {
    return (
      <Link className={classes} href={href} aria-current={active ? "true" : undefined}>
        {body}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button type="button" className={classes} onClick={onClick} aria-pressed={active || undefined}>
        {body}
      </button>
    );
  }
  return <div className={classes}>{body}</div>;
}

export function SummaryBar({ segments }: { segments: readonly SummarySegment[] }) {
  const total = segments.reduce((n, s) => n + s.count, 0);
  if (total <= 0) return null;
  return (
    <span className="summary-bar" aria-hidden="true">
      {segments
        .filter((s) => s.count > 0)
        .map((s) => (
          <span
            key={s.label}
            className={`summary-bar__seg summary-bar__seg--${s.tone ?? "neutral"}`}
            style={{ flexGrow: s.count }}
            title={`${s.label}: ${s.count}`}
          />
        ))}
    </span>
  );
}

/** A horizontal row of summary cards. Scrolls sideways on narrow screens. */
export function SummaryStrip({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="summary-strip" role="group" aria-label={label}>
      {children}
    </div>
  );
}
