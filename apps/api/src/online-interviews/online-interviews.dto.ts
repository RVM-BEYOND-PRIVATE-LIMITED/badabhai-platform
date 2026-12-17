import { z } from "zod";

/** How far ahead an interview may be set (no interview a quarter away: a likely typo). */
export const MAX_DAYS_AHEAD = 90;

/** `:jobId` (a company posting) and `:workerId` (the applicant). */
export const OnlineInterviewParamsSchema = z.strictObject({
  jobId: z.string().uuid(),
  workerId: z.string().uuid(),
});
export type OnlineInterviewParamsDto = z.infer<typeof OnlineInterviewParamsSchema>;

/**
 * `PUT …/online-interview` (#3227): set or move the applicant's online interview. STRICT.
 *  - `interview_at`: an ISO time WITH its offset, in the future and at most {@link MAX_DAYS_AHEAD}
 *    days ahead (the Campus form sends `2026-12-15T11:30:00+05:30`).
 *  - `duration_minutes`: optional, 15–180; 45 when left out (the Campus default).
 * There is no meeting-link field: BadaBhai always makes the Google Meet link itself.
 */
export const ScheduleOnlineInterviewSchema = z
  .strictObject({
    interview_at: z.string().datetime({ offset: true }),
    duration_minutes: z.number().int().min(15).max(180).optional(),
  })
  .superRefine((body, ctx) => {
    const at = Date.parse(body.interview_at);
    const now = Date.now();
    if (at <= now) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["interview_at"],
        message: "must be in the future",
      });
    } else if (at > now + MAX_DAYS_AHEAD * 24 * 60 * 60 * 1000) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["interview_at"],
        message: `must be within ${MAX_DAYS_AHEAD} days`,
      });
    }
  });
export type ScheduleOnlineInterviewDto = z.infer<typeof ScheduleOnlineInterviewSchema>;

/** `:applicationId` for the worker's own application (#3231). */
export const WorkerOnlineInterviewParamsSchema = z.strictObject({
  applicationId: z.string().uuid(),
});
export type WorkerOnlineInterviewParamsDto = z.infer<typeof WorkerOnlineInterviewParamsSchema>;
