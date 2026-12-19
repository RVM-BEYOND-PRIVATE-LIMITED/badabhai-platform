import { loadServerConfig } from "@badabhai/config";
import { isFeatureLiveInEnv } from "../feature-rollout/feature-rollout.keys";
import { CALENDAR_SCOPES } from "./google-calendar.client";
import { MEET_SCOPES } from "./google-meet.client";
import {
  GOOGLE_REQUEST_TIMEOUT_MS,
  GoogleAccessToken,
  describeGoogleFailure,
  errorName,
  isGoogleAccountConfigured,
  normalizePrivateKey,
  signServiceAccountJwt,
  type FetchLike,
  type GoogleAccountConfig,
} from "./google-service-account";

/**
 * #3227 — the "check the Google credentials" command (ADR-0073; the Campus job portal's
 * `scripts/diagnose-meet-creds.ts`). It answers, without printing a secret:
 *   1. the three account settings are present and parse as the api parses them;
 *   2. GOOGLE_PRIVATE_KEY signs an RS256 JWT;
 *   3. Google accepts the domain-wide delegation exchange for the Meet scopes;
 *   4. the Meet REST API is enabled and accepts a space with auto-record and auto-transcript ON
 *      (the space is created for the check and not kept);
 *   5. when ONLINE_INTERVIEW_CALENDAR_SYNC is on, the Calendar scope and API answer too.
 *
 * Nothing here logs or returns a key, a token, an assertion or an email address. Every failure
 * carries the action that fixes it (the same messages the clients log).
 */

const MEET_SPACES_URL = "https://meet.googleapis.com/v2/spaces";
const CALENDAR_EVENTS_PROBE_URL =
  "https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=1";

export type MeetCredsEnv = Readonly<Record<string, string | undefined>>;

export interface MeetCredsCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface MeetCredsDiagnosis {
  readonly ok: boolean;
  readonly checks: readonly MeetCredsCheck[];
}

interface DiagnosisConfig extends GoogleAccountConfig {
  readonly GOOGLE_MEET_ACCESS_TYPE: "OPEN" | "TRUSTED" | "RESTRICTED";
  readonly ONLINE_INTERVIEW_CALENDAR_SYNC: boolean;
}

const ACCOUNT_ENV_NAMES = [
  "GOOGLE_CLIENT_EMAIL",
  "GOOGLE_PRIVATE_KEY",
  "GOOGLE_WORKSPACE_ORGANIZER_EMAIL",
] as const;

/** Parse just the online-interview settings with the api's own schema (never unrelated env). */
function parseConfig(env: MeetCredsEnv): DiagnosisConfig {
  return loadServerConfig({
    GOOGLE_CLIENT_EMAIL: env.GOOGLE_CLIENT_EMAIL,
    GOOGLE_PRIVATE_KEY: env.GOOGLE_PRIVATE_KEY,
    GOOGLE_WORKSPACE_ORGANIZER_EMAIL: env.GOOGLE_WORKSPACE_ORGANIZER_EMAIL,
    GOOGLE_MEET_ACCESS_TYPE: env.GOOGLE_MEET_ACCESS_TYPE,
    ONLINE_INTERVIEW_CALENDAR_SYNC: env.ONLINE_INTERVIEW_CALENDAR_SYNC,
  }) as DiagnosisConfig;
}

function jsonHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

async function probe(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit,
): Promise<{ readonly res?: Response; readonly error?: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), GOOGLE_REQUEST_TIMEOUT_MS);
  try {
    return { res: await fetchFn(url, { ...init, signal: controller.signal }) };
  } catch (err) {
    return { error: errorName(err) };
  } finally {
    clearTimeout(timeout);
  }
}

