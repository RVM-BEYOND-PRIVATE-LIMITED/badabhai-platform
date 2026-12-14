"use server";

import { z } from "zod";
import { requirePayer } from "../../../../../lib/auth";
import {
  cancelOnlineInterview,
  getOnlineInterview,
  scheduleOnlineInterview,
  type OnlineInterview,
} from "../../../../../lib/online-interviews";
import {
  isPayerBadRequest,
  isPayerStatus,
  PayerConflictError,
} from "../../../../../lib/payer-errors";
import { rethrowNavigation } from "../../../../../lib/navigation-signal";

/**
 * #3227 — Server Actions for a Campus-student applicant's online interview.
 *
 * The payer is the SERVER-HELD session (the same seam as every other applicant action); the
 * client names only the posting and the opaque worker id. `hidden` is the neutral `404` the API
 * answers while `ONLINE_INTERVIEWS_ROLLOUT` is off for the company (or the posting is not the
 * company's): the control disappears, never an error.
 */
export type OnlineInterviewResult =
  | { ok: true; interview: OnlineInterview | null }
  | { ok: false; kind: "hidden" }
  | { ok: false; kind: "not_campus" }
  | { ok: false; kind: "no_email" }
  | { ok: false; kind: "meet_unavailable" }
  | { ok: false; kind: "invalid"; message: string }
  | { ok: false; kind: "error"; message: string };

const uuid = z.string().uuid();

function invalidIds(): OnlineInterviewResult {
  return { ok: false, kind: "error", message: "Invalid request." };
}

function mapFailure(err: unknown): OnlineInterviewResult {
  if (isPayerStatus(err, 404)) return { ok: false, kind: "hidden" };
  if (err instanceof PayerConflictError) {
    if (err.code === "ONLINE_INTERVIEW_NOT_CAMPUS_STUDENT") {
      return { ok: false, kind: "not_campus" };
    }
    if (err.code === "ONLINE_INTERVIEW_NO_STUDENT_EMAIL") {
      return { ok: false, kind: "no_email" };
    }
  }
  if (isPayerStatus(err, 503)) return { ok: false, kind: "meet_unavailable" };
  if (isPayerBadRequest(err)) {
    return {
      ok: false,
      kind: "invalid",
      message: "Choose a time in the future, within the next 90 days.",
    };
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
}): Promise<OnlineInterviewResult> {
  if (!uuid.safeParse(input.jobId).success || !uuid.safeParse(input.workerId).success) {
    return invalidIds();
  }
  await requirePayer();
  try {
    return { ok: true, interview: (await getOnlineInterview(input.jobId, input.workerId)).interview };
  } catch (err) {
    rethrowNavigation(err);
    return mapFailure(err);
  }
}

export async function scheduleOnlineInterviewAction(input: {
  jobId: string;
  workerId: string;
  interviewAt: string;
  durationMinutes?: number;
}): Promise<OnlineInterviewResult> {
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
  await requirePayer();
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
    rethrowNavigation(err);
    return mapFailure(err);
  }
}

export async function cancelOnlineInterviewAction(input: {
  jobId: string;
  workerId: string;
}): Promise<OnlineInterviewResult> {
  if (!uuid.safeParse(input.jobId).success || !uuid.safeParse(input.workerId).success) {
    return invalidIds();
  }
  await requirePayer();
  try {
    return { ok: true, interview: (await cancelOnlineInterview(input.jobId, input.workerId)).interview };
  } catch (err) {
    rethrowNavigation(err);
    return mapFailure(err);
  }
}
