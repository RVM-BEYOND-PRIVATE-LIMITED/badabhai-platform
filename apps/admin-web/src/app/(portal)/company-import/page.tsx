import Link from "next/link";
import { requireCapability } from "../../../lib/auth";
import { getUnregisteredPayments } from "../../../lib/company-import";
import { PageHeader } from "../../../components/page-header";
import { isAdminRequestError } from "../../../lib/admin-http";
import { formatRupees } from "../../../lib/format";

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
            <div className="tablewrap">
              <table className="table">
                <caption className="sr-only">Campus payments without a registered company</caption>
                <thead>
                  <tr>
                    <th scope="col">Campus payment id</th>
                    <th scope="col">Plan</th>
                    <th scope="col">Amount</th>
                    <th scope="col">Captured</th>
                    <th scope="col">Batch</th>
                  </tr>
                </thead>
                <tbody>
                  {data.payments.map((payment, index) => (
                    <tr key={`${payment.batch_id}-${payment.payment_source_id ?? index}`}>
                      <td className="mono">{payment.payment_source_id ?? "—"}</td>
                      <td>{payment.plan_code ?? "—"}</td>
                      <td className="bb-mono">
                        {payment.paise === null ? "—" : formatRupees(Math.round(payment.paise / 100))}
                      </td>
                      <td>
                        {payment.captured_at
                          ? new Date(payment.captured_at).toLocaleString("en-IN")
                          : "—"}
                      </td>
                      <td>
                        <span className="mono">{payment.batch_id}</span>
                        {payment.batch_is_test ? (
                          <span className="table__meta">Test run — not counted in the total</span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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
