import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import type { ServerConfig } from "@badabhai/config";
import {
  CampusResumeLinkClient,
  CampusResumeLinkUnavailableError,
} from "./campus-resume-link.client";

/** #3119 item 5 — BadaBhai's call to Campus's résumé-link route, against a mocked Campus. */

const APP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const POSTING = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TOKEN = "t".repeat(40);
const SIGNED = "https://abc.supabase.co/storage/v1/object/sign/candidate-resumes/x.pdf?token=s";

function config(over: Partial<ServerConfig> = {}): ServerConfig {
  return {
    CAMPUS_JOBS_BASE_URL: "https://jobs.rvmcad.org/",
    CAMPUS_OUTBOUND_SERVICE_TOKEN: TOKEN,
    CAMPUS_OUTBOUND_TIMEOUT_MS: 5_000,
    ...over,
  } as ServerConfig;
}

function respond(status: number, body: unknown) {
  return vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
  );
}

const ok = (data: Record<string, unknown>) => ({ success: true, data });
const goodData = { url: SIGNED, expires_in: 600, content_type: "application/pdf" };

describe("CampusResumeLinkClient", () => {
  it("asks Campus's route with the token header, never following a redirect", async () => {
    const fetchImpl = respond(200, ok(goodData));
    const client = new CampusResumeLinkClient(config(), fetchImpl as never);
    const res = await client.resumeLink(APP, POSTING);
    expect(res).toEqual({
      kind: "link",
      link: { url: SIGNED, expiresInSeconds: 600, contentType: "application/pdf" },
    });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(
      `https://jobs.rvmcad.org/api/v1/internal/badabhai/applications/${APP}/resume-link?job_posting_id=${POSTING}`,
    );
    expect(init).toMatchObject({
      method: "GET",
      redirect: "error",
      headers: { "x-service-token": TOKEN },
    });
    expect(init!.signal).toBeInstanceOf(AbortSignal);
  });

  it("Campus's NOT_FOUND is its one neutral refusal", async () => {
    const fetchImpl = respond(404, {
      success: false,
      error: { code: "NOT_FOUND", message: "Not found" },
    });
    const client = new CampusResumeLinkClient(config(), fetchImpl as never);
    expect(await client.resumeLink(APP, POSTING)).toEqual({ kind: "refused" });
  });

  it("an id that is not a uuid is refused without calling Campus", async () => {
    const fetchImpl = respond(200, ok(goodData));
    const client = new CampusResumeLinkClient(config(), fetchImpl as never);
    expect(await client.resumeLink("campus-app-1234", POSTING)).toEqual({ kind: "refused" });
    expect(await client.resumeLink(APP, "not-a-uuid")).toEqual({ kind: "refused" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("no token configured: fails closed and sends nothing", async () => {
    const fetchImpl = respond(200, ok(goodData));
    const client = new CampusResumeLinkClient(
      config({ CAMPUS_OUTBOUND_SERVICE_TOKEN: undefined }),
      fetchImpl as never,
    );
    await expect(client.resumeLink(APP, POSTING)).rejects.toMatchObject({
      failure: "not_configured",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ["a bare 404 (a wrong base URL)", 404, "<html>not found</html>", "http_status"],
    ["a 500", 500, { success: false, error: { code: "INTERNAL_ERROR" } }, "http_status"],
    ["a 401 (token not registered on Campus)", 401, { success: false }, "http_status"],
    ["a 403 (address not on Campus's list)", 403, { success: false }, "http_status"],
    ["an extra key in the data", 200, ok({ ...goodData, name: "Ramesh" }), "contract"],
    ["a plain-http link", 200, ok({ ...goodData, url: "http://abc.example/x" }), "contract"],
    ["a missing content type", 200, ok({ url: SIGNED, expires_in: 600 }), "contract"],
    ["a body that is not JSON", 200, "oops", "contract"],
    ["a body far too large", 200, "x".repeat(10_000), "contract"],
  ] as const)("%s → unavailable (%s), retryable", async (_label, status, body, failure) => {
    const client = new CampusResumeLinkClient(config(), respond(status, body) as never);
    const err = await client.resumeLink(APP, POSTING).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CampusResumeLinkUnavailableError);
    expect((err as CampusResumeLinkUnavailableError).failure).toBe(failure);
  });

  it("a timeout and a network failure are unavailable, and say which", async () => {
    const timeout = vi.fn(async () => {
      throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    });
    const network = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    for (const [impl, failure] of [
      [timeout, "timeout"],
      [network, "network"],
    ] as const) {
      const client = new CampusResumeLinkClient(config(), impl as never);
      await expect(client.resumeLink(APP, POSTING)).rejects.toMatchObject({ failure });
    }
  });

  it("the error never carries the link or the body", async () => {
    const client = new CampusResumeLinkClient(
      config(),
      respond(200, ok({ ...goodData, extra: "x" })) as never,
    );
    const err = (await client.resumeLink(APP, POSTING).catch((e: unknown) => e)) as Error;
    expect(err.message).not.toContain("supabase");
    expect(err.message).not.toContain("token=");
  });
});
