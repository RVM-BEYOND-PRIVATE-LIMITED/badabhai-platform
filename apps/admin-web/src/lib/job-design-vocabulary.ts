/**
 * ADR-0071 (#3113/#3114/#3118) — the words for the final job design. Plain module (no
 * `server-only`), so the client form and the server pages share one vocabulary. The values
 * mirror the API's closed enums; labels are the screen's own.
 */

export const EMPLOYMENT_TYPES = ["full_time", "part_time", "contract", "internship"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const EMPLOYMENT_TYPE_LABELS: Readonly<Record<EmploymentType, string>> = {
  full_time: "Full time",
  part_time: "Part time",
  contract: "Contract",
  internship: "Internship",
};

/** `campus_drive` IS the campus drive — there is no separate yes/no column (ADR-0071 §2.2). */
export const INTERVIEW_MODES = ["walk_in", "campus_drive", "remote"] as const;
export type InterviewMode = (typeof INTERVIEW_MODES)[number];

export const INTERVIEW_MODE_LABELS: Readonly<Record<InterviewMode, string>> = {
  walk_in: "Walk-in",
  campus_drive: "Campus drive",
  remote: "Remote",
};

export const INTERVIEW_MODE_HINTS: Readonly<Record<InterviewMode, string>> = {
  walk_in: "Candidates come to the venue below on the date given.",
  campus_drive: "RVM runs the drive at its campus on the date given.",
  remote: "Candidates are interviewed online. No venue applies.",
};

/** Only these two modes have a venue. */
export function interviewHasVenue(mode: InterviewMode | null): boolean {
  return mode === "walk_in" || mode === "campus_drive";
}

export const POSTED_BY_LABELS: Readonly<Record<"company" | "staff", string>> = {
  company: "Posted by the company",
  staff: "Posted by staff",
};

export function employmentTypeLabel(value: string | null | undefined): string {
  return value && (EMPLOYMENT_TYPES as readonly string[]).includes(value)
    ? EMPLOYMENT_TYPE_LABELS[value as EmploymentType]
    : "not set";
}

export function interviewModeLabel(value: string | null | undefined): string {
  return value && (INTERVIEW_MODES as readonly string[]).includes(value)
    ? INTERVIEW_MODE_LABELS[value as InterviewMode]
    : "not set";
}

/** A datetime-local input value (`YYYY-MM-DDTHH:mm`) from an ISO string, in the operator's zone. */
export function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** The ISO string the API wants from a datetime-local input, or undefined when empty. */
export function localInputToIso(value: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}
