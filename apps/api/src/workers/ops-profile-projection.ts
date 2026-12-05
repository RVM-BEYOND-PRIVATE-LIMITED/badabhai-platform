import type { GeneratedResume, WorkerProfile } from "@badabhai/db";
import { withoutPlaceholderRows } from "../resume/resume-text-placeholders";
import type { OpsWorkerProfileResume, OpsWorkerProfileRow } from "./workers.dto";

/**
 * TD21 stores the worker's decrypted real name as the first line of `resume_text`
 * and as `resume_json.name`. R28 keeps both inside the workers boundary: the shared
 * secret closes the unauthenticated hole, and removing the name here is defence in
 * depth, so an ops caller cannot read it back even with the token.
 */
function nameInResume(resume: GeneratedResume): string | null {
  const json: unknown = resume.resumeJson;
  if (json === null || typeof json !== "object" || Array.isArray(json)) return null;
  const name = (json as { name?: unknown }).name;
  return typeof name === "string" && name.length > 0 ? name : null;
}

/**
 * `resume_text` with the TD21 name line removed. Only the exact stored name is
 * stripped, and only from the leading line the generator wrote it to; every other
 * byte passes through untouched.
 */
export function resumeTextWithoutWorkerName(resume: GeneratedResume): string {
  const text = withoutPlaceholderRows(resume.resumeText);
  const name = nameInResume(resume);
  if (name === null) return text;
  if (text === name) return "";
  return text.startsWith(`${name}\n`) ? text.slice(name.length + 1) : text;
}

/** The ops resume row: the fields the console renders, minus the name and raw JSON. */
export function projectResumeForOps(resume: GeneratedResume): OpsWorkerProfileResume {
  return {
    id: resume.id,
    resumeText: resumeTextWithoutWorkerName(resume),
    version: resume.version,
    generatedAt: resume.generatedAt,
  };
}

/**
 * The ops profile row: an explicit allowlist, so `embedding`, `raw_profile` and
 * `rich_profile_draft` can never join the response by accident (§9).
 */
export function projectProfileForOps(profile: WorkerProfile): OpsWorkerProfileRow {
  return {
    id: profile.id,
    profileStatus: profile.profileStatus,
    canonicalRoleId: profile.canonicalRoleId,
    canonicalTradeId: profile.canonicalTradeId,
    skills: profile.skills,
    machines: profile.machines,
    experience: profile.experience,
    confirmedAt: profile.confirmedAt,
    createdAt: profile.createdAt,
  };
}
