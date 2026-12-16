"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "../../../../components/confirm-dialog";
import { filterChipClass } from "../../../../components/filter-chip";
import { POSTING_REASON_CATEGORIES } from "../../../../lib/company-vocabulary";
import {
  AUDIENCE_HINTS,
  AUDIENCE_LABELS,
  JOB_AUDIENCES,
  SHOWN_TO_LABELS,
  type JobAudience,
  type ShownTo,
} from "../../../../lib/job-audience-vocabulary";
import {
  INTERVIEW_MODES,
  INTERVIEW_MODE_LABELS,
  INTERVIEW_MODE_HINTS,
  interviewHasVenue,
  localInputToIso,
  type InterviewMode,
} from "../../../../lib/job-design-vocabulary";
import { decideAudienceAction, type AudienceDecisionOutcome } from "./actions";

/**
 * #2958 — WHERE A JOB SHOWS: Campus only, Campus and BadaBhai, or BadaBhai only. One job (the job
 * page) or many (the list's selection) get the same decision; every change asks for a reason and
 * is stored with the admin's name in the audit trail. Each job's outcome comes back from the API:
 * a refusal (no trade, a trade RVM doesn't train, an agency copy) is said in plain words.
 */
export function AudienceChoice({
  postingIds,
  shownTo,
  disabledReason,
  onDecided,
  showTargeting = false,
  showInterview = false,
  initialBranchIds = [],
  initialCourseIds = [],
  confirmLabel = "Save",
}: {
  postingIds: readonly string[];
  /** Where the job shows now (one job only); null for a selection of many. */
  shownTo: ShownTo | null;
  /** When set, the buttons are disabled with this explanation (for example, nothing selected). */
  disabledReason?: string;
  onDecided?: (outcome: AudienceDecisionOutcome) => void;
  /** #3118 — branch and course targeting in the same step, for a choice that includes Campus. */
  showTargeting?: boolean;
  /** #3118 — the interview set in the same one-step decision. */
  showInterview?: boolean;
  initialBranchIds?: readonly number[];
  initialCourseIds?: readonly string[];
  confirmLabel?: string;
}) {
  const router = useRouter();
  const [choice, setChoice] = useState<JobAudience | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [branchIds, setBranchIds] = useState(initialBranchIds.join(", "));
  const [courseIds, setCourseIds] = useState(initialCourseIds.join(", "));
  const [interviewMode, setInterviewMode] = useState<string>("");
  const [interviewAddress, setInterviewAddress] = useState("");
  const [interviewAt, setInterviewAt] = useState("");
  const [clearInterview, setClearInterview] = useState(false);
  const many = postingIds.length > 1;
  const current = shownTo === null ? null : SHOWN_TO_LABELS[shownTo];
  const includesCampus = choice !== null && choice !== "badabhai_workers";
  const venue = interviewHasVenue((interviewMode || null) as InterviewMode | null);

  /** The extras the one-step decision carries besides the audience. */
  function decisionExtras() {
    const extras: {
      rvmBranchIds?: number[];
      rvmCourseIds?: string[];
      interviewMode?: "walk_in" | "campus_drive" | "remote";
      interviewAddress?: string;
      interviewAt?: string;
      clearInterview?: boolean;
    } = {};
    if (showTargeting && includesCampus) {
      const branches = branchIds
        .split(",")
        .map((value) => Number(value.trim()))
        .filter((value) => Number.isInteger(value) && value > 0);
      const courses = courseIds
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
      if (branches.length > 0) extras.rvmBranchIds = branches;
      if (courses.length > 0) extras.rvmCourseIds = courses;
    }
    if (showInterview) {
      if (clearInterview && interviewMode === "") {
        extras.clearInterview = true;
      } else if (interviewMode !== "") {
        extras.interviewMode = interviewMode as "walk_in" | "campus_drive" | "remote";
        if (venue && interviewAddress.trim()) {
          extras.interviewAddress = interviewAddress.trim();
        }
        const at = localInputToIso(interviewAt);
        if (at) extras.interviewAt = at;
      }
    }
    return extras;
  }

  return (
    <div>
      {showTargeting || showInterview ? (
        <div className="form-grid" style={{ marginBottom: "0.75rem" }}>
          {showTargeting ? (
            <>
              <label className="field">
                <span className="field__label">Campus branch ids</span>
                <input
                  className="field__input"
                  name="rvm_branch_ids"
                  value={branchIds}
                  placeholder="e.g. 1, 3 (empty = every branch)"
                  disabled={disabledReason !== undefined || (choice !== null && !includesCampus)}
                  onChange={(e) => setBranchIds(e.target.value)}
                />
              </label>
              <label className="field">
                <span className="field__label">Campus course ids</span>
                <input
                  className="field__input"
                  name="rvm_course_ids"
                  value={courseIds}
                  placeholder="e.g. cnc-programming (empty = every course)"
                  disabled={disabledReason !== undefined || (choice !== null && !includesCampus)}
                  onChange={(e) => setCourseIds(e.target.value)}
                />
              </label>
            </>
          ) : null}
          {showInterview ? (
            <>
              <label className="field">
                <span className="field__label">Interview mode</span>
                <select
                  className="field__input"
                  name="interview_mode"
                  value={interviewMode}
                  disabled={disabledReason !== undefined}
                  onChange={(e) => {
                    setInterviewMode(e.target.value);
                    setClearInterview(false);
                  }}
                >
                  <option value="">Leave unchanged</option>
                  {INTERVIEW_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {INTERVIEW_MODE_LABELS[mode]}
                    </option>
                  ))}
                </select>
                {interviewMode ? (
                  <span className="field__help">
                    {INTERVIEW_MODE_HINTS[interviewMode as InterviewMode]}
                  </span>
                ) : null}
              </label>
              {venue ? (
                <label className="field">
                  <span className="field__label">Interview venue</span>
                  <input
                    className="field__input"
                    name="interview_address"
                    value={interviewAddress}
                    maxLength={300}
                    disabled={disabledReason !== undefined}
                    onChange={(e) => setInterviewAddress(e.target.value)}
                  />
                </label>
              ) : null}
              {interviewMode !== "" ? (
                <label className="field">
                  <span className="field__label">Interview date and time</span>
                  <input
                    className="field__input"
                    type="datetime-local"
                    name="interview_at"
                    value={interviewAt}
                    disabled={disabledReason !== undefined}
                    onChange={(e) => setInterviewAt(e.target.value)}
                  />
                </label>
              ) : (
                <label className="field field--check">
                  <input
                    type="checkbox"
                    checked={clearInterview}
                    disabled={disabledReason !== undefined}
                    onChange={(e) => setClearInterview(e.target.checked)}
                  />
                  <span>Clear a stored interview</span>
                </label>
              )}
            </>
          ) : null}
        </div>
      ) : null}
      <div className="state__actions" role="group" aria-label="Where this job shows">
        {JOB_AUDIENCES.map((audience) => {
          const isCurrent = current !== null && current === AUDIENCE_LABELS[audience];
          return (
            <button
              key={audience}
              type="button"
              className={filterChipClass(isCurrent, "md")}
              aria-pressed={isCurrent}
              disabled={disabledReason !== undefined}
              title={disabledReason ?? AUDIENCE_HINTS[audience]}
              onClick={() => {
                setMessage(null);
                setChoice(audience);
              }}
            >
              {AUDIENCE_LABELS[audience]}
            </button>
          );
        })}
      </div>
      {disabledReason ? <p className="field__help">{disabledReason}</p> : null}
      {message ? (
        <p className="field__help" role="status">
          {message}
        </p>
      ) : null}
      <ConfirmDialog
        open={choice !== null}
        onClose={() => setChoice(null)}
        tier="consequential"
        title={many ? `Show ${postingIds.length} jobs: ${choice ? AUDIENCE_LABELS[choice] : ""}` : `Show this job: ${choice ? AUDIENCE_LABELS[choice] : ""}`}
        description={choice ? AUDIENCE_HINTS[choice] : undefined}
        changes={[
          {
            label: "Shown to",
            before: many ? "Each job's current choice" : (current ?? "Not decided"),
            after: choice ? AUDIENCE_LABELS[choice] : "",
          },
        ]}
        categories={POSTING_REASON_CATEGORIES}
        confirmLabel={confirmLabel}
        onConfirm={(reason) =>
          decideAudienceAction({
            postingIds: [...postingIds],
            audience: choice,
            reason,
            ...decisionExtras(),
          })
        }
        onSettled={(outcome) => {
          if (!outcome.ok) return;
          setChoice(null);
          setMessage(outcome.message);
          onDecided?.(outcome as AudienceDecisionOutcome);
          router.refresh();
        }}
      />
    </div>
  );
}
