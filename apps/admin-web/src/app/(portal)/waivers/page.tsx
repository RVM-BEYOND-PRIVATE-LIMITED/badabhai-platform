import Link from "next/link";
import { requireCapability } from "../../../lib/auth";
import { isAdminRequestError } from "../../../lib/admin-http";
import { getWaivers, type Waiver } from "../../../lib/waivers";
import { PageHeader } from "../../../components/page-header";
import { StatusPill } from "../../../components/status-pill";
import { DataGrid, type GridColumn } from "../../../components/data-grid";
import { Pager } from "../../../components/pager";
import { formatCount, formatRelative, shortId } from "../../../lib/format";
import { customerHref } from "../../../lib/customer";
import { ACTION_ICON, Icon } from "@badabhai/icons";

export const dynamic = "force-dynamic";
export const metadata = { title: "Waivers" };

/**
 * #2750 part C — RVM placement-team waivers of the contact cost.
 *
 * The list is read server-side. A 404 means the credit-rules switch is off (no waiver can
 * exist yet); a 503 means its tables are missing. Neither is a broken screen.
 */
export default async function WaiversPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("manage_waivers");
  const sp = await searchParams;
  const one = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
  const companyId = one(sp.company_id);
  const includeCleared = one(sp.include_cleared) === "true";
  const cursor = one(sp.cursor);

  let page: Awaited<ReturnType<typeof getWaivers>>;
  try {
    page = await getWaivers({
      ...(companyId ? { companyId } : {}),
      includeCleared,
      ...(cursor ? { cursor } : {}),
      limit: 50,
    });
  } catch (err) {
    if (isAdminRequestError(err) && err.status === 404) {
      return (
        <div className="page page--reading">
          <PageHeader title="Waivers" description="RVM applicants the placement team has made free to open." />
          <section className="panel">
            <div className="state">
              <h2 className="state__title">Waivers are not switched on yet</h2>
              <p className="state__body">
                They arrive with the credit rules. Until that switch is on, no waiver can be set.
              </p>
            </div>
          </section>
        </div>
      );
    }
    if (isAdminRequestError(err) && err.status === 503) {
      return (
        <div className="page page--reading">
          <PageHeader title="Waivers" description="RVM applicants the placement team has made free to open." />
          <section className="panel">
            <div className="state state--error">
              <h2 className="state__title">Waivers are not available yet</h2>
              <p className="state__body">Their tables are not ready. Retry after the migration lands.</p>
              <div className="state__actions">
                <Link className="btn btn--ghost" href="/waivers">
                  <Icon name={ACTION_ICON.retry} /> Retry
                </Link>
              </div>
            </div>
          </section>
        </div>
      );
    }
    throw err;
  }

  const href = (next: { cleared?: boolean; cursor?: string | null }) => {
    const qs = new URLSearchParams();
    if (companyId) qs.set("company_id", companyId);
    if (next.cleared ?? includeCleared) qs.set("include_cleared", "true");
    if (next.cursor) qs.set("cursor", next.cursor);
    const query = qs.toString();
    return `/waivers${query ? `?${query}` : ""}`;
  };

  return (
    <div className="page page--list">
      <PageHeader
        title="Waivers"
        description="RVM applicants the placement team has made free to open, for one company or one job."
        filters={
          <form className="filters--inline" action="/waivers" method="get">
            <label className="field">
              <span className="field__label">Company id</span>
              <input className="field__input" name="company_id" defaultValue={companyId ?? ""} placeholder="uuid" />
            </label>
            {includeCleared ? <input type="hidden" name="include_cleared" value="true" /> : null}
            <button className="btn btn--ghost" type="submit">Filter</button>
          </form>
        }
        secondaryActions={
          <Link className="btn btn--ghost" href={href({ cleared: !includeCleared })}>
            {includeCleared ? "Hide cleared" : "Show cleared"}
          </Link>
        }
      />

      {page.waivers.length === 0 ? (
        <section className="panel">
          <div className="state">
            <h2 className="state__title">No waivers {includeCleared ? "on record" : "in force"}</h2>
            <p className="state__body">
              Set one from a company or a posting: “RVM applicants free for this company/job”.
            </p>
          </div>
        </section>
      ) : (
        <section className="panel">
          <DataGrid
            id="waivers"
            caption="RVM contact-cost waivers"
            columns={WAIVER_COLUMNS}
            rows={page.waivers}
            rowKey={(waiver) => waiver.waiver_id}
            pager={
              <Pager
                basePath="/waivers"
                params={{
                  company_id: companyId,
                  include_cleared: includeCleared ? "true" : undefined,
                }}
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

/**
 * UI revamp P2c: the waivers are the console's data grid. A waiver has no page of its own, so the
 * row is not one link; the company and the job keep theirs. The count of waived opens sits at its
 * column's end in tabular figures, and a cleared waiver's reason wraps under its state.
 */
const WAIVER_COLUMNS: readonly GridColumn<Waiver>[] = [
  {
    id: "scope",
    header: "Scope",
    width: "tag",
    cell: (waiver) => (waiver.scope === "company" ? "Company" : "Job"),
  },
  {
    id: "target",
    header: "Company / job",
    rowHeader: true,
    cell: (waiver) => (
      <>
        <Link className="table__link mono" href={customerHref(waiver.company_id)} title={waiver.company_id}>
          {shortId(waiver.company_id)}
        </Link>
        {waiver.posting_id ? (
          <>
            {" · "}
            <Link className="table__link mono" href={`/jobs/${waiver.posting_id}`} title={waiver.posting_id}>
              {shortId(waiver.posting_id)}
            </Link>
          </>
        ) : null}
      </>
    ),
  },
  {
    id: "set-by",
    header: "Set by",
    cell: (waiver) => waiver.set_by_label ?? waiver.set_by_ref ?? "—",
    title: (waiver) => waiver.set_by_label ?? waiver.set_by_ref ?? undefined,
    trail: (waiver) => <span className="table__meta"> {formatRelative(waiver.set_at)}</span>,
  },
  { id: "reason", header: "Reason", cell: (waiver) => waiver.reason, title: (waiver) => waiver.reason },
  {
    id: "ends",
    header: "Ends",
    width: "short",
    cell: (waiver) => waiver.ends_on ?? "Runs until cleared",
    title: (waiver) => waiver.ends_on ?? "Runs until cleared",
  },
  {
    id: "source",
    header: "Source",
    width: "tag",
    cell: (waiver) => (waiver.source === "campus" ? "Campus" : "Admin"),
  },
  { id: "opens", header: "Opens", width: "number", cell: (waiver) => formatCount(waiver.waived_opens) },
  {
    id: "state",
    header: "State",
    width: "short",
    text: "wrap",
    cell: (waiver) => (
      <>
        {/* `ended` comes from the date alone; a waiver cleared first stays "cleared". */}
        {waiver.active && waiver.ended ? (
          <StatusPill value="ended" />
        ) : (
          <StatusPill
            value={waiver.active ? "in force" : "cleared"}
            tone={waiver.active ? "ok" : "muted"}
          />
        )}
        {!waiver.active && waiver.clear_reason ? (
          <span className="table__meta"> {waiver.clear_reason}</span>
        ) : null}
      </>
    ),
  },
];
