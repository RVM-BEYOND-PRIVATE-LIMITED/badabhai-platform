import Link from "next/link";

/**
 * Ranked horizontal bars with direct labels and counts. Server-safe; links are real anchors.
 * Lengths compare against the largest value, so every bar starts at zero.
 */

export interface BarItem {
  key: string;
  label: string;
  value: number;
  display?: string;
  href?: string;
  tone?: "brand" | "ok" | "warn" | "bad" | "muted";
}

export function HorizontalBars({
  items,
  emptyMessage = "Nothing recorded in this window.",
  label,
}: {
  items: readonly BarItem[];
  emptyMessage?: string;
  label: string;
}) {
  if (items.length === 0) return <p className="empty">{emptyMessage}</p>;
  const max = Math.max(...items.map((item) => item.value), 1);
  return (
    <ul className="hbars" aria-label={label}>
      {items.map((item) => {
        const width = Math.max(item.value > 0 ? 2 : 0, (item.value / max) * 100);
        const inner = (
          <>
            <span className="hbars__label">{item.label}</span>
            <span className="hbars__track" aria-hidden="true">
              <span
                className={`hbars__fill hbars__fill--${item.tone ?? "brand"}`}
                style={{ width: `${width}%` }}
              />
            </span>
            <span className="hbars__value ui-num">{item.display ?? item.value.toLocaleString("en-IN")}</span>
          </>
        );
        return (
          <li key={item.key} className="hbars__row">
            {item.href ? (
              <Link className="hbars__link" href={item.href}>
                {inner}
              </Link>
            ) : (
              <span className="hbars__static">{inner}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Stacked single bar with a labelled legend. Every segment is readable without colour. */
export function CompositionBar({
  segments,
  label,
}: {
  label: string;
  segments: readonly { key: string; label: string; count: number; tone?: BarItem["tone"]; href?: string }[];
}) {
  const total = segments.reduce((n, s) => n + s.count, 0);
  return (
    <div className="composition" role="group" aria-label={label}>
      <div className="composition__bar" aria-hidden="true">
        {total > 0 ? (
          segments
            .filter((s) => s.count > 0)
            .map((s) => (
              <span
                key={s.key}
                className={`composition__seg composition__seg--${s.tone ?? "brand"}`}
                style={{ flexGrow: s.count }}
                title={`${s.label}: ${s.count.toLocaleString("en-IN")}`}
              />
            ))
        ) : (
          <span className="composition__seg composition__seg--muted" style={{ flexGrow: 1 }} />
        )}
      </div>
      <ul className="composition__legend">
        {segments.map((s) => (
          <li key={s.key}>
            <span className={`composition__dot composition__dot--${s.tone ?? "brand"}`} aria-hidden="true" />
            {s.href ? (
              <Link href={s.href}>{s.label}</Link>
            ) : (
              <span>{s.label}</span>
            )}
            <strong className="ui-num">{s.count.toLocaleString("en-IN")}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}
