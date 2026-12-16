import Link from "next/link";
import { requireCapability } from "../../../../lib/auth";
import { isAdminRequestError } from "../../../../lib/admin-http";
import {
  listReachCases,
  reachCaseLabel,
  timeLeft,
  type ReachCase,
  type ReachCaseStatus,
} from "../../../../lib/reach-desk";
import { PageHeader } from "../../../../components/page-header";
import { StatusPill } from "../../../../components/status-pill";
import { DataGrid, type GridColumn } from "../../../../components/data-grid";
import { DateCell } from "../../../../components/date-cell";
import { Pager } from "../../../../components/pager";
import { formatCount, shortId, timestampTitle } from "../../../../lib/format";
import { customerHref } from "../../../../lib/customer";

export const dynamic = "force-dynamic";
export const metadata = { title: "Worker desk" };

const TABS: readonly { value: ReachCaseStatus; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All" },
];

function parseStatus(value: string | undefined): ReachCaseStatus {
  return value === "resolved" || value === "all" ? value : "open";
}

/**
 * #2750 items 7 and 8 — the worker desk queue.
 *
 * Open cases come nearest deadline first. The case page holds the reveal, the attempt log and the
 * close. Everything is gated on `work_reach_desk`; the API answers 404 while the credit rules are
 * off, which this page states rather than treating as a failure.
 */
export default async function WorkerDeskPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("work_reach_desk");
  const sp = await searchParams;
  const one = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
  const status = parseStatus(one(sp.status));
  const cursor = one(sp.cursor);

  let page: Awaited<ReturnType<typeof listReachCases>>;
  try {
    page = await listReachCases({ status, ...(cursor ? { cursor } : {}), limit: 50 });
  } catch (err) {
    if (isAdminRequestError(err) && err.status === 404) {
      return (
        <div className="page page--reading">
          <PageHeader
            title="Worker desk"
            description="Cases where a company could not reach a worker it opened."
          />
          <section className="panel">
            <div className="state">
              <h2 className="state__title">The desk is not switched on yet</h2>
              <p className="state__body">
                It arrives with the credit rules. Until that switch is on, no company can report a
                case.
              </p>
            </div>
          </section>
        </div>
      );
    }
    throw err;
  }

  const now = Date.now();
  const href = (next: ReachCaseStatus, nextCursor?: string | null) => {
    const q = new URLSearchParams();
    if (next !== "open") q.set("status", next);
    if (nextCursor) q.set("cursor", nextCursor);
    const qs = q.toString();
    return `/desk/reach-cases${qs ? `?${qs}` : ""}`;
  };

  // UI revamp P2c: the queue is the console's data grid — the case is the row's link to its page,
  // figures and dates at their column's end, the keyset pager in the footer bar.
  const columns: GridColumn<ReachCase>[] = [
    {
      id: "case",
      header: "Case",
      width: "id",
      rowHeader: true,
      cell: (c) => <span className="mono">{shortId(c.case_id)}</span>,
      title: (c) => c.case_id,
    },
    {
      id: "company",
      header: "Company",
      width: "id",
      cell: (c) => (
        <Link className="mono" href={customerHref(c.payer_id)} title={c.payer_id}>
          {shortId(c.payer_id)}
        </Link>
      ),
    },
    {
      // A text-width column: an outcome reads "Reached — interested", past a status pill's 10ch.
      id: "status",
      header: "Status",
      cell: (c) => <StatusPill value={c.status} label={reachCaseLabel(c.status)} />,
    },
    {
      id: "reported",
      header: "Reported",
      width: "date",
      cell: (c) => <DateCell value={c.reported_at} />,
    },
    {
      // An open case shows the time left, the exact deadline on hover; a closed one, its day.
      id: "deadline",
      header: "Deadline",
      cell: (c) =>
        c.status === "open" ? timeLeft(c.deadline_at, now) : <DateCell value={c.deadline_at} />,
      title: (c) => timestampTitle(c.deadline_at),
    },
    { id: "attempts", header: "Attempts", width: "number", cell: (c) => formatCount(c.attempts) },
    {
      id: "returned",
      header: "Credits returned",
      width: "number",
      cell: (c) => formatCount(c.credits_returned),
    },
  ];

  return (
    <div className="page page--list">
      <PageHeader
        title="Worker desk"
        description="Cases where a company could not reach a worker it opened."
      />

      <nav className="filter-chips" aria-label="Case status">
        {TABS.map((tab) => (
          <Link
            key={tab.value}
            className={`btn btn--sm${tab.value === status ? " btn--selected" : ""}`}
            href={href(tab.value)}
            aria-current={tab.value === status ? "true" : undefined}
          >
            {tab.label}
          </Link>
        ))}
      </nav>

      {page.cases.length === 0 ? (
        <section className="panel">
          <div className="state">
            <h2 className="state__title">No cases here</h2>
            <p className="state__body">
              {status === "open"
                ? "No open case needs a call. A case is opened when a company reports it could not reach a worker."
                : "No case matches this filter."}
            </p>
          </div>
        </section>
      ) : (
        <section className="panel">
          <DataGrid
            id="reach-cases"
            caption="Couldn't-reach cases"
            columns={columns}
            rows={page.cases}
            rowKey={(c) => c.case_id}
            rowLink={{
              column: "case",
              href: (c) => `/desk/reach-cases/${c.case_id}`,
              name: (c) => `case ${shortId(c.case_id)}`,
              label: (c) => `Case ${shortId(c.case_id)}`,
            }}
            pager={
              <Pager
                basePath="/desk/reach-cases"
                params={{ status: status === "open" ? undefined : status }}
                cursor={cursor}
                nextCursor={page.next_cursor}
              />
            }
          />
        </section>
      )}
    </div>
  );
}
