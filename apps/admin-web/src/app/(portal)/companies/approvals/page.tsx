import { randomUUID } from "node:crypto";
import Link from "next/link";
import { requireCapabilities } from "../../../../lib/auth";
import { can } from "../../../../lib/auth/capabilities";
import { isAdminForbidden, isAdminUnauthorized } from "../../../../lib/admin-http";
import { listCompanies, type CompanyListItem } from "../../../../lib/companies";
import {
  COMPANY_KIND_LABELS,
  COMPANY_PAGE_SIZE_DEFAULT,
  companyPage,
} from "../../../../lib/company-vocabulary";
import { customerHref } from "../../../../lib/customer";
import { formatCount, formatDate, shortId, timestampTitle } from "../../../../lib/format";
import { displayName, identityPosture, NAME_UNREADABLE } from "../../../../lib/identity";
import { CopyId } from "../../../../components/copy-id";
import { DataGrid, type GridColumn } from "../../../../components/data-grid";
import { IdentityCapNotice } from "../../../../components/identity-notice";
import { NameCell } from "../../../../components/name-cell";
import { PageHeader } from "../../../../components/page-header";
import { NumberedPager } from "../../../../components/pager";
import { RetryActions } from "../../../../components/retry-actions";
import { StatusPill } from "../../../../components/status-pill";
import {
  ApprovalQueueProvider,
  CompanyApprovalActions,
  QueuePager,
  RefreshQueue,
} from "./approval-queue";

export const dynamic = "force-dynamic";
export const metadata = { title: "Company approvals" };

const PATH = "/companies/approvals";
const PAGE_SIZE = COMPANY_PAGE_SIZE_DEFAULT;

/**
 * #3286 — the companies and agencies whose `verification_status` is `pending`, longest wait first,
 * each with Approve, Reject and Suspend. The writes are the governed `PATCH /admin/companies/:id`
 * the record's Edit drawer already uses; a decision made here can be changed there.
 *
 * It is a page of its own rather than a mode of `/companies`, because a decision needs its row to
 * stay put (see `approval-queue.tsx`) and the directory's filters and metrics are no help in it.
 */
export default async function CompanyApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireCapabilities(["read_entities", "manage_companies"]);
  const mayReadEvents = can(session.capabilities, "read_events");
  const raw = (await searchParams).page;
  const page = companyPage(Array.isArray(raw) ? raw[0] : raw);

  let data: Awaited<ReturnType<typeof listCompanies>> | null = null;
  try {
    data = await listCompanies({
      verification: "pending",
      sort: "oldest",
      page,
      pageSize: PAGE_SIZE,
    });
  } catch (err) {
    if (isAdminUnauthorized(err) || isAdminForbidden(err)) throw err;
  }

  const rows = data?.items ?? [];
  const posture = identityPosture(rows, "org_name", can(session.capabilities, "read_identity"));

  const columns: GridColumn<CompanyListItem>[] = [
    {
      id: "name",
      header: "Name",
      rowHeader: true,
      cell: (row) =>
        posture === "named" ? (
          <NameCell value={row.org_name} absentTitle={NAME_UNREADABLE} />
        ) : (
          <span className="mono" title={row.id}>
            {shortId(row.id)}
          </span>
        ),
      trail: (row) => <CopyId id={row.id} label="company id" />,
      title: (row) => displayName(row.org_name) ?? row.id,
    },
    { id: "kind", header: "Kind", width: "tag", cell: (row) => COMPANY_KIND_LABELS[row.kind] },
    {
      id: "account",
      header: "Account",
      width: "status",
      cell: (row) => <StatusPill value={row.status} />,
    },
    {
      id: "registered",
      header: "Registered",
      width: "date",
      cell: (row) => (
        <time dateTime={row.created_at} title={timestampTitle(row.created_at)}>
          {formatDate(row.created_at)}
        </time>
      ),
    },
    {
      id: "decision",
      header: "Decision",
      width: "decision",
      cell: (row) => (
        <CompanyApprovalActions
          company={{
            id: row.id,
            name: displayName(row.org_name),
            kind: row.kind,
            status: row.status,
          }}
          timelineHref={mayReadEvents ? `${customerHref(row.id)}/timeline` : null}
        />
      ),
    },
  ];

  return (
    <div className="page page--list">
      <PageHeader
        back={{ href: "/companies", label: "Companies" }}
        title="Company approvals"
        description="Companies and agencies waiting for an admin's decision, longest wait first."
        info={
          <>
            <p>
              Open a company to check its record first. A decision made here can be changed later
              with Edit on that page. A company with no details yet cannot be decided.
            </p>
            <p>
              Approving lets a company publish and brings its open jobs back for workers and
              students; it can ask for campus drives once its GST number is on file and may receive
              its one-time welcome credits. Rejecting or suspending approval stops it publishing
              and hides its open jobs until it is approved again. It can still sign in.
            </p>
          </>
        }
      />

      {posture === "capped" && (
        <IdentityCapNotice>
          Your role may see the registered name, so this is a limit on the read: this admin
          account has spent its hourly name budget.
        </IdentityCapNotice>
      )}

      {/* A new id per read of the list: what was decided belongs to the rows it was decided on. */}
      <ApprovalQueueProvider readId={randomUUID()}>
        <section className="panel" aria-labelledby="company-approvals">
          <div className="panel__head panel__head--row">
            <div>
              <h2 className="panel__title" id="company-approvals">
                Waiting for approval
              </h2>
              <p className="panel__sub" aria-live="polite">
                {data ? `${formatCount(data.total)} in the queue.` : "Nothing was fetched."}
              </p>
            </div>
            {/* Kept on an empty queue too: the button holds the focus of whoever just pressed it. */}
            {data ? <RefreshQueue /> : null}
          </div>

          {data === null ? (
            <div className="state state--error">
              <h3 className="state__title">The queue is unavailable</h3>
              <p className="state__body">
                The list did not load. That is a fault on our side, and no decision was changed.
              </p>
              <RetryActions href={page > 1 ? `${PATH}?page=${page}` : PATH} cursor={undefined} />
            </div>
          ) : rows.length > 0 ? (
            <DataGrid
              id="company-approvals"
              caption="Companies and agencies waiting for approval, longest wait first"
              columns={columns}
              rows={rows}
              rowKey={(row) => row.id}
              rowLink={{
                column: "name",
                href: (row) => customerHref(row.id),
                name: (row) => displayName(row.org_name) ?? `company ${shortId(row.id)}`,
                label: (row) =>
                  displayName(row.org_name) ? undefined : `Company ${shortId(row.id)}`,
              }}
              viewControls={false}
              pager={
                <QueuePager>
                  <NumberedPager
                    basePath={PATH}
                    params={{}}
                    page={page}
                    pageSize={PAGE_SIZE}
                    total={data.total}
                  />
                </QueuePager>
              }
            />
          ) : data.total > 0 ? (
            <div className="state">
              <h3 className="state__title">No companies are left on this page</h3>
              <p className="state__body">The queue is shorter than it was. The rest are earlier.</p>
              <div className="state__actions">
                <Link className="btn btn--ghost" href={PATH}>
                  Back to the first page
                </Link>
              </div>
            </div>
          ) : (
            <div className="state">
              <h3 className="state__title">Nothing is waiting</h3>
              <p className="state__body">
                Every company and agency has a decision. New ones appear here when they register.
              </p>
            </div>
          )}
        </section>
      </ApprovalQueueProvider>
    </div>
  );
}
