import Link from "next/link";
import { requireCapability } from "../../../../lib/auth";
import { can } from "../../../../lib/auth/capabilities";
import { isAdminRequestError } from "../../../../lib/admin-http";
import {
  isMalformedUuid,
  isUnknownValue,
  readRefusal,
  type ReadRefusal,
} from "../../../../lib/read-refusal";
import {
  OUTBOUND_SIGNAL_FAILURES,
  OUTBOUND_SIGNAL_KINDS,
  OUTBOUND_SIGNAL_STATES,
  outboundSignalFailureLabel,
  outboundSignalKindLabel,
  listOutboundSignals,
  type OutboundSignalItem,
  type OutboundSignalsPage,
} from "../../../../lib/outbound-signals";
import { formatRelative, shortId, timestampTitle } from "../../../../lib/format";
import { agencyPostingHref } from "../../../../lib/agency-posting-href";
import { PageHeader } from "../../../../components/page-header";
import { FilterPanel } from "../../../../components/filter-panel";
import { DataGrid, type GridColumn } from "../../../../components/data-grid";
import { Pager } from "../../../../components/pager";
import { StatusPill } from "../../../../components/status-pill";
import { NavPendingCue } from "../../../../components/nav-pending";
import { FirstPageAction, RetryActions } from "../../../../components/retry-actions";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import { FailedSignalsFilterBar } from "./filter-bar";
import { ReplaySignalButton } from "./replay-signal-button";

export const dynamic = "force-dynamic";
export const metadata = { title: "Failed RVM signals" };

const PAGE_SIZE = 50;
const DESCRIPTION =
  "Marks BadaBhai owes RVM that the sender gave up on, newest first.";

/**
 * #3155 — the failed outbound signals' dead-letter view and replay.
 *
 * The list is FACELESS: ids, closed codes, counts and times. There is no student name, company
 * name or job title here, and no amount of scrolling reveals one — the API does not send them.
 * The worker and posting links are the way to see who and what they are, on screens that
 * already enforce their own name rules.
 *
 * The page mirrors the route's capabilities: the list is `read_entities` (all four roles), the
 * replay button is shown only when the session holds `replay_outbound_signals` AND the row says
 * `replayable`. The server re-checks both on the write; this is a UX gate, never the boundary.
 *
 * A 404 is the feature switch (`ADMIN_OUTBOUND_SIGNALS_ENABLED`, default off) answering before
 * any role check, so it renders an honest "not switched on" state rather than an outage.
 */
