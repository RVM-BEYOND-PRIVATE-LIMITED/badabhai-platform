import { ACTION_ICON, type CanonicalIconName } from "@badabhai/icons";
import type { HealthResult } from "../../lib/health";

/**
 * "What needs an operator right now?" — derived from the reads the dashboard already makes.
 *
 * The health input is the typed probe result from `lib/health.ts`, so nested checks and a
 * degraded 503 body are both read instead of being mistaken for "unreachable".
 */

export type AttentionTone = "critical" | "warning" | "info";

export interface AttentionItem {
  id: string;
  tone: AttentionTone;
  title: string;
  body: string;
  href?: string;
  linkLabel?: string;
  /** The action's glyph, from the product-wide mapping — present whenever `href` is. */
  linkIcon?: CanonicalIconName;
}

export interface AttentionInput {
  metrics: {
    /** One bucket per breach EVENT NAME — the key is the name `/events` filters by. */
    breaches: { key: string; count: number }[];
    by_event_name: { key: string; count: number }[];
    window_days: number;
  } | null;
  /** Null when the health read was not attempted; `unreachable` when it failed. */
  health: HealthResult | null;
  /** Payload-level reasons behind AI spend cap breaches, when the summary read carried them. */
  breachReasons?: { reason: string; count: number }[];
  mayReadEvents: boolean;
  mayReadFeedback: boolean;
  metricsFailed: boolean;
}

const BUCKET_LABELS: Record<string, string> = {
  ai_service: "AI service",
  deletion_sweep: "deletion sweep",
  candidate_index: "candidate index",
  database: "database",
  redis: "redis",
};

export function buildAdminAttention(input: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = [];
  const health = input.health?.health ?? null;

  // 1. Hard dependencies and clocks / AI reachability.
  if (health) {
    const critical = (
      [
        ["database", health.checks.database],
        ["redis", health.checks.redis],
      ] as const
    )
      .filter(([, value]) => value.toLowerCase() === "down")
      .map(([name]) => BUCKET_LABELS[name] ?? name);
    if (health.checks.storage_config.armed_without_credentials) critical.push("storage credentials");
    if (critical.length > 0) {
      items.push({
        id: "health-down",
        tone: "critical",
        title: `${critical.length === 1 ? "A dependency is" : `${critical.length} dependencies are`} down`,
        body: `${critical.join(", ")} — platform paths that rely on ${critical.length === 1 ? "it" : "them"} will be failing.`,
        href: "/system",
        linkLabel: "View system health",
        linkIcon: "gauge",
      });
    }

    const degraded = (
      [
        ["deletion_sweep", health.checks.deletion_sweep],
        ["candidate_index", health.checks.candidate_index],
        ["ai_service", health.checks.ai_service],
      ] as const
    )
      .filter(([, value]) => value.toLowerCase() === "down")
      .map(([name]) => BUCKET_LABELS[name] ?? name);
    if (degraded.length > 0) {
      items.push({
        id: "health-degraded",
        tone: "warning",
        title: `${degraded.length === 1 ? "A background check is" : `${degraded.length} background checks are`} down`,
        body: `${degraded.join(", ")} — serving paths may continue, but ${degraded.length === 1 ? "that clock or provider is" : "those clocks or providers are"} not doing their job.`,
        href: "/system",
        linkLabel: "View system health",
        linkIcon: "gauge",
      });
    }
  }

  // 2. Spend/rate caps that actually tripped in the window.
  const tripped = (input.metrics?.breaches ?? []).filter((b) => b.count > 0);
  const breachTotal = tripped.reduce((sum, b) => sum + b.count, 0);
  if (breachTotal > 0) {
    const only = tripped.length === 1 ? tripped[0]! : null;
    const reasons = (input.breachReasons ?? [])
      .filter((r) => r.count > 0)
      .sort((a, b) => b.count - a.count)
      .slice(0, 3);
    const reasonText =
      reasons.length > 0
        ? ` Top reasons: ${reasons.map((r) => `${r.reason.replace(/^ai_spend_cap_/, "").replace(/_/g, " ")} (${r.count})`).join(", ")}.`
        : "";
    items.push({
      id: "breaches",
      tone: "warning",
      title: `${breachTotal} cap ${breachTotal === 1 ? "breach" : "breaches"} in the last ${input.metrics?.window_days ?? "—"} days`,
      body: `A spend or rate ceiling was hit.${reasonText}${reasons.length > 0 ? "" : " Check which caps tripped before raising one."}`,
      ...(only
        ? {
            href: `/events?eventName=${encodeURIComponent(only.key)}`,
            linkLabel: "View these breaches",
            linkIcon: ACTION_ICON.timeline,
          }
        : {}),
    });
  }

  // 3. A dependency that is UP but simulated.
  if (health) {
    const mocked: string[] = [];
    if (health.checks.ai_posture.toLowerCase() === "mock") mocked.push("AI");
    if (health.checks.ai_posture.toLowerCase() === "unknown") mocked.push("AI posture");
    if (mocked.length > 0) {
      items.push({
        id: "health-mock",
        tone: "info",
        title: `${mocked.join(", ")} ${mocked.length === 1 ? "is" : "are"} not running real calls`,
        body: `${mocked.join(", ")} — up, but not exercising the real provider in ${health.environment}.`,
        href: "/system",
        linkLabel: "View system health",
        linkIcon: "gauge",
      });
    }
    const breachingTasks = health.checks.ai_tasks.filter((t) => t.breaching);
    if (breachingTasks.length > 0) {
      items.push({
        id: "health-ai-fallback",
        tone: "warning",
        title: `${breachingTasks.length} AI ${breachingTasks.length === 1 ? "task is" : "tasks are"} falling back`,
        body: `${breachingTasks.map((t) => t.task_type.replace(/_/g, " ")).join(", ")} exceeded the fallback threshold in the last ${health.checks.ai_tasks_window_hours} hours.`,
        href: "/system",
        linkLabel: "View system health",
        linkIcon: "gauge",
      });
    }
  }

  // 4. The console itself is partly blind.
  const unreachable = input.health === null || input.health.state === "unreachable";
  if (unreachable) {
    items.push({
      id: "health-unreachable",
      tone: "warning",
      title: "The health probe is unreachable",
      body: "Dependency status is unknown — this is a gap in what this page can tell you, not an all-clear.",
    });
  }
  if (input.mayReadEvents && input.metricsFailed) {
    items.push({
      id: "events-unreachable",
      tone: "warning",
      title: "The events spine did not answer",
      body: "Activity figures below are incomplete or missing. Retry before drawing conclusions from them.",
    });
  }

  // 5. Worker feedback nobody has opened.
  const eventCount = (name: string) =>
    (input.metrics?.by_event_name ?? []).find((b) => b.key === name)?.count ?? 0;
  const arrived = eventCount("feedback.submitted");
  if (input.mayReadFeedback && arrived > 0 && eventCount("admin.feedback_viewed") === 0) {
    items.push({
      id: "feedback-unread",
      tone: "info",
      title: `${arrived} worker ${arrived === 1 ? "message" : "messages"} waiting`,
      body: `${arrived === 1 ? "A worker" : "Workers"} wrote in over the last ${input.metrics?.window_days ?? "—"} days, and the spine records nobody opening the feedback screen since.`,
      href: "/feedback",
      linkLabel: "Read feedback",
      linkIcon: "chat-centered-text",
    });
  }

  return items;
}
