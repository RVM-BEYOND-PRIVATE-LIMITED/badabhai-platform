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

const MEET_BASE = "https://meet.googleapis.com/v2";
/**
 * The `spaces.members` resource exists only on v2beta (verified on Campus: v2 answers an HTML 404,
 * v2beta a 401 JSON). Only the member calls use it; spaces and conference records stay on GA v2.
 */
const MEET_BETA_BASE = "https://meet.googleapis.com/v2beta";

/**
 * The scopes the service account holds through domain-wide delegation for Meet (the Campus list).
 * `meetings.conference.transcripts.readonly` is left out, as on Campus: the Workspace admin has not
 * granted it, and asking for it would fail the whole token. Transcripts are still generated into
 * the organizer's Drive.
 */
export const MEET_SCOPES = [
  "https://www.googleapis.com/auth/meetings.space.created",
  "https://www.googleapis.com/auth/meetings.space.readonly",
  "https://www.googleapis.com/auth/meetings.space.settings",
  "https://www.googleapis.com/auth/meetings.conference.media.readonly",
].join(" ");

export type MeetAccessType = "OPEN" | "TRUSTED" | "RESTRICTED";

export interface MeetSpace {
  /** Resource name, e.g. `spaces/AAAA…`: the key every later call uses. */
  readonly name: string;
  readonly meetingUri: string;
  readonly meetingCode: string;
}

export interface ConferenceRecord {
  readonly name: string;
  readonly startTime?: string;
  readonly endTime?: string;
  readonly space?: string;
}

export interface MeetRecording {
  readonly name: string;
  readonly state?: string;
  readonly driveDestination?: { readonly file?: string; readonly exportUri?: string };
}

type MeetConfig = Partial<
  Pick<
    ServerConfig,
    | "GOOGLE_CLIENT_EMAIL"
    | "GOOGLE_PRIVATE_KEY"
    | "GOOGLE_WORKSPACE_ORGANIZER_EMAIL"
    | "GOOGLE_MEET_ACCESS_TYPE"
  >
>;

/**
 * #3227 — the Google Meet REST API client, ported from the Campus job portal
 * (`lib/interviews/meet-rest-api-client.ts`), on the same service account. Every method is
 * BEST-EFFORT: on any failure it logs one line (ids, a status and the fix, never a key, a token or
 * an email) and answers null, so an interview is still saved and the caller degrades.
 */
@Injectable()
export class GoogleMeetClient {
  private readonly logger = new Logger(GoogleMeetClient.name);
  private readonly token: GoogleAccessToken;

  private readonly fetchFn: FetchLike;

  constructor(
    @Inject(SERVER_CONFIG) private readonly config: MeetConfig,
    // Tests bind a fake; the app binds none and uses the global fetch.
    @Optional() @Inject(GOOGLE_FETCH) fetchFn?: FetchLike,
  ) {
    this.fetchFn = fetchFn ?? ((url, init) => fetch(url, init));
    this.token = new GoogleAccessToken(
      MEET_SCOPES,
      config,
      (l) => this.logger.error(l),
      this.fetchFn,
    );
  }

  /** True when the three Google account settings are present. */
  get configured(): boolean {
    return isGoogleAccountConfigured(this.config);
  }

  /** The access type every interview space gets (default TRUSTED, the Campus default). */
  get accessType(): MeetAccessType {
    return this.config.GOOGLE_MEET_ACCESS_TYPE ?? "TRUSTED";
  }

  /** The organizer mailbox the spaces belong to (made a co-host of each). */
  get organizerEmail(): string | null {
    return this.config.GOOGLE_WORKSPACE_ORGANIZER_EMAIL ?? null;
  }

  /** Create a space with auto-record and auto-transcript ON (the interview defaults on Campus). */
  async createSpace(): Promise<MeetSpace | null> {
    const res = await this.call("/spaces", {
      method: "POST",
      body: JSON.stringify({
        config: {
          accessType: this.accessType,
          entryPointAccess: "ALL",
          artifactConfig: {
            recordingConfig: { autoRecordingGeneration: "ON" },
            transcriptionConfig: { autoTranscriptionGeneration: "ON" },
          },
        },
      }),
    });
    if (!res) return null;
    if (!res.ok) {
      // The single choke point: no space means no link AND no recording.
      this.logger.error(`meet spaces.create failed ${await failure(res)}`);
      return null;
    }
    const data = (await res.json()) as Partial<MeetSpace>;
    if (!data.name || !data.meetingUri) {
      this.logger.error("meet spaces.create answered without a name or a meeting link");
      return null;
    }
    return { name: data.name, meetingUri: data.meetingUri, meetingCode: data.meetingCode ?? "" };
  }

  /**
   * Allow an email into a space as a co-host. Already a member (409) counts as done. Needed for a
   * RESTRICTED space; harmless otherwise.
   */
  async addMember(spaceName: string, email: string): Promise<boolean> {
    const res = await this.call(
      `/${spaceName}/members`,
      { method: "POST", body: JSON.stringify({ email, role: "COHOST" }) },
      MEET_BETA_BASE,
    );
    if (!res) return false;
    if (res.ok || res.status === 409) return true;
    this.logger.warn(`meet members.create failed space=${spaceName} ${await failure(res)}`);
    return false;
  }

  /** The conference instances held in a space (the recording sweep's first read). */
  async listConferenceRecords(spaceName: string): Promise<ConferenceRecord[] | null> {
    const filter = encodeURIComponent(`space.name="${spaceName}"`);
    const res = await this.call(`/conferenceRecords?filter=${filter}`, { method: "GET" });
    if (!res) return null;
    if (!res.ok) {
      this.logger.warn(
        `meet conferenceRecords.list failed space=${spaceName} ${await failure(res)}`,
      );
      return null;
    }
    const data = (await res.json()) as { conferenceRecords?: ConferenceRecord[] };
    return data.conferenceRecords ?? [];
  }

  /** The recordings of one conference (a Drive file once ready). */
  async listRecordings(conferenceRecordName: string): Promise<MeetRecording[] | null> {
    const res = await this.call(`/${conferenceRecordName}/recordings`, { method: "GET" });
    if (!res) return null;
    if (!res.ok) {
      this.logger.warn(`meet recordings.list failed ${await failure(res)}`);
      return null;
    }
    const data = (await res.json()) as { recordings?: MeetRecording[] };
    return data.recordings ?? [];
  }

  private async call(path: string, init: RequestInit, base = MEET_BASE): Promise<Response | null> {
    const token = await this.token.get();
    if (!token) return null;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), GOOGLE_REQUEST_TIMEOUT_MS);
    try {
      return await this.fetchFn(`${base}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        signal: controller.signal,
      });
    } catch (err) {
      this.logger.warn(`meet call failed (${errorName(err)})`);
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }
}

async function failure(res: Response): Promise<string> {
  const body = (await res.text().catch(() => "")).slice(0, 500);
  return describeGoogleFailure(res.status, body);
}
