import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { jobRoleLabel } from "@badabhai/types";
import { requireCapability } from "../../../../lib/auth";
import { can } from "../../../../lib/auth/capabilities";
import { isAssignedScope } from "../../../../lib/auth/scope";
import { getJobPosting, listApplications } from "../../../../lib/entities";
import { isAdminRequestError } from "../../../../lib/admin-http";
import { getWaivers } from "../../../../lib/waivers";
import { WaiverSwitch } from "../../waivers/waiver-switch";
import { AudiencePanel } from "./audience-panel";
import {
  formatCount,
  formatExperienceBand,
  formatPayBand,
  formatRelative,
  matchTierLabel,
  payTypeLabel,
  shortId,
  timestampTitle,
} from "../../../../lib/format";
import { CopyId } from "../../../../components/copy-id";
import { StatusPill } from "../../../../components/status-pill";
import { CustomerLink } from "../../../../components/customer-link";
import { DetailList } from "../../../../components/detail-list";
import { Stat } from "../../../../components/stat";
import { InfoPopover } from "../../../../components/info-popover";
import { JobDetailHeader } from "./job-detail-header";
import { JobAdminFields } from "./job-admin-fields";
import { StaffDraftPanel } from "./staff-draft-panel";
import { AdminOnlineInterview } from "./admin-online-interview";
import { DataGrid, type GridColumn } from "../../../../components/data-grid";
import type { ApplicationListItem } from "../../../../lib/entities";
import { audienceLabel } from "../columns";
import {
  employmentTypeLabel,
  interviewModeLabel,
  POSTED_BY_LABELS,
} from "../../../../lib/job-design-vocabulary";
import { ACTION_ICON, Icon } from "@badabhai/icons";

/**
 * A poster-set list (requirements / benefits) as chips, or a plain fallback phrase when the
 * poster set none. An empty array is NOT null — it must still fall through to the phrase rather
 * than render an empty `<ul>`, so the check is on length, not just presence.
 */
function chipList(items: readonly string[] | null | undefined, empty: string): ReactNode {
  if (!items || items.length === 0) return empty;
  return (
    <ul className="chips">
      {items.map((item, i) => (
        <li className="chip" key={`${i}-${item}`}>
          {item}
        </li>
      ))}
    </ul>
  );
}

export const dynamic = "force-dynamic";
export const metadata = { title: "Posting details" };

/**
 * One posting — the full poster-typed content plus its reach.
 *
 * The description is shown in full and verbatim, because reviewing a posting for spam or a
 * misleading claim is one of the main reasons an operator opens this page, and a truncated
 * or prettified version would be the wrong thing to judge. It is already worker-visible.
 */
/**
 * UI revamp P3b: the posting's recent decisions on the console's data grid — 44px rows, the day at
 * its column's end, the worker id with its copy button. A decision has no page of its own, so the
 * row is not one link; the worker keeps theirs, and an applied worker keeps the online-interview
 * control in its own cell.
 */
function jobDecisionColumns(
  jobId: string,
  opts: { workerLinks: boolean; onlineInterviews: boolean },
): GridColumn<ApplicationListItem>[] {
  return [
    {
      id: "when",
      header: "When",
      width: "date",
      cell: (a) => (
        <time dateTime={a.created_at} title={timestampTitle(a.created_at)}>
          {formatRelative(a.created_at)}
        </time>
      ),
    },
    {
      id: "worker",
      header: "Worker",
      width: "id",
      cell: (a) =>
        opts.workerLinks ? (
          <>
            <Link className="link mono" href={`/candidates/${a.worker_id}`}>
              {shortId(a.worker_id)}
            </Link>
            <CopyId id={a.worker_id} label="worker id" />
          </>
        ) : (
          <>
            <span className="mono">{shortId(a.worker_id)}</span>
            <CopyId id={a.worker_id} label="worker id" />
          </>
        ),
    },
    {
      id: "decision",
      header: "Decision",
      width: "status",
      cell: (a) => <StatusPill value={a.action} />,
    },
    {
      id: "reason",
      header: "Skip reason",
      className: "table__meta",
      cell: (a) => a.reason?.replace(/_/g, " ") ?? "—",
    },
    {
      id: "tier",
      header: "Match tier",
      className: "table__meta",
      cell: (a) => matchTierLabel(a.match_tier),
    },
    {
      id: "surface",
      header: "Surface",
      width: "tag",
      className: "table__meta",
      cell: (a) => a.source_surface,
    },
    ...(opts.onlineInterviews
      ? [
          {
            id: "interview",
            header: "Online interview",
            width: "short",
            text: "wrap",
            cell: (a) =>
              a.action === "applied" ? (
                <AdminOnlineInterview jobId={jobId} workerId={a.worker_id} />
              ) : (
                <span className="table__meta">—</span>
              ),
          } satisfies GridColumn<ApplicationListItem>,
        ]
      : []),
  ];
}

