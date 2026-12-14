import "server-only";
import { z } from "zod";
import { payerFetch } from "./payer-http";

/**
 * #3227 — a company's online interview (Google Meet) with a Campus-student applicant. Mirrors
 * `apps/api/src/online-interviews/*` and the contract in `docs/api/payer-agency-api-reference.md`.
 *
 * Behind `ONLINE_INTERVIEWS_ROLLOUT` per company: while it is off every method answers a neutral
 * `404`, which the UI reads as "hide the control" (never an error). The Meet link is created by
 * the server; the client never names one.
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

export function getOnlineInterview(
  jobId: string,
  workerId: string,
): Promise<{ interview: OnlineInterview | null }> {
  const path = `/payer/reach/jobs/${encodeURIComponent(jobId)}/applicants/${encodeURIComponent(workerId)}/online-interview`;
  return payerFetch(path, { schema: interviewResponseSchema });
}

export function scheduleOnlineInterview(input: {
  jobId: string;
  workerId: string;
  interviewAt: string;
  durationMinutes?: number;
}): Promise<{ interview: OnlineInterview }> {
  const path = `/payer/reach/jobs/${encodeURIComponent(input.jobId)}/applicants/${encodeURIComponent(input.workerId)}/online-interview`;
  return payerFetch(path, {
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
  const path = `/payer/reach/jobs/${encodeURIComponent(jobId)}/applicants/${encodeURIComponent(workerId)}/online-interview`;
  return payerFetch(path, {
    method: "DELETE",
    schema: scheduledResponseSchema,
  });
}