export default async function FailedSignalsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireCapability("read_entities");
  const mayReplay = can(session.capabilities, "replay_outbound_signals");

  const sp = await searchParams;
  const one = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value[0] : value)?.trim() || undefined;

  const state = one(sp.state);
  const kind = one(sp.kind);
  const failure = one(sp.failure);
  const workerId = one(sp.worker_id);
  const cursor = one(sp.cursor);

  const filtered = Boolean((state && state !== "dead") || kind || failure || workerId);
  const refusable =
    isUnknownValue(state, OUTBOUND_SIGNAL_STATES) ||
    isUnknownValue(kind, OUTBOUND_SIGNAL_KINDS) ||
    isUnknownValue(failure, OUTBOUND_SIGNAL_FAILURES) ||
    isMalformedUuid(workerId);

  let page: OutboundSignalsPage | null = null;
  let refusal: ReadRefusal = null;
  let switchedOff = false;
  try {
    page = await listOutboundSignals({
      state: state ?? "dead",
      kind,
      failure,
      workerId,
      cursor,
      limit: PAGE_SIZE,
    });
  } catch (err) {
    if (isAdminRequestError(err) && err.status === 404) switchedOff = true;
    else refusal = readRefusal(err, { filtered: refusable, cursor });
  }

  if (switchedOff) {
    return (
      <div className="page page--reading">
        <PageHeader
          back={{ href: "/jobs", label: "Postings" }}
          title="Failed RVM signals"
          description={DESCRIPTION}
        />
        <section className="panel">
          <div className="state">
            <h2 className="state__title">Failed RVM signals are not switched on yet</h2>
            <p className="state__body">
              The dead-letter list is behind a switch that is off in this environment, so both
              this screen and its replay are unavailable for every admin role. Nothing is wrong
              with the sender: RVM marks are still retried and delivered as usual.
            </p>
          </div>
        </section>
      </div>
    );
  }

  const rejected = refusal !== null;
  const filtersRefused = refusal === "filters";
  const failed = page === null;

  /** One builder for every link back into this list, so a filter cannot be dropped. */
  const listHref = (over: { cursor?: string } = {}) => {
    const q = new URLSearchParams();
    if (state && state !== "dead") q.set("state", state);
    if (kind) q.set("kind", kind);
    if (failure) q.set("failure", failure);
    if (workerId) q.set("worker_id", workerId);
    if (over.cursor) q.set("cursor", over.cursor);
    const s = q.toString();
    return s ? `/operations/failed-signals?${s}` : "/operations/failed-signals";
  };

  const clearFilters = filtered ? (
    <Link className="btn btn--ghost" href="/operations/failed-signals">
      <Icon name={ACTION_ICON.clearFilters} />
      Clear filters
      <NavPendingCue message="Clearing the filters…" />
    </Link>
  ) : null;

  const columns: readonly GridColumn<OutboundSignalItem>[] = mayReplay
    ? [...BASE_COLUMNS, replayColumn()]
    : BASE_COLUMNS;

  return (
    <div className="page page--list">
      <PageHeader
        back={{ href: "/jobs", label: "Postings" }}
        title="Failed RVM signals"
        description={DESCRIPTION}
        info={
          <>
            <p>
              A signal is a mark BadaBhai owes RVM: a selection, a hire, or a withdrawal. The
              sender retries for about 32 hours and then gives the signal up as dead.
            </p>
            <p>
              Sending one again puts it back on the sender&apos;s work list with a fresh attempt
              budget. Only the newest signal for a mark can be sent again.
            </p>
          </>
        }
        secondaryActions={clearFilters}
        filters={
          <FilterPanel
            headingId="fs-filters"
            heading="Filter failed signals"
            filters={{ state: state && state !== "dead" ? state : undefined, kind, failure, worker_id: workerId }}
          >
            <FailedSignalsFilterBar
              state={state ?? "dead"}
              kind={kind ?? ""}
              failure={failure ?? ""}
              workerId={workerId ?? ""}
            />
          </FilterPanel>
        }
      />

      <section className="panel" aria-labelledby="fs-heading" aria-live="polite">
        <div className="panel__head panel__head--row">
          <div>
            <h2 className="panel__title" id="fs-heading">
              {state === "retrying" ? "Retrying signals" : "Dead signals"}
            </h2>
            <p className="panel__sub">
              {failed
                ? "Nothing was fetched."
                : `${page?.items.length ?? 0} signal${page?.items.length === 1 ? "" : "s"} on this page.`}
            </p>
          </div>
        </div>

        {rejected ? (
          <div className="state state--error">
            <h3 className="state__title">The server rejected this request</h3>
            <p className="state__body">
              Nothing was fetched. A state, kind, failure or worker id in the address is not one
              this list accepts, or the page cursor is one it did not issue.
            </p>
            <div className="state__actions">
              {filtersRefused ? (
                clearFilters
              ) : (
                <FirstPageAction href={listHref()} cursor={cursor} />
              )}
            </div>
          </div>
        ) : failed ? (
          <div className="state state--error state--row" role="status">
            <span className="state__icon">
              <Icon name="warning-circle" />
            </span>
            <p className="state__body">
              <strong>Failed RVM signals are unavailable</strong> — a fault on our side, not the
              filters.
            </p>
            <RetryActions href={listHref()} cursor={cursor} />
          </div>
        ) : page && page.items.length > 0 ? (
          <DataGrid
            id="failed-signals"
            caption="Failed RVM signals, newest first"
            columns={columns}
            rows={page.items}
            rowKey={(s) => s.id}
            pager={
              <Pager
                basePath="/operations/failed-signals"
                params={{
                  state: state && state !== "dead" ? state : undefined,
                  kind,
                  failure,
                  worker_id: workerId,
                }}
                cursor={cursor}
                nextCursor={page.nextCursor}
              />
            }
          />
        ) : cursor ? (
          <div className="state">
            <h3 className="state__title">Nothing further on this page</h3>
            <p className="state__body">
              This page of the list came back empty. The list itself is unaffected; start again
              from the first page, newest signal first.
            </p>
            <FirstPageAction href={listHref()} cursor={cursor} />
          </div>
        ) : filtered ? (
          <div className="state">
            <h3 className="state__title">No signals match these filters</h3>
            <p className="state__body">
              Nothing on this page of the table satisfies every narrowing at once.
            </p>
          </div>
        ) : (
          <div className="state">
            <h3 className="state__title">No failed signals</h3>
            <p className="state__body">
              The sender has not given up on any mark. A signal that is delivered or still being
              retried does not appear here.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

/** The columns every session sees — ids, closed codes, counts and times, never PII. */
const BASE_COLUMNS: readonly GridColumn<OutboundSignalItem>[] = [
  {
    id: "kind",
    header: "Kind",
    width: "status",
    cell: (s) => (
      <>
        {outboundSignalKindLabel(s.kind)}
        {s.stage ? (
          <>
            <br />
            <span className="table__meta">{s.stage}</span>
          </>
        ) : null}
      </>
    ),
    title: (s) => (s.stage ? `${outboundSignalKindLabel(s.kind)} · ${s.stage}` : outboundSignalKindLabel(s.kind)),
  },
  {
    id: "worker",
    header: "Worker",
    width: "id",
    cell: (s) => (
      <Link className="link mono" href={`/candidates/${encodeURIComponent(s.worker_id)}`} title={s.worker_id}>
        {shortId(s.worker_id)}
      </Link>
    ),
  },
  {
    id: "posting",
    header: "Posting",
    width: "id",
    cell: (s) => <PostingCell item={s} />,
  },
  {
    id: "failure",
    header: "Last failure",
    text: "wrap",
    cell: (s) => (
      <>
        <StatusPill
          value={s.status === "dead" ? "Dead" : "Retrying"}
          tone={s.status === "dead" ? "bad" : "warn"}
        />
        <br />
        <span className="table__meta" title={s.last_failure ?? "no failure recorded"}>
          {outboundSignalFailureLabel(s.last_failure)}
        </span>
      </>
    ),
  },
  {
    id: "attempts",
    header: "Attempts",
    width: "number",
    cell: (s) => <span className="ui-num">{s.attempts}</span>,
  },
  {
    id: "given-up",
    header: "Given up at",
    width: "date",
    cell: (s) =>
      s.status === "dead" ? (
        <time dateTime={s.updated_at} title={timestampTitle(s.updated_at)}>
          {formatRelative(s.updated_at)}
        </time>
      ) : (
        <span title="Still retrying; not given up.">—</span>
      ),
  },
  {
    id: "created",
    header: "Created",
    width: "date",
    cell: (s) => (
      <time dateTime={s.created_at} title={timestampTitle(s.created_at)}>
        {formatRelative(s.created_at)}
      </time>
    ),
  },
];

/** The replay action, offered only to a session that holds the capability. */
function replayColumn(): GridColumn<OutboundSignalItem> {
  return {
    id: "replay",
    header: "Replay",
    width: "status",
    cell: (s) =>
      s.replayable ? (
        <ReplaySignalButton signalId={s.id} />
      ) : (
        <span
          className="table__meta"
          title={
            s.status === "dead"
              ? "A newer signal for this mark exists, so this one cannot be sent again."
              : "Only a dead signal can be sent again."
          }
        >
          —
        </span>
      ),
  };
}

/** The posting the mark is on, by its kind: a company posting, an agency job, or nothing. */
function PostingCell({ item }: { item: OutboundSignalItem }) {
  if (!item.posting_id || !item.posting_kind) {
    return <span title="No posting was recorded for this signal.">—</span>;
  }
  const href =
    item.posting_kind === "agency_job"
      ? agencyPostingHref(item.posting_id)
      : `/jobs/${encodeURIComponent(item.posting_id)}`;
  return (
    <Link className="link mono" href={href} title={item.posting_id}>
      {shortId(item.posting_id)}
    </Link>
  );
}
