/**
 * #3227 — check the Google service account used for online interviews (ADR-0073).
 *
 *   pnpm --filter @badabhai/api build
 *   pnpm --filter @badabhai/api diagnose:meet-creds
 * (= node apps/api/dist/online-interviews/diagnose-meet-creds.cli.js)
 *
 * READ-ONLY for BadaBhai: reads the environment only, never the database. It exchanges the
 * service-account JWT for the Meet scopes and creates (and does not keep) one test Meet space with
 * auto-record + auto-transcript ON; with ONLINE_INTERVIEW_CALENDAR_SYNC on it also checks the
 * Calendar scope. Every value is read the way the api reads it. No key, token, assertion or email
 * address is printed. Exits 0 when every check passes and 1 otherwise.
 */
import { diagnoseMeetCreds, formatMeetCredsDiagnosis } from "./meet-creds-diagnose";

export const DIAGNOSE_MEET_CREDS_SCRIPT = "diagnose-meet-creds";

async function main(): Promise<number> {
  const result = await diagnoseMeetCreds(process.env);
  console.log(formatMeetCredsDiagnosis(result));
  return result.ok ? 0 : 1;
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(
        `[${DIAGNOSE_MEET_CREDS_SCRIPT}] failed: ${err instanceof Error ? err.name : "unknown"}`,
      );
      process.exit(1);
    },
  );
}
