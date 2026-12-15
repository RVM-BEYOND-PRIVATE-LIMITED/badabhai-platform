import Link from "next/link";
import { requireSession } from "../../lib/auth";
import { ROLE_LABELS, can } from "../../lib/auth/capabilities";
import { getHealth, getMetrics } from "../../lib/events";
import type { HealthResult } from "../../lib/health";
import { getDashboardSummary } from "../../lib/dashboard";
import {
  bucketCount,
  getCandidatesSummary,
  getCompaniesSummary,
  getStudentsSummary,
} from "../../lib/directory-summary";
import { AiSpendPanel } from "../../components/ai-spend-panel";
import { VolumePanel } from "../../components/volume-panel";
import { PageHeader } from "../../components/page-header";
import { SegmentedControl } from "../../components/segmented-control";
import { SummaryCard, SummaryStrip } from "../../components/summary-cards";
import { ColumnChart, type ColumnPoint } from "../../components/charts";
import { CompositionBar, HorizontalBars, type BarItem } from "../../components/horizontal-bars";
import { buildAdminAttention, type AttentionItem } from "./attention";
import {
  formatCount,
  formatDate,
  formatDisplayRupees,
  formatExactRupees,
  formatSuppressible,
  humanizeEventName,
} from "../../lib/format";
import {
  capBreachReasonLabel,
  describeAiCostBasis,
  describeCostPerProfile,
  providerLabel,
} from "../../lib/ai-cost";
import { ACTION_ICON, Icon } from "@badabhai/icons";

export const dynamic = "force-dynamic";

/** The dashboard's reporting windows (#2572). 30 is both APIs' default, so `/` is unchanged. */
const WINDOWS = [7, 30, 90] as const;
type WindowDays = (typeof WINDOWS)[number];
const DEFAULT_WINDOW: WindowDays = 30;

function parseWindow(raw: string | string[] | undefined): WindowDays {
  const n = Number(Array.isArray(raw) ? raw[0] : raw);
  return (WINDOWS as readonly number[]).includes(n) ? (n as WindowDays) : DEFAULT_WINDOW;
}
export const metadata = { title: "Dashboard" };

const FUNNEL_LABELS: Record<string, string> = {
  "feed.shown": "Jobs shown to workers",
  "application.submitted": "Applications submitted",
  "unlock.granted": "Contacts unlocked",
  "contact.revealed": "Contacts revealed",
};

/** Zero-fill the last N UTC days so the activity chart's x-axis is a real calendar span. */
function fillActivityDays(byDay: readonly { day: string; count: number }[], days: number): ColumnPoint[] {
  const counts = new Map(byDay.map((d) => [d.day, d.count]));
  const now = new Date();
  const out: ColumnPoint[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    const key = d.toISOString().slice(0, 10);
    const label = d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
    out.push({ key, label, title: key, value: counts.get(key) ?? 0 });
  }
  return out;
}

/**
 * Dashboard — the command centre.
 *
 * Status first (Needs attention), then the marketplace cards, then trends and breakdowns;
 * the detailed Volume and AI-spend panels stay available under "More detail" so no figure is
 * lost. Every section degrades on its own read; no panel invents a zero for missing data.
 */
