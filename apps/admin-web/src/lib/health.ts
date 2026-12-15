import "server-only";
import { z } from "zod";
import { adminServerConfig } from "./server-config";
import { healthTone } from "./format";

/**
 * The API readiness probe, parsed honestly.
 *
 * The API's `/health` payload is richer than a string map: `storage_config` is an object,
 * `ai_tasks` is an array and `ai_tasks_window_hours` is a number. Treating `checks` as
 * `Record<string, string>` rejected every real response, which is why the dashboard used to
 * claim the probe was unreachable on a healthy API.
 *
 * `/health` also deliberately answers HTTP 503 with the same structured body when a hard
 * dependency is down. We therefore read the response directly instead of going through
 * `adminFetch` (which throws on non-2xx), and we tell "degraded" apart from "unreachable".
 */

const dependencyStatus = z.string().min(1);

const aiTaskPostureSchema = z
  .object({
    task_type: z.string(),
    total_calls: z.number(),
    real_calls: z.number(),
    fallback_calls: z.number(),
    fallback_share: z.number(),
    breaching: z.boolean(),
  })
  .passthrough();

const storageConfigSchema = z
  .object({
    supabase: z.string(),
    buckets: z.record(z.string(), z.boolean()).default({}),
    resume_render_enabled: z.boolean().default(false),
    armed_without_credentials: z.boolean().default(false),
  })
  .passthrough();

export const healthChecksSchema = z
  .object({
    database: dependencyStatus,
    redis: dependencyStatus,
    deletion_sweep: dependencyStatus,
    candidate_index: dependencyStatus,
    ai_service: dependencyStatus,
    ai_posture: dependencyStatus,
    ai_tasks: z.array(aiTaskPostureSchema).default([]),
    ai_tasks_window_hours: z.number().default(24),
    storage_config: storageConfigSchema,
  })
  .passthrough();
export type HealthChecks = z.infer<typeof healthChecksSchema>;
export type AiTaskPosture = z.infer<typeof aiTaskPostureSchema>;

export const platformHealthSchema = z
  .object({
    status: z.string(),
    service: z.string(),
    environment: z.string(),
    build: z.string().optional(),
    timestamp: z.string(),
    checks: healthChecksSchema,
  })
  .passthrough();
export type PlatformHealth = z.infer<typeof platformHealthSchema>;

export type HealthState = "ok" | "degraded" | "unreachable";

export interface HealthResult {
  state: HealthState;
  /** Present for both an ok (200) and a degraded (503) structured response. */
  health: PlatformHealth | null;
  httpStatus: number | null;
}

const UNREACHABLE: HealthResult = { state: "unreachable", health: null, httpStatus: null };
const PROBE_TIMEOUT_MS = 10_000;

/** Read and parse `/health`, accepting both 200 and 503 structured bodies. Never throws. */
export async function getHealth(): Promise<HealthResult> {
  const { apiBaseUrl } = adminServerConfig();
  let res: Response;
  try {
    res = await fetch(`${apiBaseUrl}/health`, {
      headers: { accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
  } catch {
    return UNREACHABLE;
  }
  if (res.status !== 200 && res.status !== 503) return UNREACHABLE;
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return UNREACHABLE;
  }
  const parsed = platformHealthSchema.safeParse(json);
  if (!parsed.success) return UNREACHABLE;
  const degraded = res.status === 503 || parsed.data.status !== "ok";
  return {
    state: degraded ? "degraded" : "ok",
    health: parsed.data,
    httpStatus: res.status,
  };
}

export interface HealthCheckRow {
  key: string;
  label: string;
  tone: "ok" | "warn" | "bad";
  value: string;
  note?: string;
}

export interface HealthGroup {
  id: "core" | "clocks" | "ai" | "storage";
  title: string;
  rows: HealthCheckRow[];
}

function depRow(key: keyof HealthChecks, label: string, value: string): HealthCheckRow {
  return { key, label, value, tone: healthTone(value) };
}

/** Group the flat checks into the four questions an operator actually asks. */
export function healthGroups(checks: HealthChecks): HealthGroup[] {
  const storage = checks.storage_config;
  const storageValue = storage.armed_without_credentials
    ? "misconfigured"
    : storage.supabase === "configured"
      ? "configured"
      : "dormant";
  const bucketsOn = Object.entries(storage.buckets)
    .filter(([, v]) => v)
    .map(([k]) => k.replace(/_/g, " "));
  return [
    {
      id: "core",
      title: "Core readiness",
      rows: [
        depRow("database", "Database", checks.database),
        depRow("redis", "Redis", checks.redis),
      ],
    },
    {
      id: "clocks",
      title: "Background clocks",
      rows: [
        depRow("deletion_sweep", "Deletion sweep", checks.deletion_sweep),
        depRow("candidate_index", "Candidate index", checks.candidate_index),
      ],
    },
    {
      id: "ai",
      title: "AI",
      rows: [
        depRow("ai_service", "AI service", checks.ai_service),
        {
          key: "ai_posture",
          label: "AI posture",
          value: checks.ai_posture,
          tone: checks.ai_posture === "real" ? "ok" : checks.ai_posture === "mock" ? "warn" : "warn",
          note:
            checks.ai_posture === "real"
              ? "Config says real calls are enabled; provider key not exercised."
              : checks.ai_posture === "mock"
                ? "No answer from this API can come from a real LLM."
                : "Posture withheld by the AI service.",
        },
        ...(checks.ai_tasks.length > 0
          ? checks.ai_tasks.map<HealthCheckRow>((task) => ({
              key: `ai_task_${task.task_type}`,
              label: `Task · ${task.task_type.replace(/_/g, " ")}`,
              value: `${Math.round(task.fallback_share * 100)}% fallback`,
              tone: task.breaching ? "bad" : task.fallback_calls > 0 ? "warn" : "ok",
              note: `${task.real_calls} real · ${task.fallback_calls} fallback of ${task.total_calls} calls (last ${checks.ai_tasks_window_hours}h).`,
            }))
          : []),
      ],
    },
    {
      id: "storage",
      title: "Storage and documents",
      rows: [
        {
          key: "storage_config",
          label: "Supabase Storage",
          value: storageValue,
          tone:
            storageValue === "misconfigured" ? "bad" : storageValue === "configured" ? "ok" : "warn",
          note:
            storageValue === "misconfigured"
              ? "Storage consumers are armed but credentials are missing. Deployed boxes fail readiness."
              : storageValue === "dormant"
                ? "No storage consumer is armed on this environment."
                : `Buckets: ${bucketsOn.length > 0 ? bucketsOn.join(", ") : "none"}. Resume render ${storage.resume_render_enabled ? "on" : "off"}.`,
        },
      ],
    },
  ];
}