export default async function JobDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireCapability("read_entities", "job");
  const assigned = isAssignedScope(session);
  const { id } = await params;

  let job: Awaited<ReturnType<typeof getJobPosting>>;
  try {
    job = await getJobPosting(id);
  } catch (err) {
    if (isAdminRequestError(err) && (err.status === 404 || err.status === 400)) notFound();
    throw err;
  }

  let jobWaiver: { active: boolean; setBy: string | null } | undefined;
  const mayManageWaivers = !assigned && can(session.capabilities, "manage_waivers");
  if (mayManageWaivers && job.payer_id) {
    try {
      const waivers = await getWaivers({ companyId: job.payer_id });
      const waiver = waivers.waivers.find(
        (w) => w.scope === "job" && w.posting_id === job.id && w.active,
      );
      jobWaiver = { active: Boolean(waiver), setBy: waiver?.set_by_label ?? null };
    } catch {
      jobWaiver = undefined;
    }
  }

  const decisions = await listApplications({ jobPostingId: id, limit: 10 }).catch(() => null);
  const total = job.applied_count + job.skipped_count;
  // Only meaningful once anyone has seen it; 0/0 would render NaN%.
  const applyRate = total > 0 ? Math.round((job.applied_count / total) * 100) : null;

  // Offered only to a reader who may open it: the timeline route is `read_events`.
  const timelineHref =
    !assigned && can(session.capabilities, "read_events") ? `/jobs/${job.id}/timeline` : null;

  // The display role the payer picked (migration 0131). Labelled for a human; an unknown or
  // absent value never renders raw as a friendly label. `null` means no role was picked; a
  // non-null value the label map does not know is shown as its raw id in the monospace id face,
  // so it is still legible and copyable rather than a blank or a crash.
  const roleLabel = jobRoleLabel(job.role_kind);
  const roleValue: ReactNode =
    job.role_kind == null ? (
      "not set"
    ) : roleLabel !== null ? (
      roleLabel
    ) : (
      <span className="mono">{job.role_kind}</span>
    );

  const header = {
    back: { href: "/jobs", label: "Postings" },
    title: job.role_title,
    description: (
      <>
        One posting&rsquo;s full content, reach and trust review — published as{" "}
        <strong>{job.org_label}</strong>
        {job.city || job.location_label ? ` · ${job.city ?? job.location_label}` : ""} · created{" "}
        <time dateTime={job.created_at} title={timestampTitle(job.created_at)}>
          {formatRelative(job.created_at)}
        </time>
        .
      </>
    ),
  };

  return (
    <div className="page page--reading">
      <JobDetailHeader
        header={header}
        jobId={job.id}
        status={job.status}
        canForceClose={!assigned && can(session.capabilities, "force_close_posting")}
        timelineHref={timelineHref}
      />

      {/* #3274 — a job staff drafted for the company: publish it for them, or leave it to them. */}
      {!assigned &&
      can(session.capabilities, "manage_postings") &&
      job.posted_by === "staff" &&
      job.status === "draft" ? (
        <StaffDraftPanel
          postingId={job.id}
          orgLabel={job.org_label}
          roleKind={job.role_kind}
          timelineHref={timelineHref}
        />
      ) : null}

      {mayManageWaivers && job.payer_id && jobWaiver !== undefined ? (
        <WaiverSwitch
          scope="job"
          companyId={job.payer_id}
          postingId={job.id}
          active={jobWaiver.active}
          setBy={jobWaiver.setBy}
        />
      ) : null}

      {!assigned && can(session.capabilities, "manage_postings") && job.audience !== undefined ? (
        <AudiencePanel
          postingId={job.id}
          audience={job.audience}
          reviewState={job.rvm_review?.state ?? null}
        />
      ) : null}

      {/* #3114 — the admin-only fields (interview, employment type, work location). The
          company's form never shows them. */}
      {!assigned && can(session.capabilities, "manage_postings") && job.status !== "closed" ? (
        <JobAdminFields postingId={job.id} job={job} />
      ) : null}

      {job.status === "suspended" && (
        <section className="notice notice--bad notice--row" role="status">
          <span>
            <strong>Hidden by a suspension.</strong> Reinstating the customer restores it to{" "}
            <strong>{job.previous_status ?? "its previous state"}</strong>.
          </span>
          <InfoPopover label="About this suspension">
            <p>
              Its customer is suspended, so this posting is out of the worker feed. Reinstating does
              not force it open — a posting the customer had paused stays paused.
            </p>
          </InfoPopover>
        </section>
      )}

      {job.verification_status === "unverified" && job.status === "open" && (
        <section className="notice notice--warn" role="status">
          <strong>Live but unreviewed.</strong> This posting is visible to workers and has not
          passed trust review, so it carries no verified badge.
        </section>
      )}

      <div className="cols">
        <section className="panel" aria-labelledby="j-content">
          <div className="panel__head">
            <h2 className="panel__title" id="j-content">
              Posting content
            </h2>
            <p className="panel__sub">
              What the poster set for this posting. The role classification is internal and is not
              shown to workers.
            </p>
          </div>
          <DetailList
            items={[
              { label: "Role title", value: job.role_title },
              { label: "Role classification", value: roleValue },
              { label: "Published as", value: job.org_label },
              { label: "Location note", value: job.location_label ?? "not stated" },
              { label: "City", value: job.city ?? "not set" },
              { label: "Area / locality", value: job.area ?? "not stated" },
              { label: "Openings", value: job.vacancy_band },
              { label: "Monthly pay", value: formatPayBand(job.pay_min, job.pay_max) },
              {
                label: "Pay type",
                value: job.pay_type ? payTypeLabel(job.pay_type) : "not stated",
              },
              {
                label: "Experience",
                value: formatExperienceBand(
                  job.min_experience_years ?? null,
                  job.max_experience_years ?? null,
                ),
              },
              { label: "Shift", value: job.shift ?? "not stated" },
              { label: "Needed by", value: job.needed_by ?? "not stated" },
              // ADR-0071 (#3114) — the admin-only job design fields, shown read-only here.
              { label: "Employment type", value: employmentTypeLabel(job.employment_type) },
              {
                label: "Interview",
                value:
                  job.interview_mode == null &&
                  job.interview_address == null &&
                  job.interview_at == null
                    ? "not set"
                    : [
                        interviewModeLabel(job.interview_mode),
                        job.interview_at
                          ? new Date(job.interview_at).toLocaleString("en-IN")
                          : null,
                        job.interview_address,
                      ]
                        .filter(Boolean)
                        .join(" · "),
              },
              {
                label: "Posted by",
                value:
                  job.posted_by === "staff"
                    ? `${POSTED_BY_LABELS.staff}${
                        job.posted_by_staff_id ? ` (${job.posted_by_staff_id})` : ""
                      } · created ${formatRelative(job.created_at)}`
                    : POSTED_BY_LABELS.company,
              },
              // #2746 — audience and RVM targeting/review, read here; an admin changes the audience in
              // the "Where this job shows" panel above (#2956, #2958).
              { label: "Audience", value: audienceLabel(job.audience) },
              {
                label: "RVM targeting",
                value:
                  job.audience === undefined || job.audience === "badabhai_workers"
                    ? "not applicable"
                    : `Branches: ${
                        (job.rvm_branch_ids ?? []).length > 0
                          ? (job.rvm_branch_ids ?? []).join(", ")
                          : "any"
                      } · Courses: ${
                        (job.rvm_course_ids ?? []).length > 0
                          ? (job.rvm_course_ids ?? []).join(", ")
                          : "any"
                      }`,
              },
              {
                label: "RVM review",
                value: job.rvm_review
                  ? `${job.rvm_review.state}${
                      job.rvm_review.reason ? ` — ${job.rvm_review.reason}` : ""
                    }`
                  : "no RVM review",
              },
              { label: "Requirements", value: chipList(job.requirements, "none listed") },
              { label: "Benefits", value: chipList(job.benefits, "none listed") },
            ]}
          />
          <div className="prose">
            <h3 className="prose__head">Description</h3>
            {job.description ? (
              // `white-space: pre-wrap` — the poster's line breaks are part of what is being
              // reviewed, and collapsing them changes how the ad reads.
              <p className="prose__body">{job.description}</p>
            ) : (
              // h4, not h3: this sits UNDER the "Description" h3 inside the panel's h2.
              <div className="state">
                <h4 className="state__title">No description</h4>
                <p className="state__body">
                  The poster published this posting without one, so workers judge it on the role
                  title, pay band and location alone. There is nothing here to review for a
                  misleading claim — an empty description is a quality signal, not a fault.
                </p>
              </div>
            )}
          </div>
        </section>

        <section className="panel" aria-labelledby="j-state">
          <div className="panel__head">
            <h2 className="panel__title" id="j-state">
              State and reach
            </h2>
            <p className="panel__sub">Lifecycle, trust review, and how workers responded.</p>
          </div>

          <div className="stats stats--compact">
            <Stat label="Applied" value={formatCount(job.applied_count)} />
            <Stat label="Skipped" value={formatCount(job.skipped_count)} />
            {/* The tile is ALWAYS the apply rate; before anyone has seen the posting that rate
                does not exist, and the value says so as an absent statement rather than a dash
                under a label that changed name. */}
            <Stat
              label="Apply rate"
              value={applyRate === null ? "Not seen yet" : `${applyRate}%`}
              absent={applyRate === null}
            />
          </div>

          <DetailList
            items={[
              { label: "Status", value: <StatusPill value={job.status} /> },
              { label: "Trust review", value: <StatusPill value={job.verification_status} /> },
              {
                label: "Customer",
                value: job.payer_id ? (
                  <CustomerLink payerId={job.payer_id} payerRole={job.payer_role} />
                ) : (
                  "ops-created (no customer)"
                ),
              },
              {
                label: "Published",
                value: job.published_at ? (
                  <time dateTime={job.published_at} title={timestampTitle(job.published_at)}>
                    {formatRelative(job.published_at)}
                  </time>
                ) : (
                  "never published"
                ),
              },
              {
                label: "Boosted until",
                value: job.boosted_until ? (
                  <time dateTime={job.boosted_until} title={timestampTitle(job.boosted_until)}>
                    {formatRelative(job.boosted_until)}
                  </time>
                ) : (
                  "not boosted"
                ),
              },
              {
                label: "Closed",
                value: job.closed_at ? (
                  <time dateTime={job.closed_at} title={timestampTitle(job.closed_at)}>
                    {formatRelative(job.closed_at)}
                  </time>
                ) : (
                  "open-ended"
                ),
              },
              { label: "Posting id", value: <span className="mono">{job.id}</span> },
            ]}
          />
        </section>
      </div>

      <section className="panel" aria-labelledby="j-decisions">
        <div className="panel__head">
          <h2 className="panel__title" id="j-decisions">
            Recent posting decisions
          </h2>
          <p className="panel__sub">
            The ten most recent. Workers are opaque ids — no contact detail is served here.
          </p>
        </div>

        {decisions === null ? (
          <div className="state state--error">
            <h3 className="state__title">Posting decisions could not be loaded</h3>
            <p className="state__body">
              The posting above loaded, but the posting-decisions read failed — so this table is
              missing, not empty. The Applied and Skipped tiles come from the posting record and are
              still the true totals.
            </p>
            <div className="state__actions">
              <Link className="btn btn--ghost" href={`/jobs/${job.id}`}>
                <Icon name={ACTION_ICON.retry} />
                Retry
              </Link>
            </div>
          </div>
        ) : decisions.items.length === 0 ? (
          <div className="state">
            <h3 className="state__title">No posting decisions yet</h3>
            <p className="state__body">
              No worker has applied to this posting or skipped it.{" "}
              {job.status === "open"
                ? "It is open, so it is in the feed and waiting on matching to surface it to somebody."
                : `It is ${job.status}, so it is out of the worker feed and cannot collect decisions in this state.`}
            </p>
          </div>
        ) : (
          <DataGrid
            id="posting-decisions"
            caption="Recent decisions on this posting"
            columns={jobDecisionColumns(job.id, {
              workerLinks: !assigned,
              onlineInterviews: !assigned,
            })}
            rows={decisions.items}
            rowKey={(a) => a.id}
            viewControls={false}
          />
        )}
      </section>
    </div>
  );
}