export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireSession();
  const mayReadEvents = can(session.capabilities, "read_events");
  const mayReadEntities = can(session.capabilities, "read_entities");
  const mayReadCandidates = can(session.capabilities, "read_candidates");
  const mayManageStudents = can(session.capabilities, "manage_student_visibility");
  const mayReadFeedback = can(session.capabilities, "read_identity");

  const sp = await searchParams;
  const deniedParam = sp.denied;
  const denied = Array.isArray(deniedParam) ? deniedParam[0] : deniedParam;
  const windowDays = parseWindow(sp.window);
  const hrefFor = (w: number) => {
    const q = new URLSearchParams();
    if (w !== DEFAULT_WINDOW) q.set("window", String(w));
    if (denied) q.set("denied", denied);
    const qs = q.toString();
    return qs ? `/?${qs}` : "/";
  };
  const retryHref = hrefFor(windowDays);

  const [metricsRes, healthRes, summaryRes, companiesRes, candidatesRes, studentsRes] =
    await Promise.allSettled([
      mayReadEvents ? getMetrics(windowDays) : Promise.reject(new Error("no capability")),
      getHealth(),
      mayReadEntities ? getDashboardSummary(windowDays) : Promise.reject(new Error("no capability")),
      mayReadEntities
        ? Promise.resolve().then(getCompaniesSummary).catch(() => null)
        : Promise.reject(new Error("no capability")),
      mayReadCandidates
        ? Promise.resolve().then(getCandidatesSummary).catch(() => null)
        : Promise.reject(new Error("no capability")),
      mayManageStudents
        ? Promise.resolve().then(getStudentsSummary).catch(() => null)
        : Promise.reject(new Error("no capability")),
    ]);

  const metrics = metricsRes.status === "fulfilled" ? metricsRes.value : null;
  const health: HealthResult | null = healthRes.status === "fulfilled" ? healthRes.value : null;
  const summary = summaryRes.status === "fulfilled" ? summaryRes.value : null;
  const companies = companiesRes.status === "fulfilled" ? companiesRes.value : null;
  const candidates = candidatesRes.status === "fulfilled" ? candidatesRes.value : null;
  const students = studentsRes.status === "fulfilled" ? studentsRes.value : null;

  const attention = buildAdminAttention({
    metrics: metrics
      ? {
          breaches: metrics.breaches,
          by_event_name: metrics.by_event_name,
          window_days: metrics.window_days,
        }
      : null,
    health,
    breachReasons: summary?.ai_cost.cap_breaches.by_reason,
    mayReadEvents,
    mayReadFeedback,
    metricsFailed: mayReadEvents && metricsRes.status === "rejected",
  });

  const activity = metrics ? fillActivityDays(metrics.by_day, metrics.window_days) : [];
  const funnelBars: BarItem[] = (metrics?.funnel ?? []).map((stage) => {
    const d = formatSuppressible(stage.distinct_subjects, stage.suppressed, metrics?.k_anon_floor ?? 5);
    return {
      key: stage.event_name,
      label: FUNNEL_LABELS[stage.event_name] ?? humanizeEventName(stage.event_name),
      value: d.isSuppressed ? 0 : stage.distinct_subjects,
      display: d.text,
      tone: "brand",
      href: mayReadEvents ? `/events?eventName=${encodeURIComponent(stage.event_name)}` : undefined,
    };
  });

  const ai = summary?.ai_cost;
  const aiBasis = ai ? describeAiCostBasis(ai) : null;
  const perProfile = ai ? describeCostPerProfile(ai) : null;
  const providerBars: BarItem[] = (ai?.by_provider ?? []).map((p) => ({
    key: p.provider,
    label: providerLabel(p.provider),
    value: Number(p.total_cost_inr),
    display: formatDisplayRupees(p.total_cost_inr),
    tone: "brand",
    href: undefined,
  }));
  const taskBars: BarItem[] = (ai?.by_task_type ?? []).slice(0, 7).map((t) => ({
    key: t.task_type,
    label: t.task_type.replace(/_/g, " "),
    value: Number(t.total_cost_inr),
    display: formatDisplayRupees(t.total_cost_inr),
    tone: "muted",
  }));
  const breachBars: BarItem[] = (ai?.cap_breaches.by_reason ?? []).map((b) => ({
    key: b.reason,
    label: capBreachReasonLabel(b.reason),
    value: b.count,
    tone: b.count > 0 ? "warn" : "muted",
  }));

  const candidateStatus = candidates?.by_status ?? [];
  const companyKinds = companies?.by_kind ?? [];
  const companyStatus = companies?.by_status ?? [];
  const companyVerification = companies?.by_verification ?? [];

  return (
    <div className="page">
      <PageHeader
        title="Dashboard"
        description="Marketplace status and recent event activity; all-time figures are labelled."
        filters={
          <SegmentedControl
            label="Reporting window"
            selectedIndex={WINDOWS.indexOf(windowDays)}
            options={WINDOWS.map((w) => ({ label: `${w} days`, href: hrefFor(w) }))}
          />
        }
      />

      {denied ? (
        <p className="notice notice--warn" role="status">
          You do not have the <code className="code">{denied}</code> capability, so that section is
          not available to your role ({ROLE_LABELS[session.role]}). Ask an administrator if you need
          it.
        </p>
      ) : null}

      {attention.length > 0 ? (
        <section className="attention" aria-labelledby="attention-heading">
          <h2 className="attention__heading" id="attention-heading">
            Needs attention
          </h2>
          <ul className="attention__list">
            {attention.map((item) => (
              <AttentionRow key={item.id} item={item} />
            ))}
          </ul>
        </section>
      ) : health?.state === "ok" ? (
        <p className="notice notice--ok" role="status">
          <strong>All monitored checks normal.</strong> Platform health answered healthy and nothing
          needs attention in the last {metrics?.window_days ?? windowDays} days.
        </p>
      ) : null}

      {/* ---- marketplace cards ------------------------------------------- */}
      <section aria-labelledby="marketplace-heading">
        <h2 className="panel__title" id="marketplace-heading" style={{ marginBottom: "var(--space-3)" }}>
          Marketplace at a glance
        </h2>
        <SummaryStrip label="Marketplace totals">
          {mayReadCandidates ? (
            <SummaryCard
              label="Candidates"
              value={candidates ? formatCount(candidates.total) : "—"}
              countUpTo={candidates?.total}
              hint={
                candidates
                  ? `${formatCount(candidates.quick.profile_ready)} profile ready · ${formatCount(candidates.new_30d)} new in 30 days`
                  : "Summary unavailable"
              }
              segments={
                candidateStatus.length > 0
                  ? [
                      { label: "Active", count: bucketCount(candidateStatus, "active"), tone: "ok" },
                      { label: "Pending", count: bucketCount(candidateStatus, "pending"), tone: "warn" },
                      { label: "Suspended", count: bucketCount(candidateStatus, "suspended"), tone: "bad" },
                    ]
                  : undefined
              }
              href="/candidates"
              info="All candidates in the admin data bank; matches the Candidates page total."
            />
          ) : null}
          {mayReadEntities ? (
            <SummaryCard
              label="Companies"
              value={companies ? formatCount(companies.total) : "—"}
              countUpTo={companies?.total}
              hint={
                companies
                  ? `${formatCount(bucketCount(companyKinds, "employer"))} companies · ${formatCount(bucketCount(companyKinds, "agent"))} agencies · ${formatCount(companies.new_30d)} new in 30 days`
                  : "Summary unavailable"
              }
              segments={
                companies
                  ? [
                      { label: "Active", count: bucketCount(companyStatus, "active"), tone: "ok" },
                      { label: "Pending", count: bucketCount(companyStatus, "pending"), tone: "warn" },
                      { label: "Suspended", count: bucketCount(companyStatus, "suspended"), tone: "bad" },
                      { label: "Archived", count: bucketCount(companyStatus, "archived"), tone: "neutral" },
                    ]
                  : undefined
              }
              href="/companies"
              info="Root organisations only; team-member logins are listed under their company."
            />
          ) : null}
          {mayManageStudents ? (
            <SummaryCard
              label="Moved students"
              value={students ? formatCount(students.total) : "—"}
              countUpTo={students?.total}
              hint={
                students
                  ? `${formatCount(students.visible)} visible · ${formatCount(students.hidden)} hidden`
                  : "Summary unavailable"
              }
              segments={
                students
                  ? [
                      { label: "Visible", count: students.visible, tone: "ok" },
                      { label: "Hidden", count: students.hidden, tone: "warn" },
                    ]
                  : undefined
              }
              href="/students"
              info="Hidden moved students are not matched to jobs and not shown to companies."
            />
          ) : null}
          {summary ? (
            <>
              <SummaryCard
                label="Applies"
                value={formatCount(summary.volume.applications.applied)}
                countUpTo={summary.volume.applications.applied}
                hint={`All-time · ${formatCount(summary.volume.applications.total)} posting decisions in all`}
                info="Applies only; skips are counted in posting decisions."
              />
              <SummaryCard
                label="Contact unlocks"
                value={formatCount(summary.volume.unlocks.issued)}
                countUpTo={summary.volume.unlocks.issued}
                hint={`All-time · ${formatCount(summary.volume.resumes.total)} resumes generated`}
                info="Contacts issued (granted + revealed); denied unlocks are excluded."
              />
            </>
          ) : null}
        </SummaryStrip>
      </section>

      {/* ---- charts row 1 ------------------------------------------------ */}
      <div className="dash-grid">
        <section className="panel dash-panel dash-col-7" aria-labelledby="activity-heading">
          <div className="panel__head">
            <h2 className="panel__title" id="activity-heading">
              Event activity
            </h2>
            <p className="panel__sub">
              Events per UTC day in the selected {metrics?.window_days ?? windowDays}-day window.
              {metrics ? ` ${formatCount(metrics.by_day.reduce((n, d) => n + d.count, 0))} events in total.` : ""}
            </p>
          </div>
          {metrics ? (
            <ColumnChart points={activity} seriesName="Events" unit="events" />
          ) : (
            <p className="empty">
              {mayReadEvents ? "Metrics are unavailable right now." : "Event access is not included for your role."}
            </p>
          )}
        </section>

        <section className="panel dash-panel dash-col-5" aria-labelledby="funnel-heading">
          <div className="panel__head">
            <h2 className="panel__title" id="funnel-heading">
              Hiring funnel
            </h2>
            <p className="panel__sub">
              Distinct subjects per stage. Values below the floor of {metrics?.k_anon_floor ?? 5} are withheld, never shown as zero.
            </p>
          </div>
          {metrics && funnelBars.length > 0 ? (
            <HorizontalBars items={funnelBars} label="Hiring funnel stages" />
          ) : (
            <p className="empty">
              {mayReadEvents ? "No funnel activity in this window." : "Funnel access needs read events."}
            </p>
          )}
          {metrics ? (
            <details className="chart-table">
              <summary><Icon name={ACTION_ICON.disclosure} className="disclosure__caret" />Stage events</summary>
              <div className="tablewrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Stage</th>
                      <th scope="col">Events</th>
                      <th scope="col">Distinct subjects</th>
                    </tr>
                  </thead>
                  <tbody>
                    {metrics.funnel.map((stage) => {
                      const d = formatSuppressible(stage.distinct_subjects, stage.suppressed, metrics.k_anon_floor);
                      return (
                        <tr key={stage.event_name}>
                          <td>{FUNNEL_LABELS[stage.event_name] ?? humanizeEventName(stage.event_name)}</td>
                          <td className="ui-num">{formatCount(stage.count)}</td>
                          <td className={`ui-num${d.isSuppressed ? " is-suppressed" : ""}`} title={d.hint}>{d.text}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </details>
          ) : null}
        </section>

        {/* ---- AI spend & reliability ---------------------------------- */}
        <section className="panel dash-panel dash-col-7" aria-labelledby="ai-chart-heading">
          <div className="panel__head">
            <h2 className="panel__title" id="ai-chart-heading">
              AI spend &amp; reliability
            </h2>
            <p className="panel__sub">
              {aiBasis ? aiBasis.headline : "Spend accrues from the running totals table; not a lifetime figure."}
            </p>
          </div>
          {ai && aiBasis ? (
            <>
              <SummaryStrip label="AI spend summary">
                <SummaryCard
                  label={aiBasis.kind === "nothing_accrued" ? "Recorded spend" : "Total spend"}
                  value={aiBasis.kind === "nothing_accrued" ? "Nothing accrued yet" : formatExactRupees(ai.total_cost_inr)}
                  hint={`${formatCount(ai.total_calls)} calls · ${formatCount(ai.real_calls)} real`}
                  info="Spend since the accrual start date; not backfilled and never a lifetime total."
                />
                <SummaryCard
                  label="Cost per completed profile"
                  value={perProfile?.kind === "measured" ? perProfile.view.averageText : "Not measured yet"}
                  hint={perProfile?.kind === "measured" ? perProfile.view.windowLabel : "Profiling spend and finished profiles must share a window"}
                  info="Profiling spend only; excludes resume rendering and other AI tasks. Includes abandoned interviews."
                />
              </SummaryStrip>
              {providerBars.length > 0 ? (
                <div className="dash-escalation">
                  <h3 className="panel__section-title">Spend by provider</h3>
                  <HorizontalBars items={providerBars} label="AI spend by provider" />
                </div>
              ) : null}
              {taskBars.length > 0 ? (
                <details className="chart-table">
                  <summary><Icon name={ACTION_ICON.disclosure} className="disclosure__caret" />Spend by task type</summary>
                  <div style={{ marginTop: "var(--space-3)" }}>
                    <HorizontalBars items={taskBars} label="AI spend by task type" />
                  </div>
                </details>
              ) : null}
              <div className="dash-escalation">
                <h3 className="panel__section-title">Cap breaches in the window</h3>
                <HorizontalBars
                  items={breachBars}
                  label="Cap breaches by reason"
                  emptyMessage="No cap breaches recorded in this window."
                />
              </div>
            </>
          ) : (
            <p className="empty">
              {mayReadEntities
                ? "AI spend and cap-breach reasons are unavailable right now."
                : "AI spend needs read access to platform entities."}
            </p>
          )}
        </section>

        {/* ---- composition --------------------------------------------- */}
        <section className="panel dash-panel dash-col-5" aria-labelledby="composition-heading">
          <div className="panel__head">
            <h2 className="panel__title" id="composition-heading">
              Platform composition
            </h2>
            <p className="panel__sub">Live table state, all-time. Each segment links to its directory view.</p>
          </div>
          {candidates ? (
            <CompositionBar
              label="Candidates by status"
              segments={[
                { key: "active", label: "Active", count: bucketCount(candidateStatus, "active"), tone: "ok", href: "/candidates?status=active" },
                { key: "pending", label: "Pending", count: bucketCount(candidateStatus, "pending"), tone: "warn", href: "/candidates?status=pending" },
                { key: "suspended", label: "Suspended", count: bucketCount(candidateStatus, "suspended"), tone: "bad", href: "/candidates?status=suspended" },
              ]}
            />
          ) : null}
          {companies ? (
            <CompositionBar
              label="Companies by verification"
              segments={[
                { key: "verified", label: "Verified", count: bucketCount(companyVerification, "verified"), tone: "ok", href: "/companies?verification=verified" },
                { key: "pending", label: "Verification pending", count: bucketCount(companyVerification, "pending"), tone: "warn", href: "/companies?verification=pending" },
                { key: "rejected", label: "Rejected", count: bucketCount(companyVerification, "rejected"), tone: "bad", href: "/companies?verification=rejected" },
                { key: "suspended", label: "Verification suspended", count: bucketCount(companyVerification, "suspended"), tone: "muted", href: "/companies?verification=suspended" },
              ]}
            />
          ) : null}
          {summary ? (
            <CompositionBar
              label="Postings by status"
              segments={summary.volume.job_postings.by_status.slice(0, 5).map((b, i) => ({
                key: b.key,
                label: b.key.replace(/_/g, " "),
                count: b.count,
                tone: (["ok", "brand", "warn", "muted", "bad"] as const)[i % 5],
              }))}
            />
          ) : null}
          {!candidates && !companies && !summary ? (
            <p className="empty">Composition needs a directory summary read.</p>
          ) : null}
        </section>

        {/* ---- events by actor + operations ----------------------------- */}
        <section className="panel dash-panel dash-col-7" aria-labelledby="actors-heading">
          <div className="panel__head">
            <h2 className="panel__title" id="actors-heading">
              Events by actor
            </h2>
            <p className="panel__sub">Who produced the events in this window. Open the event log from the sidebar.</p>
          </div>
          {mayReadEvents && metrics && metrics.by_actor_type.length > 0 ? (
            <HorizontalBars
              label="Events by actor type"
              items={metrics.by_actor_type.map((b) => ({
                key: b.key,
                label: b.key.replace(/_/g, " "),
                value: b.count,
                tone: "brand",
              }))}
            />
          ) : (
            <p className="empty">
              {mayReadEvents ? "No actor activity in this window." : "Activity views are hidden for your role."}
            </p>
          )}
        </section>

        <section className="panel dash-panel dash-col-5" aria-labelledby="ops-heading">
          <div className="panel__head">
            <h2 className="panel__title" id="ops-heading">
              Workforce operations
            </h2>
            <p className="panel__sub">Screens that watch the worker base — counts live on those screens.</p>
          </div>
          {mayReadEntities ? (
            <ul className="dash-ops-list">
              <li>
                <Link className="dash-ops-card" href="/alerts">
                  <span><strong>AI alerts</strong><span>Fallback posture and spend-cap trips</span></span>
                  <Icon name="warning-octagon" />
                </Link>
              </li>
              <li>
                <Link className="dash-ops-card" href="/funnel">
                  <span><strong>Onboarding funnel</strong><span>Where workers drop out of onboarding</span></span>
                  <Icon name="funnel" />
                </Link>
              </li>
              <li>
                <Link className="dash-ops-card" href="/empty-feed">
                  <span><strong>Empty feed</strong><span>Workers with nothing to apply to</span></span>
                  <Icon name="funnel-x" />
                </Link>
              </li>
              <li>
                <Link className="dash-ops-card" href="/feedback">
                  <span><strong>Worker feedback</strong><span>What workers typed into the app</span></span>
                  <Icon name="chat-centered-text" />
                </Link>
              </li>
            </ul>
          ) : (
            <p className="empty">Workforce operations need read access to platform entities.</p>
          )}
        </section>
      </div>

      {/* ---- full detail, still one click away --------------------------- */}
      <details className="dash-more">
        <summary>
          <Icon name={ACTION_ICON.disclosure} className="disclosure__caret" />
          More detail — full Volume, AI spend and funnel tables
        </summary>
        <div className="dash-escalation" style={{ marginTop: "var(--space-4)" }}>
          {mayReadEntities ? (
            summary ? (
              <>
                <AiSpendPanel cost={summary.ai_cost} />
                <VolumePanel volume={summary.volume} />
              </>
            ) : (
              <section className="panel" aria-labelledby="summary-error-heading">
                <div className="state state--error">
                  <h3 className="state__title" id="summary-error-heading">
                    AI spend and volume could not be loaded
                  </h3>
                  <p className="state__body">
                    The dashboard summary read failed, so those two sections are MISSING rather than
                    empty — do not read their absence as zero spend or zero volume.
                  </p>
                  <div className="state__actions">
                    <Link className="btn btn--ghost" href={retryHref}>
                      <Icon name={ACTION_ICON.retry} />
                      Retry
                    </Link>
                  </div>
                </div>
              </section>
            )
          ) : null}
          {health?.health ? (
            <section className="panel">
              <p className="field__help">
                Environment <strong>{health.health.environment}</strong>
                {health.health.build ? <> · build <code className="code">{health.health.build}</code></> : null} ·
                checked <time dateTime={health.health.timestamp}>{formatDate(health.health.timestamp)}</time>. Health
                state: <strong>{health.state}</strong>.
              </p>
            </section>
          ) : null}
        </div>
      </details>
    </div>
  );
}

function AttentionRow({ item }: { item: AttentionItem }) {
  return (
    <li className={`attention__item attention__item--${item.tone}`}>
      <div className="attention__text">
        <p className="attention__title">{item.title}</p>
        <p className="attention__body">{item.body}</p>
      </div>
      {item.href ? (
        <Link className="btn btn--ghost btn--sm attention__action" href={item.href}>
          {item.linkIcon ? <Icon name={item.linkIcon} /> : null}
          {item.linkLabel}
        </Link>
      ) : null}
    </li>
  );
}
