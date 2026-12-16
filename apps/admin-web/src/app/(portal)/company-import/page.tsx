import Link from "next/link";
import { requireCapability } from "../../../lib/auth";
import { getUnregisteredPayments, type UnregisteredPayment } from "../../../lib/company-import";
import { PageHeader } from "../../../components/page-header";
import { DataGrid, type GridColumn } from "../../../components/data-grid";
import { DateCell } from "../../../components/date-cell";
import { isAdminRequestError } from "../../../lib/admin-http";
import { formatRupees } from "../../../lib/format";

/**
 * UI revamp P2c: the payments are the console's data grid. A payment has no page here (staff look
 * the payer up on Campus by its id), so the row is not a link; the sum and the day sit at their
 * column's end, and a test run's payment says so under its batch.
 */
const PAYMENT_COLUMNS: readonly GridColumn<UnregisteredPayment>[] = [
  {
    id: "payment",
    header: "Campus payment id",
    rowHeader: true,
    className: "mono",
    cell: (payment) => payment.payment_source_id ?? "—",
    title: (payment) => payment.payment_source_id ?? undefined,
  },
  { id: "plan", header: "Plan", width: "short", cell: (payment) => payment.plan_code ?? "—" },
  {
    id: "amount",
    header: "Amount",
    width: "money",
    cell: (payment) => (payment.paise === null ? "—" : formatRupees(Math.round(payment.paise / 100))),
  },
  {
    id: "captured",
    header: "Captured",
    width: "date",
    cell: (payment) => <DateCell value={payment.captured_at} />,
  },
  {
    id: "batch",
    header: "Batch",
    text: "wrap",
    cell: (payment) => <span className="mono">{payment.batch_id}</span>,
    trail: (payment) =>
      payment.batch_is_test ? (
        <span className="table__meta"> Test run — not counted in the total</span>
      ) : null,
  },
];

export const dynamic = "force-dynamic";
export const metadata = { title: "Unregistered payments" };

/**
 * #3122 (switch-over phase 5) — payments Campus captured from people who never registered a
 * company. The move lists them and never turns them into credits; staff look the payer up on
 * Campus by the payment id. Rolled-back batches are already excluded by the API.
 */
export default async function UnregisteredPaymentsPage() {
  await requireCapability("manage_companies");

  let data: Awaited<ReturnType<typeof getUnregisteredPayments>> | null = null;
  let missing = false;
  try {
    data = await getUnregisteredPayments();
  } catch (err) {
    if (isAdminRequestError(err) && (err.status === 404 || err.status === 400)) missing = true;
    else throw err;
  }

  return (
    <div className="page page--list">
      <PageHeader
        title="Unregistered payments"
        description="Campus payments from people who never registered a company."
        back={{ href: "/companies", label: "Companies" }}
      />

      <section className="panel">
        {data === null ? (
          <div className="state">
            <h2 className="state__title">
              {missing ? "Company import is not switched on" : "Payments could not be loaded"}
            </h2>
            <p className="state__body">
              {missing
                ? "This list appears after a Campus company move has run."
                : "Nothing was fetched. Try again shortly."}
            </p>
          </div>
        ) : data.payments.length === 0 ? (
          <div className="state">
            <h2 className="state__title">No unregistered payments</h2>
            <p className="state__body">
              Every Campus payment in a completed move belonged to a company that registered.
            </p>
          </div>
        ) : (
          <>
            <div className="panel__head panel__head--row">
              <div>
                <h2 className="panel__title">Payments</h2>
                <p className="panel__sub">
                  {data.payments.length} payment{data.payments.length === 1 ? "" : "s"} ·{" "}
                  {formatRupees(Math.round(data.total_paise / 100))} from non-test runs.
                </p>
              </div>
            </div>
            <DataGrid
              id="unregistered-payments"
              caption="Campus payments without a registered company"
              columns={PAYMENT_COLUMNS}
              rows={data.payments}
              // A payment without a source id is keyed by its place in the list, as before.
              rowKey={(payment) =>
                `${payment.batch_id}-${payment.payment_source_id ?? data.payments.indexOf(payment)}`
              }
            />
          </>
        )}
      </section>

      <p className="panel__sub">
        Looking for GSTIN clashes or companies without a phone? Those stay in the move's check
        report (<span className="mono">companies.csv</span>), not on a screen yet.
        <Link className="table__link" href="/companies">
          {" "}
          Back to companies
        </Link>
      </p>
    </div>
  );
}
