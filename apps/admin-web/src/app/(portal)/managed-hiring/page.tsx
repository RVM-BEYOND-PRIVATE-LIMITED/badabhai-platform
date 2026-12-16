import Link from "next/link";
import { requireCapability } from "../../../lib/auth";
import { isAdminRequestError } from "../../../lib/admin-http";
import {
  ADMIN_ORDER_STATUSES,
  listAdminManagedOrders,
  managedOrderStatusLabel,
  type AdminManagedOrder,
  type AdminOrderStatus,
} from "../../../lib/managed-hiring";
import { PageHeader } from "../../../components/page-header";
import { StatusPill } from "../../../components/status-pill";
import { DataGrid, type GridColumn } from "../../../components/data-grid";
import { DateCell } from "../../../components/date-cell";
import { Pager } from "../../../components/pager";
import { formatCount, shortId } from "../../../lib/format";
import { customerHref } from "../../../lib/customer";

export const dynamic = "force-dynamic";
export const metadata = { title: "Managed Hiring" };

function parseStatus(v: string | undefined): AdminOrderStatus {
  return v === "ended" || v === "all" ? v : "open";
}

/** #2751 — every company's paid Managed Hiring orders, gated on work_managed_hiring. */
export default async function ManagedHiringPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("work_managed_hiring");
  const sp = await searchParams;
  const status = parseStatus(Array.isArray(sp.status) ? sp.status[0] : sp.status);
  const cursor = Array.isArray(sp.cursor) ? sp.cursor[0] : sp.cursor;

  let page: Awaited<ReturnType<typeof listAdminManagedOrders>>;
  try {
    page = await listAdminManagedOrders(status, cursor);
  } catch (err) {
    if (isAdminRequestError(err) && err.status === 404) {
      return (
        <div className="page page--reading">
          <PageHeader
            title="Managed Hiring"
            description="BadaBhai's desk-finds-workers service, order by order."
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

  const href = (next: AdminOrderStatus, nextCursor?: string | null) => {
    const q = new URLSearchParams();
    if (next !== "open") q.set("status", next);
    if (nextCursor) q.set("cursor", nextCursor);
    const qs = q.toString();
    return `/managed-hiring${qs ? `?${qs}` : ""}`;
  };

  // UI revamp P2c: the orders are the console's data grid — the order is the row's link to its
  // page, figures and dates at their column's end, the keyset pager in the footer bar.
  const columns: GridColumn<AdminManagedOrder>[] = [
    {
      id: "order",
      header: "Order",
      width: "id",
      rowHeader: true,
      cell: (o) => <span className="mono">{shortId(o.order_id)}</span>,
      title: (o) => o.order_id,
    },
    {
      id: "company",
      header: "Company",
      width: "id",
      cell: (o) => (
        <Link className="mono" href={customerHref(o.payer_id)} title={o.payer_id}>
          {shortId(o.payer_id)}
        </Link>
      ),
    },
    {
      id: "job",
      header: "Job",
      width: "id",
      cell: (o) => (
        <Link className="mono" href={`/jobs/${o.job_posting_id}`} title={o.job_posting_id}>
          {shortId(o.job_posting_id)}
        </Link>
      ),
    },
    {
      // A text-width column: "Closed — not met" runs past a status pill's 10ch.
      id: "status",
      header: "Status",
      cell: (o) => <StatusPill value={o.status} label={managedOrderStatusLabel(o.status)} />,
    },
    {
      id: "confirmed",
      header: "Confirmed",
      width: "number",
      cell: (o) => `${formatCount(o.confirmed_count)} / ${formatCount(o.target_count)}`,
    },
    { id: "due", header: "Due", width: "date", cell: (o) => <DateCell value={o.due_at} /> },
    {
      id: "created",
      header: "Created",
      width: "date",
      cell: (o) => <DateCell value={o.created_at} />,
    },
  ];

  return (
    <div className="page page--list">
      <PageHeader
        title="Managed Hiring"
        description="BadaBhai's desk-finds-workers service, order by order."
      />
      <nav className="filter-chips" aria-label="Order status">
        {ADMIN_ORDER_STATUSES.map((tab) => (
          <Link
            key={tab}
            className={`btn btn--sm${tab === status ? " btn--selected" : ""}`}
            href={href(tab)}
            aria-current={tab === status ? "true" : undefined}
          >
            {tab === "open" ? "Open" : tab === "ended" ? "Ended" : "All"}
          </Link>
        ))}
        <Link className="btn btn--sm" href="/managed-hiring/callbacks">
          Callback requests
        </Link>
      </nav>

      {page.orders.length === 0 ? (
        <section className="panel">
          <div className="state">
            <h2 className="state__title">No orders here</h2>
          </div>
        </section>
      ) : (
        <section className="panel">
          <DataGrid
            id="managed-orders"
            caption="Managed Hiring orders"
            columns={columns}
            rows={page.orders}
            rowKey={(o) => o.order_id}
            rowLink={{
              column: "order",
              href: (o) => `/managed-hiring/${o.order_id}`,
              name: (o) => `order ${shortId(o.order_id)}`,
              label: (o) => `Order ${shortId(o.order_id)}`,
            }}
            pager={
              <Pager
                basePath="/managed-hiring"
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
