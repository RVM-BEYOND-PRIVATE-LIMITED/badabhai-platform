"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "../../../../components/confirm-dialog";
import { AdminActionResultBanner } from "../../../../components/admin-action-result-banner";
import type { AdminActionOutcome } from "../../../../lib/admin-action-result";
import { POSTING_REASON_CATEGORIES } from "../../../../lib/company-vocabulary";
import type { JobPostingDetail } from "../../../../lib/entities";
import {
  EMPLOYMENT_TYPES,
  EMPLOYMENT_TYPE_LABELS,
  INTERVIEW_MODES,
  INTERVIEW_MODE_HINTS,
  INTERVIEW_MODE_LABELS,
  interviewHasVenue,
  isoToLocalInput,
  localInputToIso,
  type InterviewMode,
} from "../../../../lib/job-design-vocabulary";
import { updateJobAdminFieldsAction } from "./job-admin-fields-actions";
import { ACTION_ICON, Icon } from "@badabhai/icons";

const NONE = "";

/**
 * #3114 — the admin-only job fields. The company form never shows these; only an admin sets the
 * interview (the campus drive is the `campus_drive` interview mode), the employment type and the
 * work location. Each save goes through the one admin edit route with a written reason, so every
 * change is audited.
 */
export function JobAdminFields({
  postingId,
  job,
}: {
  postingId: string;
  job: JobPostingDetail;
}) {
  const router = useRouter();
  const [employment, setEmployment] = useState<string>(job.employment_type ?? NONE);
  const [mode, setMode] = useState<string>(job.interview_mode ?? NONE);
  const [address, setAddress] = useState(job.interview_address ?? "");
  const [at, setAt] = useState(isoToLocalInput(job.interview_at));
  const [locationLabel, setLocationLabel] = useState(job.location_label ?? "");
  const [city, setCity] = useState(job.city ?? "");
  const [area, setArea] = useState(job.area ?? "");
  const [confirming, setConfirming] = useState(false);
  const [outcome, setOutcome] = useState<AdminActionOutcome | null>(null);
  const [pending, startTransition] = useTransition();

  const hasStoredInterview =
    job.interview_mode != null || job.interview_address != null || job.interview_at != null;
  const venue = interviewHasVenue((mode || null) as InterviewMode | null);

  function buildChanges(): Record<string, unknown> {
    const changes: Record<string, unknown> = {};
    const clear: string[] = [];

    if (employment !== NONE && employment !== (job.employment_type ?? NONE)) {
      changes.employment_type = employment;
    }

    if (mode === NONE) {
      if (hasStoredInterview) changes.clear_interview = true;
    } else {
      const nextAt = localInputToIso(at);
      if (
        mode !== (job.interview_mode ?? NONE) ||
        (venue && address.trim() !== (job.interview_address ?? "")) ||
        nextAt !== (job.interview_at ? new Date(job.interview_at).toISOString() : undefined)
      ) {
        changes.interview_mode = mode;
        if (venue && address.trim()) changes.interview_address = address.trim();
        if (nextAt) changes.interview_at = nextAt;
      }
    }

    const setText = (key: string, next: string, stored: string | null) => {
      const value = next.trim();
      if (value === (stored ?? "")) return;
      if (value) changes[key] = value;
      else clear.push(key);
    };
    setText("location_label", locationLabel, job.location_label);
    setText("city", city, job.city ?? null);
    setText("area", area, job.area ?? null);
    if (clear.length > 0) changes.clear = clear;

    return changes;
  }

  const changes = buildChanges();
  const changed = Object.keys(changes).some((key) => key !== "clear") || "clear" in changes;

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setOutcome(null);
    if (!changed) {
      setOutcome({ ok: false, error: "Nothing changed." });
      return;
    }
    setConfirming(true);
  }

  return (
    <section className="panel" aria-labelledby={`job-admin-${postingId}`}>
      <div className="panel__head">
        <div className="panel__text">
          <h2 className="panel__title" id={`job-admin-${postingId}`}>
            Interview and job details
          </h2>
          <p className="panel__sub">
            Set by an admin only. The company&rsquo;s form never shows these fields. The campus
            drive is the <strong>Campus drive</strong> interview mode.
          </p>
        </div>
      </div>

      {outcome ? <AdminActionResultBanner outcome={outcome} eventsLink={null} /> : null}

      {/* UI revamp P3b: the form folds away. Every value it sets is in "Posting content" below,
          so the page leads with the record; the fields open with one click to change them. */}
      <details className="disclosure job-admin__edit">
        <summary>
          <Icon name={ACTION_ICON.disclosure} className="disclosure__caret" />
          Edit interview and job details
        </summary>
        <form className="form panel__body" onSubmit={submit} aria-busy={pending}>
          <div className="form-grid">
            <label className="field">
              <span className="field__label">Employment type</span>
              <select
                className="field__input"
                name="employment_type"
                value={employment}
                onChange={(e) => {
                  setEmployment(e.target.value);
                  setOutcome(null);
                }}
              >
                <option value="">Not set</option>
                {EMPLOYMENT_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {EMPLOYMENT_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span className="field__label">Interview mode</span>
              <select
                className="field__input"
                name="interview_mode"
                value={mode}
                onChange={(e) => {
                  setMode(e.target.value);
                  setOutcome(null);
                }}
              >
                <option value="">Not set</option>
                {INTERVIEW_MODES.map((m) => (
                  <option key={m} value={m}>
                    {INTERVIEW_MODE_LABELS[m]}
                  </option>
                ))}
              </select>
              {mode ? <span className="field__help">{INTERVIEW_MODE_HINTS[mode as InterviewMode]}</span> : null}
            </label>

            {venue ? (
              <label className="field field--wide">
                <span className="field__label">Interview venue</span>
                <input
                  className="field__input"
                  name="interview_address"
                  value={address}
                  maxLength={300}
                  placeholder="Where the walk-in or drive happens"
                  onChange={(e) => {
                    setAddress(e.target.value);
                    setOutcome(null);
                  }}
                />
                <span className="field__help">No phone number or email in the venue text.</span>
              </label>
            ) : null}

            <label className="field">
              <span className="field__label">Interview date and time</span>
              <input
                className="field__input"
                type="datetime-local"
                name="interview_at"
                value={at}
                onChange={(e) => {
                  setAt(e.target.value);
                  setOutcome(null);
                }}
              />
            </label>

            <label className="field">
              <span className="field__label">Work location note</span>
              <input
                className="field__input"
                name="location_label"
                value={locationLabel}
                maxLength={200}
                onChange={(e) => {
                  setLocationLabel(e.target.value);
                  setOutcome(null);
                }}
              />
            </label>
            <label className="field">
              <span className="field__label">City</span>
              <input
                className="field__input"
                name="city"
                value={city}
                maxLength={80}
                onChange={(e) => {
                  setCity(e.target.value);
                  setOutcome(null);
                }}
              />
            </label>
            <label className="field">
              <span className="field__label">Area / locality</span>
              <input
                className="field__input"
                name="area"
                value={area}
                onChange={(e) => {
                  setArea(e.target.value);
                  setOutcome(null);
                }}
              />
            </label>
          </div>

          <div className="form-actions">
            <button className="btn btn--primary" type="submit" disabled={pending || !changed}>
              {pending ? "Saving…" : "Save job details"}
            </button>
          </div>
        </form>
      </details>

      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        tier="consequential"
        title="Save these job details?"
        description="Only an admin sets these fields. The change is recorded with your reason."
        changes={[
          {
            label: "Employment type",
            before: job.employment_type ?? "not set",
            after: employment || "not set",
          },
          {
            label: "Interview",
            before: job.interview_mode ?? "not set",
            after: mode || "not set",
          },
          {
            label: "Work location",
            before: job.location_label ?? "not set",
            after: locationLabel || "not set",
          },
        ]}
        categories={POSTING_REASON_CATEGORIES}
        confirmLabel="Save"
        onConfirm={(reason) =>
          updateJobAdminFieldsAction({
            postingId,
            changes,
            reasonCategory: reason.category,
            reasonText: reason.text,
          })
        }
        onSettled={(result) => {
          setOutcome(result);
          if (result.ok) {
            setConfirming(false);
            startTransition(() => router.refresh());
          }
        }}
      />
    </section>
  );
}
