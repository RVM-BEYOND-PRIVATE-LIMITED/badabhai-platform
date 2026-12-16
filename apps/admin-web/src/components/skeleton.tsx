/**
 * SKELETON (UI revamp P1b) — the console's loading placeholders, drawn by `.skeleton` (one bar
 * swept by a sheen, globals.css) and `.skeleton-rows` (a list's worth of them). The candidate
 * drawer and the candidate bank already compose `.skeleton` by hand; these write it once for the
 * next screen. The sheen is a progress indicator: under reduced motion it holds still.
 */

/** One placeholder bar: a heading, a label or a value (each its own width), or a full bar. */
export function Skeleton({ variant }: { variant?: "title" | "label" | "value" }) {
  return <span className={variant ? `skeleton skeleton--${variant}` : "skeleton"} aria-hidden />;
}

/**
 * A list that is loading: `rows` rows at the grid's row height, `columns` bars each (a name, then
 * shorter facts; the widths are the stylesheet's). It is ONE status region that says what is
 * loading; the bars themselves are hidden from assistive tech.
 */
export function SkeletonRows({
  rows = 5,
  columns = 3,
  label = "Loading",
}: {
  rows?: number;
  columns?: number;
  /** What a screen reader hears while the list loads, e.g. "Loading companies". */
  label?: string;
}) {
  return (
    <div className="skeleton-rows" role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, row) => (
        <div className="skeleton-rows__row" key={row} aria-hidden="true">
          {Array.from({ length: columns }, (_, col) => (
            <span className="skeleton-rows__cell" key={col}>
              <Skeleton />
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}
