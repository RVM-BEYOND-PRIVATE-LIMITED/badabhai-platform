import "reflect-metadata";
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { MEET_SCOPES } from "./google-meet.client";
import { CALENDAR_SCOPES } from "./google-calendar.client";
import { diagnoseMeetCreds, formatMeetCredsDiagnosis } from "./meet-creds-diagnose";

/**
 * #3227 — the "check the Google credentials" command. Google is a fake fetch; the RSA key is
 * generated here (never a real one), and no test ever prints or logs a secret.
 */
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const ENV = {
  GOOGLE_CLIENT_EMAIL: "svc@fake-project.iam.gserviceaccount.com",
  GOOGLE_PRIVATE_KEY: PEM.replace(/\n/g, "\\n"),
  GOOGLE_WORKSPACE_ORGANIZER_EMAIL: "interviews@fake-domain.test",
  GOOGLE_MEET_ACCESS_TYPE: "TRUSTED",
  ONLINE_INTERVIEW_CALENDAR_SYNC: "false",
  ONLINE_INTERVIEWS_ROLLOUT: "pilot",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function fakeGoogle(route: (url: string, init: RequestInit) => Response) {
  return vi.fn(async (url: string, init: RequestInit) =>
    url.startsWith("https://oauth2.googleapis.com/token")
      ? json(200, { access_token: "tok-1", expires_in: 3600 })
      : route(url, init),
  );
}

describe("#3227 diagnose-meet-creds", () => {
  it("missing settings: names the env variables, makes no Google call, never prints a value", async () => {
    const fetchFn = vi.fn();
    const result = await diagnoseMeetCreds({}, fetchFn);

    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.name === "config")?.detail).toContain("GOOGLE_CLIENT_EMAIL");
    expect(result.checks.find((c) => c.name === "config")?.detail).toContain("GOOGLE_PRIVATE_KEY");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("invalid settings (a bad access type): refused before any Google call", async () => {
    const fetchFn = vi.fn();
    const result = await diagnoseMeetCreds({ ...ENV, GOOGLE_MEET_ACCESS_TYPE: "trusted" }, fetchFn);

    expect(result.ok).toBe(false);
    expect(result.checks[0]).toMatchObject({ name: "config", ok: false });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("a key that cannot sign: fails on private_key before any network call", async () => {
    const fetchFn = vi.fn();
    const result = await diagnoseMeetCreds({ ...ENV, GOOGLE_PRIVATE_KEY: "not a pem" }, fetchFn);

    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.name === "private_key")).toMatchObject({ ok: false });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("all green: settings, key, Meet token, a test space, calendar skipped when off", async () => {
    let spaceBody: Record<string, unknown> = {};
    const fetchFn = fakeGoogle((url, init) => {
      expect(url).toBe("https://meet.googleapis.com/v2/spaces");
      expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-1");
      spaceBody = JSON.parse(String(init.body));
      return json(200, {
        name: "spaces/probe",
        meetingUri: "https://meet.google.com/aaa-bbbb-ccc",
        meetingCode: "aaa-bbbb-ccc",
      });
    });
    const result = await diagnoseMeetCreds(ENV, fetchFn);
    const text = formatMeetCredsDiagnosis(result);

    expect(result.ok).toBe(true);
    expect(result.checks.map((c) => [c.name, c.ok])).toEqual([
      ["settings", true],
      ["config", true],
      ["private_key", true],
      ["meet_token", true],
      ["meet_api", true],
      ["calendar", true],
    ]);
    expect(spaceBody).toEqual({
      config: {
        accessType: "TRUSTED",
        entryPointAccess: "ALL",
        artifactConfig: {
          recordingConfig: { autoRecordingGeneration: "ON" },
          transcriptionConfig: { autoTranscriptionGeneration: "ON" },
        },
      },
    });
    // Off: no calendar token, no calendar call.
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(result.checks.at(-1)?.detail).toContain("skipped");
    // No secret, token, assertion or email in the output.
    expect(text).not.toMatch(/PRIVATE KEY|tok-1|eyJ|svc@|interviews@/);
  });

  it("calendar sync on: also checks the Calendar scope and API", async () => {
    const urls: string[] = [];
    const fetchFn = fakeGoogle((url) => {
      urls.push(url);
      return url.includes("/calendars/primary/events")
        ? json(200, { items: [] })
        : json(200, { name: "spaces/probe", meetingUri: "https://meet.google.com/aaa" });
    });
    const result = await diagnoseMeetCreds(
      { ...ENV, ONLINE_INTERVIEW_CALENDAR_SYNC: "true" },
      fetchFn,
    );

    expect(result.ok).toBe(true);
    expect(result.checks.at(-1)).toMatchObject({ name: "calendar", ok: true });
    expect(urls).toContain(
      "https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=1",
    );
    const tokenCalls = fetchFn.mock.calls.filter((c) =>
      String(c[0]).startsWith("https://oauth2.googleapis.com/token"),
    );
    expect(tokenCalls).toHaveLength(2);
    const scopes = tokenCalls.map((c) => {
      const body = new URLSearchParams(String((c[1] as RequestInit).body));
      const assertion = body.get("assertion")!;
      const claims = JSON.parse(Buffer.from(assertion.split(".")[1]!, "base64url").toString());
      return claims.scope;
    });
    expect(scopes).toEqual([MEET_SCOPES, CALENDAR_SCOPES]);
  });

  it("a refused token exchange: fails with the fix and never the key or assertion", async () => {
    const fetchFn = vi.fn(async () => json(401, { error: "unauthorized_client" }));
    const result = await diagnoseMeetCreds(ENV, fetchFn);
    const text = formatMeetCredsDiagnosis(result);

    expect(result.ok).toBe(false);
    const tokenCheck = result.checks.find((c) => c.name === "meet_token")!;
    expect(tokenCheck.ok).toBe(false);
    expect(tokenCheck.detail).toMatch(/domain-wide delegation/);
    expect(text).not.toMatch(/PRIVATE KEY|eyJ/);
  });

  it("Meet API disabled: fails meet_api with the action that fixes it", async () => {
    const fetchFn = fakeGoogle(() =>
      json(403, { error: { message: "Google Meet API has not been used in project 123" } }),
    );
    const result = await diagnoseMeetCreds(ENV, fetchFn);

    expect(result.ok).toBe(false);
    const meetCheck = result.checks.find((c) => c.name === "meet_api")!;
    expect(meetCheck.ok).toBe(false);
    expect(meetCheck.detail).toMatch(/DISABLED.*\(123\)/);
  });

  it("calendar token refused while sync is on: fails calendar with the fix", async () => {
    let tokenCall = 0;
    const fetchFn = vi.fn(async (url: string) => {
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        tokenCall += 1;
        return tokenCall === 1
          ? json(200, { access_token: "tok-1", expires_in: 3600 })
          : json(403, { error: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" });
      }
      return json(200, { name: "spaces/probe", meetingUri: "https://meet.google.com/aaa" });
    });
    const result = await diagnoseMeetCreds(
      { ...ENV, ONLINE_INTERVIEW_CALENDAR_SYNC: "true" },
      fetchFn,
    );

    expect(result.ok).toBe(false);
    const calendar = result.checks.find((c) => c.name === "calendar")!;
    expect(calendar.ok).toBe(false);
    expect(calendar.detail).toMatch(/scope/i);
  });
});
