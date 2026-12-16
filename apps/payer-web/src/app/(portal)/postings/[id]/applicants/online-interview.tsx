"use client";

import { useEffect, useState } from "react";
import { Button, Dialog, Input, InlineNotice, Select } from "../../../../../components/ds";
import type { OnlineInterview } from "../../../../../lib/online-interviews";
import {
  cancelOnlineInterviewAction,
  getOnlineInterviewAction,
  scheduleOnlineInterviewAction,
  type OnlineInterviewResult,
} from "./online-interview-actions";
import { NETWORK_ERROR_MESSAGE } from "../../../../../lib/api-error-messages";
import { rethrowNavigation } from "../../../../../lib/navigation-signal";

/** The answer when the request got none at all (a dropped connection): the plain retry line. */
const NO_ANSWER: OnlineInterviewResult = { ok: false, kind: "error", message: NETWORK_ERROR_MESSAGE };

const DURATIONS = [30, 45, 60, 90, 120];

/** IST wall-clock (`yyyy-mm-ddThh:mm`) of ISO, for the datetime-local input. */
function istInputValue(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

/** An IST datetime-local value → the ISO string (with +05:30) the API accepts. */
function istInputToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const iso = `${value}:00+05:30`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

/** A scheduled interview's IST day + time, for display. */
function istLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function failureMessage(result: Extract<OnlineInterviewResult, { ok: false }>): string {
  switch (result.kind) {
    case "not_campus":
      return "Online interviews are only for Campus students.";
    case "no_email":
      return "We don't have this student's email yet.";
    case "meet_unavailable":
      return "Couldn't create the meeting link. Please try again.";
    case "invalid":
    case "error":
      return result.message;
    case "hidden":
      return "Online interviews aren't open for this company yet.";
  }
}

/**
 * #3227 — the online interview (Google Meet) control on a Campus-student applicant's row.
 *
 * Rendered only for an `instituteCode === 'rvm'` applicant on a company posting. The interview
 * read happens HERE, once per row on mount: the applicant feed itself stays free of N calls, and
 * a `404` (the rollout off for the company, or not the company's posting) hides the control.
 * Scheduling opens a DS dialog (IST date-time + length); the server creates the Meet link.
 */
export function OnlineInterview({
  jobPostingId,
  workerId,
}: {
  jobPostingId: string;
  workerId: string;
}) {
  const [state, setState] = useState<"loading" | "ready" | "hidden" | "error">("loading");
  const [interview, setInterview] = useState<OnlineInterview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [when, setWhen] = useState("");
  const [duration, setDuration] = useState(45);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      let res: OnlineInterviewResult;
      try {
        res = await getOnlineInterviewAction({ jobId: jobPostingId, workerId });
      } catch (err) {
        rethrowNavigation(err);
        // No answer at all: draw nothing, as for a row the feature does not apply to (most rows),
        // rather than a failure line on every card. A reload reads it again.
        if (alive) setState("hidden");
        return;
      }
      if (!alive) return;
      if (!res.ok) {
        if (res.kind === "hidden" || res.kind === "not_campus") {
          setState("hidden");
          return;
        }
        setState("error");
        setLoadError(failureMessage(res));
        return;
      }
      setInterview(res.interview);
      setState("ready");
    })();
    return () => {
      alive = false;
    };
  }, [jobPostingId, workerId]);

  function openSchedule(): void {
    setError(null);
    setWhen(interview?.status === "scheduled" ? istInputValue(interview.interview_at) : "");
    setDuration(interview?.status === "scheduled" ? interview.duration_minutes : 45);
    setDialogOpen(true);
  }

  async function save(): Promise<void> {
    const iso = istInputToIso(when);
    if (iso === null) {
      setError("Choose a date and time.");
      return;
    }
    const at = Date.parse(iso);
    if (at <= Date.now()) {
      setError("Choose a time in the future.");
      return;
    }
    if (at > Date.now() + 90 * 24 * 60 * 60 * 1000) {
      setError("Choose a time within the next 90 days.");
      return;
    }
    setBusy(true);
    setError(null);
    let res: OnlineInterviewResult;
    try {
      res = await scheduleOnlineInterviewAction({
        jobId: jobPostingId,
        workerId,
        interviewAt: iso,
        durationMinutes: duration,
      });
    } catch (err) {
      rethrowNavigation(err);
      res = NO_ANSWER;
    }
    setBusy(false);
    if (!res.ok) {
      if (res.kind === "hidden") {
        setDialogOpen(false);
        setState("hidden");
        return;
      }
      setError(failureMessage(res));
      return;
    }
    setInterview(res.interview);
    setState("ready");
    setDialogOpen(false);
  }

  async function cancel(): Promise<void> {
    setBusy(true);
    setError(null);
    let res: OnlineInterviewResult;
    try {
      res = await cancelOnlineInterviewAction({ jobId: jobPostingId, workerId });
    } catch (err) {
      rethrowNavigation(err);
      res = NO_ANSWER;
    }
    setBusy(false);
    setConfirmCancel(false);
    if (!res.ok) {
      if (res.kind === "hidden") {
        setState("hidden");
        return;
      }
      setError(failureMessage(res));
      return;
    }
    setInterview(res.interview);
  }

  if (state === "hidden") return null;
  if (state === "loading") {
    return (
      <p className="applicant__online" aria-live="polite">
        Checking online interview…
      </p>
    );
  }
  if (state === "error") {
    return (
      <p className="applicant__error" aria-live="polite">
        {loadError}
      </p>
    );
  }

  const scheduled = interview?.status === "scheduled";
  const recordingReady = interview?.recording_status === "available" && interview.recording_url;

  return (
    <div className="applicant__online">
      {scheduled && interview ? (
        <p className="applicant__online-line">
          <strong>Online interview:</strong> {istLabel(interview.interview_at)} IST ·{" "}
          {interview.duration_minutes} min
          {interview.meeting_url ? (
            <>
              {" · "}
              <a
                className="cred-link"
                href={interview.meeting_url}
                target="_blank"
                rel="noreferrer"
              >
                Join Google Meet
              </a>
            </>
          ) : null}
        </p>
      ) : interview?.status === "cancelled" ? (
        <p className="applicant__online-line">Interview cancelled.</p>
      ) : null}

      {scheduled && interview?.recording_status && interview.recording_status !== "not_started" ? (
        <p className="applicant__online-line">
          Recording: {interview.recording_status.replace(/_/g, " ")}
          {recordingReady ? (
            <>
              {" · "}
              <a className="cred-link" href={interview.recording_url!} target="_blank" rel="noreferrer">
                Watch recording
              </a>
            </>
          ) : null}
        </p>
      ) : null}

      <div className="applicant__online-actions">
        <Button variant="secondary" size="sm" onClick={openSchedule} disabled={busy}>
          {scheduled ? "Reschedule" : "Schedule online interview"}
        </Button>
        {scheduled ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setError(null);
              setConfirmCancel(true);
            }}
            disabled={busy}
          >
            Cancel interview
          </Button>
        ) : null}
      </div>

      {error && !dialogOpen && !confirmCancel ? (
        <InlineNotice tone="danger">{error}</InlineNotice>
      ) : null}

      <Dialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title={scheduled ? "Reschedule online interview" : "Schedule online interview"}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialogOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => void save()} loading={busy} disabled={busy}>
              {scheduled ? "Save new time" : "Schedule"}
            </Button>
          </>
        }
      >
        <p className="panel__sub">
          BadaBhai creates a Google Meet link and emails it to the student and your company.
        </p>
        <Input
          id={`interview-when-${workerId}`}
          label="Date and time (IST)"
          type="datetime-local"
          value={when}
          onChange={(e) => setWhen(e.target.value)}
        />
        <Select
          id={`interview-duration-${workerId}`}
          label="Length"
          value={String(duration)}
          onChange={(e) => setDuration(Number(e.target.value))}
        >
          {DURATIONS.map((minutes) => (
            <option key={minutes} value={minutes}>
              {minutes} minutes
            </option>
          ))}
        </Select>
        <div aria-live="polite">
          {error ? <InlineNotice tone="danger">{error}</InlineNotice> : null}
        </div>
      </Dialog>

      <Dialog
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        title="Cancel this interview?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmCancel(false)} disabled={busy}>
              Keep it
            </Button>
            <Button variant="primary" onClick={() => void cancel()} loading={busy} disabled={busy}>
              Cancel interview
            </Button>
          </>
        }
      >
        The student and your company are emailed that the online interview is cancelled.
      </Dialog>
    </div>
  );
}
