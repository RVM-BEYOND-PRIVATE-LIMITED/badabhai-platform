import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../config/config.module";
import {
  GOOGLE_FETCH,
  GOOGLE_REQUEST_TIMEOUT_MS,
  GoogleAccessToken,
  describeGoogleFailure,
  errorName,
  isGoogleAccountConfigured,
  type FetchLike,
} from "./google-service-account";

const CALENDAR_BASE = "https://www.googleapis.com/calendar/v3";
/** Only the event scope, never all of `calendar`: this client touches only events it made. */
export const CALENDAR_SCOPES = "https://www.googleapis.com/auth/calendar.events";
const DISPLAY_TIMEZONE = "Asia/Kolkata";

export interface InterviewEventInput {
  /** The online interview's id: the event id is derived from it, so a reschedule patches. */
  readonly interviewId: string;
  readonly jobTitle: string;
  readonly companyName: string;
  readonly startAt: Date;
  readonly durationMinutes: number;
  readonly meetingUrl: string | null;
  /** The student's and the company's addresses: the interview lands on their calendars too. */
  readonly attendees: readonly string[];
}

type CalendarConfig = Partial<
  Pick<
    ServerConfig,
    | "GOOGLE_CLIENT_EMAIL"
    | "GOOGLE_PRIVATE_KEY"
    | "GOOGLE_WORKSPACE_ORGANIZER_EMAIL"
    | "ONLINE_INTERVIEW_CALENDAR_SYNC"
  >
>;

/**
 * #3227 — the interview on Google Calendar, ported from the Campus job portal
 * (`lib/interviews/google-calendar-client.ts`). OFF unless `ONLINE_INTERVIEW_CALENDAR_SYNC` is on,
 * because it needs the `calendar.events` scope in the Workspace grant; it signs its OWN token, so a
 * missing calendar grant never breaks Meet. `sendUpdates=all` makes Google email the attendees, in
 * addition to BadaBhai's own invite. Best-effort: a failure logs one line and answers false.
 */
@Injectable()
export class GoogleCalendarClient {
  private readonly logger = new Logger(GoogleCalendarClient.name);
  private readonly token: GoogleAccessToken;
  private readonly fetchFn: FetchLike;

  constructor(
    @Inject(SERVER_CONFIG) private readonly config: CalendarConfig,
    @Optional() @Inject(GOOGLE_FETCH) fetchFn?: FetchLike,
  ) {
    this.fetchFn = fetchFn ?? ((url, init) => fetch(url, init));
    this.token = new GoogleAccessToken(
      CALENDAR_SCOPES,
      config,
      (l) => this.logger.error(l),
      this.fetchFn,
    );
  }

  get enabled(): boolean {
    return (
      this.config.ONLINE_INTERVIEW_CALENDAR_SYNC === true && isGoogleAccountConfigured(this.config)
    );
  }

  /** Create the event, or move it when it already exists (insert, then patch on 409). */
  async upsert(input: InterviewEventInput): Promise<boolean> {
    if (!this.enabled) return false;
    const id = interviewEventId(input.interviewId);
    const res = await this.call(`/calendars/primary/events?sendUpdates=all`, {
      method: "POST",
      body: JSON.stringify({ id, ...eventBody(input) }),
    });
    if (!res) return false;
    if (res.ok) return true;
    if (res.status === 409) {
      const patch = await this.call(`/calendars/primary/events/${id}?sendUpdates=all`, {
        method: "PATCH",
        body: JSON.stringify(eventBody(input)),
      });
      if (patch?.ok) return true;
      if (patch) this.logger.warn(`calendar events.patch failed ${await failure(patch)}`);
      return false;
    }
    this.logger.warn(`calendar events.insert failed ${await failure(res)}`);
    return false;
  }

  /** Remove the event (cancelled interview). Already gone (404 / 410) counts as done. */
  async cancel(interviewId: string): Promise<boolean> {
    if (!this.enabled) return false;
    const res = await this.call(
      `/calendars/primary/events/${interviewEventId(interviewId)}?sendUpdates=all`,
      { method: "DELETE" },
    );
    if (!res) return false;
    if (res.ok || res.status === 404 || res.status === 410) return true;
    this.logger.warn(`calendar events.delete failed ${await failure(res)}`);
    return false;
  }

  private async call(path: string, init: RequestInit): Promise<Response | null> {
    const token = await this.token.get();
    if (!token) return null;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), GOOGLE_REQUEST_TIMEOUT_MS);
    try {
      return await this.fetchFn(`${CALENDAR_BASE}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        signal: controller.signal,
      });
    } catch (err) {
      this.logger.warn(`calendar call failed (${errorName(err)})`);
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }
}

/**
 * A stable event id per interview (Calendar ids are base32hex: lowercase a-v and 0-9). A uuid
 * without dashes fits, and the `bb` prefix keeps BadaBhai's apart from Campus's `rvm` ones.
 */
export function interviewEventId(interviewId: string): string {
  return `bb${interviewId.replace(/-/g, "").toLowerCase()}`;
}

export function eventBody(input: InterviewEventInput) {
  const end = new Date(input.startAt.getTime() + input.durationMinutes * 60_000);
  const attendees = [
    ...new Set(input.attendees.map((e) => e.trim().toLowerCase()).filter(Boolean)),
  ].map((email) => ({ email }));
  return {
    summary: `Interview — ${input.jobTitle}`,
    description: [
      `Online interview for ${input.jobTitle} at ${input.companyName}.`,
      input.meetingUrl ? `Join: ${input.meetingUrl}` : null,
      "This interview is recorded.",
      "— Scheduled by BadaBhai.",
    ]
      .filter(Boolean)
      .join("\n"),
    location: input.meetingUrl ?? undefined,
    start: { dateTime: input.startAt.toISOString(), timeZone: DISPLAY_TIMEZONE },
    end: { dateTime: end.toISOString(), timeZone: DISPLAY_TIMEZONE },
    attendees,
    guestsCanModify: false,
    guestsCanInviteOthers: false,
    reminders: { useDefault: true },
  };
}

async function failure(res: Response): Promise<string> {
  const body = (await res.text().catch(() => "")).slice(0, 400);
  return describeGoogleFailure(res.status, body);
}
