import Link from "next/link";
import { redirect } from "next/navigation";
import { requireSession } from "../../lib/auth";
import { isAssignedScope } from "../../lib/auth/scope";
import { ROLE_LABELS, can } from "../../lib/auth/capabilities";
import { getHealth, getMetrics } from "../../lib/events";
import type { HealthResult } from "../../lib/health";
import { getDashboardSummary } from "../../lib/dashboard";
import { getDashboardOverview, type DashboardOverview } from "../../lib/dashboard-overview";
import {
  getCandidatesSummary,
  getCompaniesSummary,
  getStudentsSummary,
  type CandidatesSummary,
  type CompaniesSummary,
  type StudentsSummary,
} from "../../lib/directory-summary";
import { DashboardView } from "../../components/dashboard-view";
import { AiSpendPanel } from "../../components/ai-spend-panel";
import { VolumePanel } from "../../components/volume-panel";
import { ACTION_ICON, Icon } from "@badabhai/icons";

export const dynamic = "force-dynamic";
export const metadata = { title: "Dashboard" };

const WINDOWS = [7, 30, 90] as const;
type WindowDays = (typeof WINDOWS)[number];
const DEFAULT_WINDOW: WindowDays = 30;

function parseWindow(raw: string | string[] | undefined): WindowDays {
  const n = Number(Array.isArray(raw) ? raw[0] : raw);
  return (WINDOWS as readonly number[]).includes(n) ? (n as WindowDays) : DEFAULT_WINDOW;
}

/**
 * Dashboard — the command centre.
 *
 * The server component performs the initial parallel reads (metrics, health, overview, directory
 * summaries, AI/volume summary) and hands plain data to the client `DashboardView`. Window
 * switches then fetch the same aggregates from the same-origin `/dashboard/data` BFF and update
 * only the windowed widgets, keeping the URL shareable and the layout stable. The full Volume and
 * AI-spend panels stay under "More detail" as server-rendered children.
 */
export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requireSession();
  // #3242 / ADR-0075 — an assigned Campus Job Admin has no global dashboard. Their scoped home
  // is the Companies list (or its clear no-assignments state until Campus sends a snapshot).
  if (isAssignedScope(session)) redirect("/companies");
  const caps = {
    readEvents: can(session.capabilities, "read_events"),
    readEntities: can(session.capabilities, "read_entities"),
    readCandidates: can(session.capabilities, "read_candidates"),
    manageStudents: can(session.capabilities, "manage_student_visibility"),
    readFeedback: can(session.capabilities, "read_identity"),
  };
  const roleLabel = ROLE_LABELS[session.role];

  const sp = await searchParams;
  const deniedParam = sp.denied;
  const denied = Array.isArray(deniedParam) ? deniedParam[0] : deniedParam;
  const windowDays = parseWindow(sp.window);
  const retryHref = (() => {
    const q = new URLSearchParams();
    if (windowDays !== DEFAULT_WINDOW) q.set("window", String(windowDays));
    if (denied) q.set("denied", denied);
    const qs = q.toString();
    return qs ? `/?${qs}` : "/";
  })();

  const [metricsRes, healthRes, summaryRes, overviewRes, companiesRes, candidatesRes, studentsRes] =
    await Promise.allSettled([
      caps.readEvents ? getMetrics(windowDays) : Promise.reject(new Error("no capability")),
      getHealth(),
      caps.readEntities
        ? getDashboardSummary(windowDays)
        : Promise.reject(new Error("no capability")),
      caps.readEntities
        ? Promise.resolve().then(() => getDashboardOverview(windowDays))
        : Promise.reject(new Error("no capability")),
      caps.readEntities
        ? Promise.resolve()
            .then(getCompaniesSummary)
            .catch(() => null)
        : Promise.reject(new Error("no capability")),
      caps.readCandidates
        ? Promise.resolve()
            .then(getCandidatesSummary)
            .catch(() => null)
        : Promise.reject(new Error("no capability")),
      caps.manageStudents
        ? Promise.resolve()
            .then(getStudentsSummary)
            .catch(() => null)
        : Promise.reject(new Error("no capability")),
    ]);

  const metrics = metricsRes.status === "fulfilled" ? metricsRes.value : null;
  const health: HealthResult | null = healthRes.status === "fulfilled" ? healthRes.value : null;
  const summary = summaryRes.status === "fulfilled" ? summaryRes.value : null;
  const overview = overviewRes.status === "fulfilled" ? overviewRes.value : null;
  const companies =
    companiesRes.status === "fulfilled" ? (companiesRes.value as CompaniesSummary | null) : null;
  const candidates =
    candidatesRes.status === "fulfilled" ? (candidatesRes.value as CandidatesSummary | null) : null;
  const students =
    studentsRes.status === "fulfilled" ? (studentsRes.value as StudentsSummary | null) : null;

  return (
    <DashboardView
      initialWindow={windowDays}
      initialOverview={overview as DashboardOverview | null}
      initialMetrics={metrics}
      initialSummary={summary}
      health={health}
      companies={companies}
      candidates={candidates}
      students={students}
      denied={denied}
      caps={caps}
      roleLabel={roleLabel}
    >
      <details className="dash-more">
        <summary>
          <Icon name={ACTION_ICON.disclosure} className="disclosure__caret" />
          More detail — full Volume, AI spend and definitions
        </summary>
        <div className="dash-escalation" style={{ marginTop: "var(--space-4)" }}>
          {caps.readEntities ? (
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
        </div>
      </details>
    </DashboardView>
  );
}
