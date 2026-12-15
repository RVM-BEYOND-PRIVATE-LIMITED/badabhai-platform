import { describe, expect, it } from "vitest";
import { healthChecksSchema, healthGroups, platformHealthSchema } from "./health";

const CHECKS = {
  database: "up",
  redis: "up",
  deletion_sweep: "up",
  candidate_index: "up",
  ai_service: "up",
  ai_posture: "real",
  ai_tasks: [
    { task_type: "profile_extraction", total_calls: 10, real_calls: 8, fallback_calls: 2, fallback_share: 0.2, breaching: false },
  ],
  ai_tasks_window_hours: 24,
  storage_config: {
    supabase: "configured",
    buckets: { resumes: true },
    resume_render_enabled: true,
    armed_without_credentials: false,
  },
};

describe("health contract", () => {
  it("parses the real nested /health checks (the old record<string,string> schema rejected them)", () => {
    const parsed = platformHealthSchema.parse({
      status: "ok",
      service: "api",
      environment: "production",
      build: "abc1234",
      timestamp: "2026-12-15T00:00:00.000Z",
      checks: CHECKS,
    });
    expect(parsed.checks.storage_config.buckets.resumes).toBe(true);
    expect(parsed.checks.ai_tasks).toHaveLength(1);
    expect(parsed.checks.ai_tasks_window_hours).toBe(24);
  });

  it("keeps future additive fields without failing the whole probe", () => {
    const parsed = healthChecksSchema.parse({ ...CHECKS, future_check: "up" });
    expect(parsed.database).toBe("up");
  });

  it("groups checks and marks a deployed storage misconfiguration as bad", () => {
    const parsed = healthChecksSchema.parse({
      ...CHECKS,
      storage_config: { ...CHECKS.storage_config, supabase: "not_configured", armed_without_credentials: true },
    });
    const groups = healthGroups(parsed);
    const storage = groups.find((g) => g.id === "storage")?.rows[0];
    expect(storage?.value).toBe("misconfigured");
    expect(storage?.tone).toBe("bad");
    expect(groups.find((g) => g.id === "core")?.rows).toHaveLength(2);
  });

  it("flags a breach-threshold task as bad", () => {
    const parsed = healthChecksSchema.parse({
      ...CHECKS,
      ai_tasks: [{ ...CHECKS.ai_tasks[0], breaching: true, fallback_share: 0.5 }],
    });
    const aiRows = healthGroups(parsed).find((g) => g.id === "ai")?.rows ?? [];
    expect(aiRows.find((r) => r.key === "ai_task_profile_extraction")?.tone).toBe("bad");
  });
});
