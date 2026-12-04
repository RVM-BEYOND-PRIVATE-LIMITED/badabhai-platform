import Link from "next/link";
import { requireCapability } from "../../../../lib/auth";
import { isAdminRequestError } from "../../../../lib/admin-http";
import { getAudienceList } from "../../../../lib/job-audience";
import { PageHeader } from "../../../../components/page-header";
import { AudienceTable } from "../audience/audience-table";

export const dynamic = "force-dynamic";
export const metadata = { title: "Job approval queue" };

const DESCRIPTION =
  "Every new or edited job waits here for one admin step: choose who sees it, set Campus branch and course, interview mode and drive, then approve. Oldest first.";

/**
 * #3118 (switch-over phase 3) — the one approval queue. It reads the audience list's `to_decide`
 * filter (the same API the #2958 screen uses) and adds the phase-3 decision: targeting, the
 * interview (the campus drive is `campus_drive`) and one Approve. A 404 means the
 * `ADMIN_JOB_AUDIENCE_ENABLED` switch is off.
 */
export default async function JobQueuePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("manage_postings");
  const sp = await searchParams;
  const one = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
  const cursor = one(sp.cursor);

  let page: Awaited<ReturnType<typeof getAudienceList>>;
  try {
    page = await getAudienceList({ filter: "to_decide", ...(cursor ? { cursor } : {}), limit: 50 });
  } catch (err) {
    if (isAdminRequestError(err) && err.status === 404) {
      return (
        <div className="page page--reading">
          <PageHeader
            title="Job approval queue"
            description={DESCRIPTION}
            back={{ href: "/jobs", label: "Postings" }}
          />
          <section className="panel">
            <div className="state">
              <h2 className="state__title">Not switched on yet</h2>
              <p className="state__body">
                The owner turns this on with ADMIN_JOB_AUDIENCE_ENABLED. Until then, every job keeps
                where it shows today.
              </p>
            </div>
          </section>
        </div>
      );
    }
    throw err;
  }

  const href = (next: { cursor?: string | null }) => {
    const qs = new URLSearchParams();
    if (next.cursor) qs.set("cursor", next.cursor);
    return `/jobs/queue${qs.toString() ? `?${qs.toString()}` : ""}`;
  };

  return (
    <div className="page">
      <PageHeader
        title="Job approval queue"
        description={DESCRIPTION}
        back={{ href: "/jobs", label: "Postings" }}
        secondaryActions={
          <>
            <Link className="btn btn--ghost" href="/jobs/audience">
              Where jobs show
            </Link>
            <Link className="btn btn--primary" href="/jobs/queue/post-for-company">
              Post for a company
            </Link>
          </>
        }
      />

      {page.postings.length === 0 ? (
        <section className="panel">
          <div className="state">
            <h2 className="state__title">Nothing is waiting</h2>
            <p className="state__body">
              Every live job in a trade RVM trains has a decision. New and edited jobs appear here
              automatically.
            </p>
          </div>
        </section>
      ) : (
        <>
          <AudienceTable
            rows={page.postings}
            showWaiting
            showTargeting
            showInterview
            confirmLabel="Approve"
          />
          {page.next_cursor ? (
            <div className="state__actions">
              <Link className="btn btn--ghost" href={href({ cursor: page.next_cursor })}>
                Next page
              </Link>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
