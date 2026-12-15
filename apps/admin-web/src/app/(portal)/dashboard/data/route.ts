import { currentSession } from "../../../../lib/auth";
import { can } from "../../../../lib/auth/capabilities";
import { isAdminForbidden, isAdminUnauthorized } from "../../../../lib/admin-http";
import { getDashboardSummary, type DashboardSummary } from "../../../../lib/dashboard";
import { getDashboardOverview, type DashboardOverview } from "../../../../lib/dashboard-overview";
import { getMetrics, type EventMetrics } from "../../../../lib/events";

/**
 * Same-origin BFF for the Dashboard's 7/30/90-day window switch. The browser never calls the
 * admin API directly; this route uses the httpOnly admin cookie server-side and returns only
 * windowed aggregates (no names, no ids). No-store on every answer.
 */
export const dynamic = "force-dynamic";

const WINDOWS = [7, 30, 90] as const;
type WindowDays = (typeof WINDOWS)[number];

export type DashboardDataResponse =
  | {
      ok: true;
      data: {
        windowDays: WindowDays;
        overview: DashboardOverview | null;
        metrics: EventMetrics | null;
        summary: DashboardSummary | null;
      };
    }
  | { ok: false; error: string };

function answer(status: number, body: DashboardDataResponse | { ok: false; error: string }): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export async function GET(request: Request): Promise<Response> {
  const session = await currentSession();
  if (!session) return answer(401, { ok: false, error: "Your session has ended. Sign in again." });

  const raw = new URL(request.url).searchParams.get("window");
  const windowDays = Number(raw ?? 30);
  if (!(WINDOWS as readonly number[]).includes(windowDays)) {
    return answer(400, { ok: false, error: "That reporting window is not offered." });
  }
  const days = windowDays as WindowDays;
  const mayReadEntities = can(session.capabilities, "read_entities");
  const mayReadEvents = can(session.capabilities, "read_events");

  const [overviewRes, metricsRes, summaryRes] = await Promise.allSettled([
    mayReadEntities
      ? getDashboardOverview(days)
      : Promise.reject(new Error("no capability")),
    mayReadEvents ? getMetrics(days) : Promise.reject(new Error("no capability")),
    mayReadEntities
      ? getDashboardSummary(days)
      : Promise.reject(new Error("no capability")),
  ]);
  for (const res of [overviewRes, metricsRes, summaryRes]) {
    if (res.status === "rejected") {
      if (isAdminUnauthorized(res.reason)) {
        return answer(401, { ok: false, error: "Your session has ended. Sign in again." });
      }
      if (isAdminForbidden(res.reason) && !mayReadEntities && !mayReadEvents) {
        return answer(403, { ok: false, error: "Your role cannot read dashboard data." });
      }
    }
  }
  return answer(200, {
    ok: true,
    data: {
      windowDays: days,
      overview: overviewRes.status === "fulfilled" ? overviewRes.value : null,
      metrics: metricsRes.status === "fulfilled" ? metricsRes.value : null,
      summary: summaryRes.status === "fulfilled" ? summaryRes.value : null,
    },
  });
}
