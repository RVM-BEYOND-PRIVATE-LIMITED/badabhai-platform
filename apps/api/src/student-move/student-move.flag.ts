import type { ServerConfig } from "@badabhai/config";

/** The one config key the bulk student move reads. */
export type StudentMoveConfig = Partial<Pick<ServerConfig, "STUDENT_MOVE_ENABLED">>;

/**
 * `STUDENT_MOVE_ENABLED` (#2887) — THE ONE READ of the switch. Only `true` turns it on; unset,
 * empty and a missing config object are off, so a caller that was never handed the config (a
 * hand-built unit instance) fails closed to today: no route, no predicate, no table read.
 */
export function studentMoveEnabled(config: StudentMoveConfig | undefined): boolean {
  return config?.STUDENT_MOVE_ENABLED === true;
}

/** The one config key the student's own move consent routes read (#3125). */
export type StudentMoveConsentConfig = Partial<Pick<ServerConfig, "STUDENT_MOVE_CONSENT_ENABLED">>;

/**
 * `STUDENT_MOVE_CONSENT_ENABLED` (#3125) — THE ONE READ of the switch. Only `true` turns it on;
 * unset, empty and a missing config object are off (the routes are a 404).
 */
export function studentMoveConsentEnabled(config: StudentMoveConsentConfig | undefined): boolean {
  return config?.STUDENT_MOVE_CONSENT_ENABLED === true;
}

/** The one config key the outside-candidate move reads (#3127). */
export type CampusCandidateMoveConfig = Partial<
  Pick<ServerConfig, "CAMPUS_CANDIDATE_MOVE_ENABLED">
>;

/**
 * `CAMPUS_CANDIDATE_MOVE_ENABLED` (#3127) — THE ONE READ of the switch for the API. Only `true`
 * turns it on; unset, empty and a missing config object are off: the consent routes refuse the
 * outside-candidate text (404), and the import holds every external line. The import CLI reads the
 * same key from its environment ({@link campusCandidateMoveEnabledFromEnv}).
 */
export function campusCandidateMoveEnabled(config: CampusCandidateMoveConfig | undefined): boolean {
  return config?.CAMPUS_CANDIDATE_MOVE_ENABLED === true;
}

/** The CLI's read of the same switch: `booleanFromString`'s "on" spellings, nothing else. */
export function campusCandidateMoveEnabledFromEnv(env: NodeJS.ProcessEnv): boolean {
  const v = env.CAMPUS_CANDIDATE_MOVE_ENABLED;
  return v === "true" || v === "1";
}

/**
 * `CAMPUS_CREATE_WITHOUT_REF_ENABLED` (#3204, Campus Q1 option b) — the import CLI's switch, read
 * from its environment only (no API route depends on it). On: a consented RVM student without a
 * `student_ref` is created on his Campus id and linked when a ref arrives. Off (unset): he is held
 * `student_ref_missing`. Turn it on only once Campus's `withdrawn_at` marker is live in production.
 * Company search and the open gate keep such a student from companies whatever STUDENT_MOVE_ENABLED
 * says (`notUnlinkedInstituteStudent`, R91).
 */
export function campusCreateWithoutRefEnabledFromEnv(env: NodeJS.ProcessEnv): boolean {
  const v = env.CAMPUS_CREATE_WITHOUT_REF_ENABLED;
  return v === "true" || v === "1";
}

/** The one config key the student résumé import reads (#3125 item 4). */
export type StudentResumeImportConfig = Partial<
  Pick<ServerConfig, "STUDENT_RESUME_IMPORT_ENABLED">
>;

/**
 * `STUDENT_RESUME_IMPORT_ENABLED` (#3125 item 4) — THE ONE READ of the switch for the API. Only
 * `true` turns it on; unset, empty and a missing config object are off: the student-résumé sweep
 * queues nothing. The import CLI reads the same key from its environment
 * ({@link studentResumeImportEnabledFromEnv}); off, it counts every résumé `resume_switch_off`.
 */
export function studentResumeImportEnabled(config: StudentResumeImportConfig | undefined): boolean {
  return config?.STUDENT_RESUME_IMPORT_ENABLED === true;
}

/** The CLI's read of the same switch: `booleanFromString`'s "on" spellings, nothing else. */
export function studentResumeImportEnabledFromEnv(env: NodeJS.ProcessEnv): boolean {
  const v = env.STUDENT_RESUME_IMPORT_ENABLED;
  return v === "true" || v === "1";
}
