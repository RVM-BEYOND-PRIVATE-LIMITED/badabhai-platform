import { formatDate, timestampTitle } from "../lib/format";

/**
 * A data grid's date cell (UI revamp P2c): the IST calendar day, with the exact IST and UTC time
 * in its `title`, as a `<time>` — the shape the Hire records grid draws. A missing value is a
 * muted dash, never "Invalid date". Its column is a `date` one, so it sits at the column's end in
 * tabular figures (P2a).
 */
export function DateCell({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="table__meta">—</span>;
  return (
    <time dateTime={value} title={timestampTitle(value)}>
      {formatDate(value)}
    </time>
  );
}
