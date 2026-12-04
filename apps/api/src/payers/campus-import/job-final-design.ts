/**
 * #3121 (switch-over phase 5) — a Campus job in BadaBhai's FINAL job design (ADR-0071 §2.3, §2.5).
 * Pure functions over one bundle job line: what the move writes beyond the company form's fields.
 *
 * - `employment_type` from Campus `job_type` (the same four values).
 * - The interview: `campus_rvm` → `campus_drive` (the campus drive), `walk_in` → `walk_in`,
 *   `remote` → `remote`. The venue only with walk-in or drive (1–300 characters, no phone or email);
 *   the date only when it is still ahead. Anything else is dropped and counted, never guessed.
 * - The trade through the #3014 table (`campusRoleTrade`): a named trade sets the role; "CNC
 *   Operator" / "Machine Operator" carry the general CNC skill (the #3033 narrow queue); a role the
 *   table does not name moves with no trade and is counted.
 * - Course targeting by NAME (Campus `allowed_courses`), turned into ids by the wiring.
 */
import { looksLikePii } from "@badabhai/validators";
import {
  campusRoleTrade,
  type CampusTranslation,
} from "@badabhai/taxonomy";
import { JOB_EMPLOYMENT_TYPES, type JobEmploymentType, type JobInterviewMode } from "@badabhai/db";
import type { CampusJob } from "./bundle.schema";

export function employmentTypeOf(jobType: string | null | undefined): JobEmploymentType | undefined {
  const v = (jobType ?? "").trim().toLowerCase();
  return (JOB_EMPLOYMENT_TYPES as readonly string[]).includes(v)
    ? (v as JobEmploymentType)
    : undefined;
}

const MODE_BY_CAMPUS_TYPE: Readonly<Record<string, JobInterviewMode>> = {
  campus_rvm: "campus_drive",
  walk_in: "walk_in",
  remote: "remote",
};

export interface MovedInterview {
  interviewMode: JobInterviewMode | null;
  interviewAddress: string | null;
  interviewAt: Date | null;
  /** Parts present on Campus that did not survive the rules (counted in the ledger). */
  dropped: ("interview_address" | "interview_date")[];
}

export function interviewOf(job: CampusJob, now: Date): MovedInterview {
  const iv = job.interview as { type?: string | null; address?: string | null; date?: string | null };
  const mode = MODE_BY_CAMPUS_TYPE[(iv.type ?? "").trim()] ?? null;
  const dropped: MovedInterview["dropped"] = [];

  let address: string | null = null;
  const rawAddress = (iv.address ?? "").trim();
  if (rawAddress.length > 0) {
    const fits =
      (mode === "walk_in" || mode === "campus_drive") &&
      rawAddress.length <= 300 &&
      !looksLikePii(rawAddress);
    if (fits) address = rawAddress;
    else dropped.push("interview_address");
  }

  let at: Date | null = null;
  if (iv.date) {
    const parsed = new Date(iv.date);
    if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > now.getTime()) at = parsed;
    else dropped.push("interview_date");
  }
  return { interviewMode: mode, interviewAddress: address, interviewAt: at, dropped };
}

export type MovedTrade =
  | { kind: "trade"; roleKind: string }
  | { kind: "general_cnc"; skillId: string }
  | { kind: "none"; reason: Exclude<CampusTranslation["kind"], "trade" | "general_cnc"> | "held" };

/** The job's trade from its Campus role (the role field, else the title), through #3014's table. */
export function tradeOf(job: CampusJob, postingEnabled: ReadonlySet<string>): MovedTrade {
  const role = (job.required_role ?? "").trim() || job.title;
  const t = campusRoleTrade(role, { postingEnabled, software: job.cad_software_required ?? [] });
  if (t.kind === "trade") return { kind: "trade", roleKind: t.roleKind };
  if (t.kind === "general_cnc") return { kind: "general_cnc", skillId: t.skillId };
  return { kind: "none", reason: t.kind };
}

/** The Campus course names a job targets (empty = every course). */
export function courseNamesOf(job: CampusJob): string[] {
  return (job.allowed_courses ?? [])
    .filter((c): c is string => typeof c === "string")
    .map((c) => c.trim())
    .filter((c) => c.length > 0);
}

/** A job #198 already sent to BadaBhai must never move a second time. */
export function alreadyOnBadaBhai(job: CampusJob): boolean {
  return typeof job.badabhai_copy_posting_id === "string" && job.badabhai_copy_posting_id.length > 0;
}
