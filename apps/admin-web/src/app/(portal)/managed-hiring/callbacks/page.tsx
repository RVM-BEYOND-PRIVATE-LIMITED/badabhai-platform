import Link from "next/link";
import { requireCapability } from "../../../../lib/auth";
import { isAdminRequestError } from "../../../../lib/admin-http";
import {
  listAdminCallbackRequests,
  type AdminCallbackRequestsPage,
} from "../../../../lib/managed-hiring";
import { PageHeader } from "../../../../components/page-header";
import { DataGrid, type GridColumn } from "../../../../components/data-grid";
import { DateCell } from "../../../../components/date-cell";
import { Pager } from "../../../../components/pager";
import { shortId } from "../../../../lib/format";
import { customerHref } from "../../../../lib/customer";

type CallbackRequest = AdminCallbackRequestsPage["requests"][number];

/**
 * UI revamp P2c: the requests are the console's data grid — the company and the job keep their
 * links (a request has no page of its own, so the row is not one link), the date sits at its
 * column's end, and the keyset pager is in the footer bar.
 */
const COLUMNS: readonly GridColumn<CallbackRequest>[] = [
  {
    id: "company",
    header: "Company",
    width: "id",
    rowHeader: true,
    cell: (r) => (
      <Link className="mono" href={customerHref(r.payer_id)} title={r.payer_id}>
        {shortId(r.payer_id)}
      </Link>
    ),
  },
  {
    id: "job",
    header: "Job",
    width: "id",
    cell: (r) => (
      <Link className="mono" href={`/jobs/${r.job_posting_id}`} title={r.job_posting_id}>
        {shortId(r.job_posting_id)}
      </Link>
    ),
  },
  { id: "vacancies", header: "Vacancies", width: "tag", cell: (r) => r.vacancy_band },
  { id: "reason", header: "Reason", cell: (r) => r.reason, title: (r) => r.reason ?? undefined },
  { id: "created", header: "Created", width: "date", cell: (r) => <DateCell value={r.created_at} /> },
];

export const dynamic = "force-dynamic";
export const metadata = { title: "Managed Hiring callbacks" };

/** #2751 — jobs above the largest tier that asked for a call. */
export default async function ManagedCallbacksPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("work_managed_hiring");
  const sp = await searchParams;
  const cursor = Array.isArray(sp.cursor) ? sp.cursor[0] : sp.cursor;
  let page;
  try {
    page = await listAdminCallbackRequests(cursor);
  } catch (err) {
    if (isAdminRequestError(err) && err.status === 404) {
      return (
        <div className="page page--reading">
          <PageHeader
            back={{ href: "/managed-hiring", label: "Managed Hiring" }}
            title="Callback requests"
            description="Jobs above the largest tier that asked for a call."
          />
          <section className="panel">
            <div className="state">
              <h2 className="state__title">Managed Hiring is not switched on</h2>
            </div>
          </section>
        </div>
      );
    }
    throw err;
  }

  return (
    <div className="page page--list">
      <PageHeader
        back={{ href: "/managed-hiring", label: "Managed Hiring" }}
        title="Callback requests"
        description="Jobs above the largest tier that asked for a call."
      />
      {page.requests.length === 0 ? (
        <section className="panel">
          <div className="state">
            <h2 className="state__title">No callback requests</h2>
          </div>
        </section>
      ) : (
        <section className="panel">
          <DataGrid
            id="managed-callbacks"
            caption="Callback requests"
            columns={COLUMNS}
            rows={page.requests}
            rowKey={(r) => r.request_id}
            pager={
              <Pager
                basePath="/managed-hiring/callbacks"
                params={{}}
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
