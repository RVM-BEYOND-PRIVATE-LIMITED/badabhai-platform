"use client";

import { useEffect, useState } from "react";
import { Dialog } from "../../../../components/dialog";
import type { OnlineInterview } from "../../../../lib/online-interviews";
import {
  cancelOnlineInterviewAction,
  getOnlineInterviewAction,
  scheduleOnlineInterviewAction,
  type AdminOnlineInterviewResult,
} from "./online-interview-actions";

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

function istInputToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const iso = `${value}:00+05:30`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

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

function failureMessage(result: Extract<AdminOnlineInterviewResult, { ok: false }>): string {
  switch (result.kind) {
    case "not_campus":
      return "Online interviews are only for Campus students.";
    case "no_email":
      return "BadaBhai has no email for this student yet.";
    case "meet_unavailable":
      return "Couldn't create the meeting link. Please try again.";
    case "invalid":
    case "error":
      return result.message;
    case "hidden":
      return "Online interviews aren't open for this company's postings yet.";
  }
}

/**
 * #3227 — the admin's online interview (Google Meet) control for one applicant on a company
 * posting. The API decides who may have one (Campus students only); a non-student's schedule
 * attempt answers a 409 the dialog explains. A `404` (rollout off for the company, or a non-company
 * posting) hides the control.
 */
export function AdminOnlineInterview({
  jobId,
  workerId,
}: {
  jobId: string;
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
      const res = await getOnlineInterviewAction({ jobId, workerId });
      if (!alive) return;
      if (!res.ok) {
        if (res.kind === "hidden") {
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
  }, [jobId, workerId]);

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
    const res = await scheduleOnlineInterviewAction({
      jobId,
      workerId,
      interviewAt: iso,
      durationMinutes: duration,
    });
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
    const res = await cancelOnlineInterviewAction({ jobId, workerId });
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

  if (state === "hidden") return <span className="muted">—</span>;
  if (state === "loading") return <span className="muted">Checking…</span>;
  if (state === "error") {
    return (
      <span className="field__error" aria-live="polite">
        {loadError}
      </span>
    );
  }

  const scheduled = interview?.status === "scheduled";
  const recordingReady = interview?.recording_status === "available" && interview.recording_url;

  return (
    <div className="stack-2">
      {scheduled && interview ? (
        <span>
          {istLabel(interview.interview_at)} IST · {interview.duration_minutes} min
          {interview.meeting_url ? (
            <>
              {" · "}
              <a className="link" href={interview.meeting_url} target="_blank" rel="noreferrer">
                Meet link
              </a>
            </>
          ) : null}
        </span>
      ) : interview?.status === "cancelled" ? (
        <span className="muted">Cancelled</span>
      ) : null}

      {scheduled && interview?.recording_status && interview.recording_status !== "not_started" ? (
        <span className="muted">
          Recording: {interview.recording_status.replace(/_/g, " ")}
          {recordingReady ? (
            <>
              {" · "}
              <a className="link" href={interview.recording_url!} target="_blank" rel="noreferrer">
                Watch
              </a>
            </>
          ) : null}
        </span>
      ) : null}

      <span className="inline-actions">
        <button type="button" className="btn btn--ghost btn--sm" onClick={openSchedule} disabled={busy}>
          {scheduled ? "Reschedule" : "Schedule"}
        </button>
        {scheduled ? (
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => {
              setError(null);
              setConfirmCancel(true);
            }}
            disabled={busy}
          >
            Cancel
          </button>
        ) : null}
      </span>

      {error && !dialogOpen && !confirmCancel ? (
        <span className="field__error" aria-live="polite">
          {error}
        </span>
      ) : null}

      <Dialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title={scheduled ? "Reschedule online interview" : "Schedule online interview"}
        description="BadaBhai creates a Google Meet link and emails it to the student and the company."
        footer={
          <>
            <button type="button" className="btn btn--ghost" onClick={() => setDialogOpen(false)} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="btn btn--primary" onClick={() => void save()} disabled={busy}>
              {busy ? "Saving…" : scheduled ? "Save new time" : "Schedule"}
            </button>
          </>
        }
      >
        <label className="field">
          <span className="field__label">Date and time (IST)</span>
          <input
            className="field__input"
            type="datetime-local"
            value={when}
            onChange={(e) => setWhen(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="field__label">Length</span>
          <select
            className="field__input"
            value={String(duration)}
            onChange={(e) => setDuration(Number(e.target.value))}
          >
            {DURATIONS.map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes} minutes
              </option>
            ))}
          </select>
        </label>
        {error ? (
          <p className="field__error" aria-live="polite">
            {error}
          </p>
        ) : null}
      </Dialog>

      <Dialog
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        title="Cancel this interview?"
        footer={
          <>
            <button type="button" className="btn btn--ghost" onClick={() => setConfirmCancel(false)} disabled={busy}>
              Keep it
            </button>
            <button type="button" className="btn btn--primary" onClick={() => void cancel()} disabled={busy}>
              {busy ? "Cancelling…" : "Cancel interview"}
            </button>
          </>
        }
      >
        The student and the company are emailed that the online interview is cancelled.
      </Dialog>
    </div>
  );
}
