import "server-only";
import { z } from "zod";
import { adminFetch } from "./admin-http";

/** Windowed marketplace cards + IST-day series for the Dashboard (`GET /admin/dashboard/overview`). */

const countBucket = z.object({ key: z.string(), count: z.number() });
const seriesPoint = z.object({
  day: z.string(),
  new_candidates: z.number(),
  new_companies: z.number(),
  postings_published: z.number(),
  applications_applied: z.number(),
  unlocks_issued: z.number(),
});

export const dashboardOverviewSchema = z.object({
  generated_at: z.string(),
  window_days: z.number(),
  comparison_days: z.number(),
  candidates: z.object({
    total: z.number(),
    new_in_window: z.number(),
    previous_new: z.number(),
    by_status: z.array(countBucket),
  }),
  companies: z.object({
    total: z.number(),
    new_in_window: z.number(),
    previous_new: z.number(),
    by_kind: z.array(countBucket),
    by_status: z.array(countBucket),
    by_verification: z.array(countBucket),
  }),
  activity: z.object({
    applications_applied: z.number(),
    previous_applications_applied: z.number(),
    unlocks_issued: z.number(),
    previous_unlocks_issued: z.number(),
    postings_published: z.number(),
    previous_postings_published: z.number(),
    postings_open: z.number(),
    postings_total: z.number(),
  }),
  series: z.array(seriesPoint),
});
export type DashboardOverview = z.infer<typeof dashboardOverviewSchema>;
export type DashboardSeriesPoint = z.infer<typeof seriesPoint>;

export function getDashboardOverview(windowDays: number): Promise<DashboardOverview> {
  return adminFetch(`/admin/dashboard/overview?windowDays=${windowDays}`, {
    schema: dashboardOverviewSchema,
  });
}