export async function diagnoseMeetCreds(
  env: MeetCredsEnv,
  fetchFn: FetchLike = (url, init) => fetch(url, init),
): Promise<MeetCredsDiagnosis> {
  const checks: MeetCredsCheck[] = [];
  const done = (): MeetCredsDiagnosis => ({ ok: checks.every((c) => c.ok), checks });

  let config: DiagnosisConfig;
  try {
    config = parseConfig(env);
  } catch {
    checks.push({
      name: "config",
      ok: false,
      detail:
        "one of the online-interview settings is invalid; check GOOGLE_CLIENT_EMAIL, " +
        "GOOGLE_PRIVATE_KEY, GOOGLE_WORKSPACE_ORGANIZER_EMAIL, GOOGLE_MEET_ACCESS_TYPE and " +
        "ONLINE_INTERVIEW_CALENDAR_SYNC",
    });
    return done();
  }

  checks.push({
    name: "settings",
    ok: true,
    detail:
      `rollout_live=${isFeatureLiveInEnv("online_interviews", env)}, ` +
      `GOOGLE_MEET_ACCESS_TYPE=${config.GOOGLE_MEET_ACCESS_TYPE}, ` +
      `ONLINE_INTERVIEW_CALENDAR_SYNC=${config.ONLINE_INTERVIEW_CALENDAR_SYNC}`,
  });

  if (!isGoogleAccountConfigured(config)) {
    const missing = ACCOUNT_ENV_NAMES.filter((name) => !String(env[name] ?? "").trim());
    checks.push({
      name: "config",
      ok: false,
      detail: `missing ${missing.join(", ")} (set the production secret(s) or turn the switch off)`,
    });
    return done();
  }
  checks.push({
    name: "config",
    ok: true,
    detail: "GOOGLE_CLIENT_EMAIL, GOOGLE_PRIVATE_KEY and GOOGLE_WORKSPACE_ORGANIZER_EMAIL are set",
  });

  try {
    signServiceAccountJwt({
      clientEmail: config.GOOGLE_CLIENT_EMAIL!,
      privateKeyPem: normalizePrivateKey(config.GOOGLE_PRIVATE_KEY!),
      subject: config.GOOGLE_WORKSPACE_ORGANIZER_EMAIL!,
      scopes: MEET_SCOPES,
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    checks.push({
      name: "private_key",
      ok: true,
      detail: "parsed and signed an RS256 JWT",
    });
  } catch {
    checks.push({
      name: "private_key",
      ok: false,
      detail:
        "GOOGLE_PRIVATE_KEY could not sign; paste the service-account PEM as one \\n-escaped line " +
        "(no extra quotes or missing newlines)",
    });
    return done();
  }

  const tokenLogs: string[] = [];
  const meetToken = await new GoogleAccessToken(
    MEET_SCOPES,
    config,
    (line) => tokenLogs.push(line),
    fetchFn,
  ).get();
  if (!meetToken) {
    checks.push({
      name: "meet_token",
      ok: false,
      detail: tokenLogs.at(-1) ?? "Google refused the Meet token exchange (check the account)",
    });
    return done();
  }
  checks.push({
    name: "meet_token",
    ok: true,
    detail: "domain-wide delegation accepted for the Meet scopes",
  });

  const space = await probe(fetchFn, MEET_SPACES_URL, {
    method: "POST",
    headers: jsonHeaders(meetToken),
    body: JSON.stringify({
      config: {
        accessType: config.GOOGLE_MEET_ACCESS_TYPE,
        entryPointAccess: "ALL",
        artifactConfig: {
          recordingConfig: { autoRecordingGeneration: "ON" },
          transcriptionConfig: { autoTranscriptionGeneration: "ON" },
        },
      },
    }),
  });
  if (!space.res) {
    checks.push({
      name: "meet_api",
      ok: false,
      detail: `the Meet API call failed to reach Google (${space.error ?? "network error"})`,
    });
    return done();
  }
  if (!space.res.ok) {
    const body = (await space.res.text().catch(() => "")).slice(0, 500);
    const action = describeGoogleFailure(space.res.status, body);
    checks.push({ name: "meet_api", ok: false, detail: action });
    return done();
  }
  const data = (await space.res.json().catch(() => ({}))) as {
    name?: unknown;
    meetingUri?: unknown;
  };
  if (typeof data.name !== "string" || typeof data.meetingUri !== "string") {
    checks.push({
      name: "meet_api",
      ok: false,
      detail: "the Meet API answered without a space name or meeting link",
    });
    return done();
  }
  checks.push({
    name: "meet_api",
    ok: true,
    detail: "accepted a test space with auto-record and auto-transcript ON (not kept)",
  });

  if (!config.ONLINE_INTERVIEW_CALENDAR_SYNC) {
    checks.push({
      name: "calendar",
      ok: true,
      detail: "skipped (ONLINE_INTERVIEW_CALENDAR_SYNC is off)",
    });
    return done();
  }

  const calendarLogs: string[] = [];
  const calendarToken = await new GoogleAccessToken(
    CALENDAR_SCOPES,
    config,
    (line) => calendarLogs.push(line),
    fetchFn,
  ).get();
  if (!calendarToken) {
    checks.push({
      name: "calendar",
      ok: false,
      detail: calendarLogs.at(-1) ?? "Google refused the Calendar token exchange",
    });
    return done();
  }
  const calendar = await probe(fetchFn, CALENDAR_EVENTS_PROBE_URL, {
    method: "GET",
    headers: jsonHeaders(calendarToken),
  });
  if (!calendar.res) {
    checks.push({
      name: "calendar",
      ok: false,
      detail: `the Calendar API call failed to reach Google (${calendar.error ?? "network error"})`,
    });
    return done();
  }
  if (!calendar.res.ok) {
    const body = (await calendar.res.text().catch(() => "")).slice(0, 500);
    checks.push({
      name: "calendar",
      ok: false,
      detail: describeGoogleFailure(calendar.res.status, body),
    });
    return done();
  }
  checks.push({
    name: "calendar",
    ok: true,
    detail: "domain-wide delegation and the Calendar events API accepted the calendar scope",
  });
  return done();
}

export function formatMeetCredsDiagnosis(result: MeetCredsDiagnosis): string {
  const lines = [
    "[diagnose-meet-creds] checking the online-interview Google account (values are never printed)",
  ];
  for (const check of result.checks) {
    lines.push(`  ${check.name}: ${check.ok ? "ok" : "FAIL"} - ${check.detail}`);
  }
  lines.push(
    result.ok
      ? "[diagnose-meet-creds] OK: the account can create a recorded Meet space"
      : "[diagnose-meet-creds] FAILED: fix the check(s) above before enabling online-interview scheduling",
  );
  return lines.join("\n");
}
