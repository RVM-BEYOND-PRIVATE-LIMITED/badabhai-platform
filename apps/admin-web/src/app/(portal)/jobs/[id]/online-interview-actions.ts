"use server";

import { z } from "zod";
import { isAdminRequestError } from "../../../../lib/admin-http";
import {
  cancelOnlineInterview,
  getOnlineInterview,
  scheduleOnlineInterview,
  type OnlineInterview,
} from "../../../../lib/online-interviews";

/**
 * #3227 — admin Server Actions for a Campus-student applicant's online interview, for any
 * company (`manage_postings`, enforced by the API on the bearer session). `hidden` is the neutral
 * `404` while the rollout is off for the owner company (or the posting is not a company posting).
 */
export type AdminOnlineInterviewResult =
  | { ok: true; interview: OnlineInterview | null }
  | { ok: false; kind: "hidden" }
  | { ok: false; kind: "not_campus" }
  | { ok: false; kind: "no_email" }
  | { ok: false; kind: "meet_unavailable" }
  | { ok: false; kind: "invalid"; message: string }
  | { ok: false; kind: "error"; message: string };

const uuid = z.string().uuid();

function invalidIds(): AdminOnlineInterviewResult {
  return { ok: false, kind: "error", message: "Invalid request." };
}

function mapFailure(err: unknown): AdminOnlineInterviewResult {
  if (isAdminRequestError(err)) {
    if (err.status === 404) return { ok: false, kind: "hidden" };
    if (err.status === 409) {
      const code = err.body?.code;
      if (code === "ONLINE_INTERVIEW_NOT_CAMPUS_STUDENT") {
        return { ok: false, kind: "not_campus" };
      }
      if (code === "ONLINE_INTERVIEW_NO_STUDENT_EMAIL") {
        return { ok: false, kind: "no_email" };
      }
    }
    if (err.status === 503) return { ok: false, kind: "meet_unavailable" };
    if (err.status === 400) {
      return {
        ok: false,
        kind: "invalid",
        message: "Choose a time in the future, within the next 90 days.",
      };
    }
  }
  return {
    ok: false,
    kind: "error",
    message: "Couldn't reach the interview service. Please try again.",
  };
}

export async function getOnlineInterviewAction(input: {
  jobId: string;
  workerId: string;
}): Promise<AdminOnlineInterviewResult> {
  if (!uuid.safeParse(input.jobId).success || !uuid.safeParse(input.workerId).success) {
    return invalidIds();
  }
  try {
    return { ok: true, interview: (await getOnlineInterview(input.jobId, input.workerId)).interview };
  } catch (err) {
    return mapFailure(err);
  }
}

export async function scheduleOnlineInterviewAction(input: {
  jobId: string;
  workerId: string;
  interviewAt: string;
  durationMinutes?: number;
}): Promise<AdminOnlineInterviewResult> {
  if (
    !uuid.safeParse(input.jobId).success ||
    !uuid.safeParse(input.workerId).success ||
    typeof input.interviewAt !== "string"
  ) {
    return invalidIds();
  }
  const parsed = z
    .object({
      interviewAt: z.string().min(1),
      durationMinutes: z.number().int().min(15).max(180).optional(),
    })
    .safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      kind: "invalid",
      message: "Choose a time in the future, within the next 90 days.",
    };
  }
  try {
    const res = await scheduleOnlineInterview({
      jobId: input.jobId,
      workerId: input.workerId,
      interviewAt: parsed.data.interviewAt,
      ...(parsed.data.durationMinutes !== undefined
        ? { durationMinutes: parsed.data.durationMinutes }
        : {}),
    });
    return { ok: true, interview: res.interview };
  } catch (err) {
    return mapFailure(err);
  }
}

export async function cancelOnlineInterviewAction(input: {
  jobId: string;
  workerId: string;
}): Promise<AdminOnlineInterviewResult> {
  if (!uuid.safeParse(input.jobId).success || !uuid.safeParse(input.workerId).success) {
    return invalidIds();
  }
  try {
    return {
      ok: true,
      interview: (await cancelOnlineInterview(input.jobId, input.workerId)).interview,
    };
  } catch (err) {
    return mapFailure(err);
  }
}
