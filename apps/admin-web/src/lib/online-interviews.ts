import "server-only";
import { z } from "zod";
import { adminFetch } from "./admin-http";

/**
 * #3227 — an admin sets, moves or cancels a Campus-student applicant's online interview for ANY
 * company. Mirrors `apps/api/src/admin/online-interviews/admin-online-interviews.controller.ts`.
 *
 * A `404` is the neutral answer while `ONLINE_INTERVIEWS_ROLLOUT` is off for the owner company (or
 * the posting is not a company posting): the control hides, never an error.
 */

export const onlineInterviewSchema = z.object({
  id: z.string(),
  status: z.enum(["scheduled", "cancelled"]),
  interview_at: z.string(),
  duration_minutes: z.number(),
  meeting_url: z.string().nullable(),
  scheduled_by: z.enum(["company", "admin"]),
  recording_status: z
    .enum(["not_started", "live", "ended", "processing", "available", "not_recorded", "failed"])
    .nullable(),
  recording_url: z.string().nullable(),
});
export type OnlineInterview = z.infer<typeof onlineInterviewSchema>;

const interviewResponseSchema = z.object({ interview: onlineInterviewSchema.nullable() });
const scheduledResponseSchema = z.object({ interview: onlineInterviewSchema });

function interviewPath(jobId: string, workerId: string): string {
  return `/admin/online-interviews/jobs/${encodeURIComponent(jobId)}/applicants/${encodeURIComponent(workerId)}`;
}

export function getOnlineInterview(
  jobId: string,
  workerId: string,
): Promise<{ interview: OnlineInterview | null }> {
  return adminFetch(interviewPath(jobId, workerId), { schema: interviewResponseSchema });
}

export function scheduleOnlineInterview(input: {
  jobId: string;
  workerId: string;
  interviewAt: string;
  durationMinutes?: number;
}): Promise<{ interview: OnlineInterview }> {
  return adminFetch(interviewPath(input.jobId, input.workerId), {
    method: "PUT",
    body: {
      interview_at: input.interviewAt,
      ...(input.durationMinutes !== undefined
        ? { duration_minutes: input.durationMinutes }
        : {}),
    },
    schema: scheduledResponseSchema,
  });
}

export function cancelOnlineInterview(
  jobId: string,
  workerId: string,
): Promise<{ interview: OnlineInterview }> {
  return adminFetch(interviewPath(jobId, workerId), {
    method: "DELETE",
    schema: scheduledResponseSchema,
  });
}
