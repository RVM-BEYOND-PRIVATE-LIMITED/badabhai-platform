import "reflect-metadata";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { GoogleCalendarClient, eventBody, interviewEventId } from "./google-calendar.client";
import { GoogleMeetClient, MEET_SCOPES } from "./google-meet.client";
import {
  GoogleAccessToken,
  explainGoogleApiError,
  normalizePrivateKey,
  signServiceAccountJwt,
} from "./google-service-account";

/**
 * #3227 — the Google service-account token and the Meet / Calendar clients, ported from the Campus
 * job portal. Google is a fake `fetch`; the key is generated here (never a real one).
 */
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const CONFIG = {
  GOOGLE_CLIENT_EMAIL: "svc@fake-project.iam.gserviceaccount.com",
  GOOGLE_PRIVATE_KEY: PEM.replace(/\n/g, "\\n"), // as pasted into a secret: one escaped line
  GOOGLE_WORKSPACE_ORGANIZER_EMAIL: "interviews@fake-domain.test",
  GOOGLE_MEET_ACCESS_TYPE: "TRUSTED" as const,
  ONLINE_INTERVIEW_CALENDAR_SYNC: true,
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** A fake Google: the token endpoint answers a token; every other call is answered by `route`. */
function fakeGoogle(route: (url: string, init: RequestInit) => Response) {
  return vi.fn(async (url: string, init: RequestInit) =>
    url.startsWith("https://oauth2.googleapis.com/token")
      ? json(200, { access_token: "tok-1", expires_in: 3600 })
      : route(url, init),
  );
}

describe("the service-account JWT (RS256, domain-wide delegation)", () => {
  it("signs iss / sub / aud / scope / exp and verifies with the account's public key", () => {
    const jwt = signServiceAccountJwt({
      clientEmail: CONFIG.GOOGLE_CLIENT_EMAIL,
      privateKeyPem: normalizePrivateKey(CONFIG.GOOGLE_PRIVATE_KEY),
      subject: CONFIG.GOOGLE_WORKSPACE_ORGANIZER_EMAIL,
      scopes: MEET_SCOPES,
      nowSeconds: 1_800_000_000,
    });
    const [h, c, s] = jwt.split(".");
    const claims = JSON.parse(Buffer.from(c!, "base64url").toString());
    expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({
      alg: "RS256",
      typ: "JWT",
    });
    expect(claims).toEqual({
      iss: CONFIG.GOOGLE_CLIENT_EMAIL,
      sub: CONFIG.GOOGLE_WORKSPACE_ORGANIZER_EMAIL,
      aud: "https://oauth2.googleapis.com/token",
      scope: MEET_SCOPES,
      iat: 1_800_000_000,
      exp: 1_800_003_600,
    });
    const verify = createVerify("RSA-SHA256");
    verify.update(`${h}.${c}`);
    expect(verify.verify(publicKey, Buffer.from(s!, "base64url"))).toBe(true);
  });

  it("normalises a quoted, \\n-escaped key into a real PEM", () => {
    expect(normalizePrivateKey(`"${CONFIG.GOOGLE_PRIVATE_KEY}"`)).toBe(PEM);
  });

  it("caches the token per scope set and re-fetches only near expiry", async () => {
    let now = 1_000_000;
    const fetchFn = fakeGoogle(() => json(200, {}));
    const token = new GoogleAccessToken(
      "s1",
      CONFIG,
      () => undefined,
      fetchFn,
      () => now,
    );
    expect(await token.get()).toBe("tok-1");
    expect(await token.get()).toBe("tok-1");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now += 3600 * 1000; // past expiry
    await token.get();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("no settings: no token and no call to Google", async () => {
    const fetchFn = vi.fn();
    const token = new GoogleAccessToken("s1", {}, () => undefined, fetchFn);
    expect(await token.get()).toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("a refused exchange logs the FIX, never the key or the assertion", async () => {
    const lines: string[] = [];
    const fetchFn = vi.fn(async () => json(401, { error: "unauthorized_client" }));
    const token = new GoogleAccessToken("s1", CONFIG, (l) => lines.push(l), fetchFn);
    expect(await token.get()).toBeNull();
    expect(lines.join(" ")).toMatch(/domain-wide delegation/);
    expect(lines.join(" ")).not.toMatch(/PRIVATE KEY|eyJ/);
  });

  it("names the action for a disabled API, a scope gap and an unknown error", () => {
    expect(explainGoogleApiError(403, "Meet API has not been used in project 123")).toMatch(
      /DISABLED.*\(123\)/,
    );
    expect(explainGoogleApiError(403, "ACCESS_TOKEN_SCOPE_INSUFFICIENT")).toMatch(/scope/);
    expect(explainGoogleApiError(500, "boom")).toBeNull();
  });
});

describe("GoogleMeetClient (the Campus Meet REST calls)", () => {
  it("creates a space with the access type and auto-record + auto-transcript ON", async () => {
    let sent: Record<string, unknown> = {};
    const fetchFn = fakeGoogle((url, init) => {
      expect(url).toBe("https://meet.googleapis.com/v2/spaces");
      expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-1");
      sent = JSON.parse(String(init.body));
      return json(200, {
        name: "spaces/abc",
        meetingUri: "https://meet.google.com/abc-defg-hij",
        meetingCode: "abc-defg-hij",
      });
    });
    const meet = new GoogleMeetClient(CONFIG, fetchFn);
    expect(await meet.createSpace()).toEqual({
      name: "spaces/abc",
      meetingUri: "https://meet.google.com/abc-defg-hij",
      meetingCode: "abc-defg-hij",
    });
    expect(sent).toEqual({
      config: {
        accessType: "TRUSTED",
        entryPointAccess: "ALL",
        artifactConfig: {
          recordingConfig: { autoRecordingGeneration: "ON" },
          transcriptionConfig: { autoTranscriptionGeneration: "ON" },
        },
      },
    });
  });

  it("a failed create answers null (the caller refuses the interview)", async () => {
    const meet = new GoogleMeetClient(
      CONFIG,
      fakeGoogle(() => json(403, { error: "PERMISSION_DENIED" })),
    );
    expect(await meet.createSpace()).toBeNull();
  });

  it("adds members on v2beta; an existing member (409) counts as added", async () => {
    const urls: string[] = [];
    const fetchFn = fakeGoogle((url) => {
      urls.push(url);
      return json(409, {});
    });
    const meet = new GoogleMeetClient(CONFIG, fetchFn);
    expect(await meet.addMember("spaces/abc", "student@fake.test")).toBe(true);
    expect(urls).toEqual(["https://meet.googleapis.com/v2beta/spaces/abc/members"]);
  });

  it("lists conference records by space, and recordings of a record", async () => {
    const fetchFn = fakeGoogle((url) =>
      url.includes("/recordings")
        ? json(200, {
            recordings: [
              { name: "r1", driveDestination: { file: "f1", exportUri: "https://drive/x" } },
            ],
          })
        : json(200, {
            conferenceRecords: [
              { name: "conferenceRecords/c1", startTime: "2026-12-15T06:00:00Z" },
            ],
          }),
    );
    const meet = new GoogleMeetClient(CONFIG, fetchFn);
    expect(await meet.listConferenceRecords("spaces/abc")).toHaveLength(1);
    expect(decodeURIComponent(fetchFn.mock.calls[1]![0])).toContain(
      'filter=space.name="spaces/abc"',
    );
    expect(
      (await meet.listRecordings("conferenceRecords/c1"))?.[0]?.driveDestination?.exportUri,
    ).toBe("https://drive/x");
  });
});

describe("GoogleCalendarClient (off unless switched on)", () => {
  const input = {
    interviewId: "11111111-2222-4333-8444-555555555555",
    jobTitle: "CNC Operator",
    companyName: "Fake Industries",
    startAt: new Date("2026-12-15T06:00:00.000Z"),
    durationMinutes: 45,
    meetingUrl: "https://meet.google.com/abc",
    attendees: ["Student@Fake.test", "hr@fake.test", "student@fake.test"],
  };

  it("does nothing while ONLINE_INTERVIEW_CALENDAR_SYNC is off", async () => {
    const fetchFn = vi.fn();
    const cal = new GoogleCalendarClient(
      { ...CONFIG, ONLINE_INTERVIEW_CALENDAR_SYNC: false },
      fetchFn,
    );
    expect(await cal.upsert(input)).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("inserts, and on 409 patches the same derived event id", async () => {
    const methods: string[] = [];
    const fetchFn = fakeGoogle((_url, init) => {
      methods.push(String(init.method));
      return init.method === "POST" ? json(409, {}) : json(200, {});
    });
    const cal = new GoogleCalendarClient(CONFIG, fetchFn);
    expect(await cal.upsert(input)).toBe(true);
    expect(methods).toEqual(["POST", "PATCH"]);
    expect(fetchFn.mock.calls[2]![0]).toContain(interviewEventId(input.interviewId));
  });

  it("the event: 45 minutes, deduplicated attendees, the recording notice, never a person's name", () => {
    const body = eventBody(input);
    expect(body.end.dateTime).toBe("2026-12-15T06:45:00.000Z");
    expect(body.attendees).toEqual([{ email: "student@fake.test" }, { email: "hr@fake.test" }]);
    expect(body.description).toContain("recorded");
    expect(interviewEventId(input.interviewId)).toMatch(/^bb[0-9a-v]+$/);
  });
});
