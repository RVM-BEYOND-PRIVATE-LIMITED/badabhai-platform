import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import type { ServerConfig } from "@badabhai/config";
import { CampusSsoClient } from "./campus-sso.client";
import { CampusSsoRefusal, CampusSsoUnavailable } from "./campus-sso.contract";

/**
 * #3240 / ADR-0074 — BadaBhai's token call to Campus. What it sends, how each Campus answer is read
 * (400 → this admin refused; 401/403 → OUR credential is wrong, an outage; 5xx → one retry with
 * the same Idempotency-Key), and that it never follows a redirect.
 */
const config = {
  CAMPUS_SSO_ISSUER: "https://jobs.rvmcad.org",
  CAMPUS_SSO_CLIENT_ID: "badabhai-admin",
  CAMPUS_SSO_REDIRECT_URI: "https://admin.badabhai.ai/auth/campus/callback",
  CAMPUS_SSO_CLIENT_SECRET: "c".repeat(40),
  CAMPUS_OUTBOUND_TIMEOUT_MS: 5000,
} as unknown as ServerConfig;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("CampusSsoClient.exchangeCode", () => {
  it("POSTs the agreed body with the client secret, never following a redirect", async () => {
    const fetchImpl = vi.fn(async () => json(200, { id_token: "a.b.c", token_type: "Bearer", expires_in: 300 }));
    const client = new CampusSsoClient(config, fetchImpl as unknown as typeof fetch);
    expect(await client.exchangeCode("the-code", "v".repeat(43))).toBe("a.b.c");
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://jobs.rvmcad.org/api/v1/sso/badabhai/token");
    expect(init.redirect).toBe("error");
    expect((init.headers as Record<string, string>)["x-service-token"]).toBe("c".repeat(40));
    expect(JSON.parse(init.body as string)).toEqual({
      grant_type: "authorization_code",
      code: "the-code",
      code_verifier: "v".repeat(43),
      redirect_uri: "https://admin.badabhai.ai/auth/campus/callback",
      client_id: "badabhai-admin",
    });
  });

  it("400 invalid_grant is this admin's refusal", async () => {
    const client = new CampusSsoClient(config, (async () => json(400, { error: "invalid_grant" })) as never);
    await expect(client.exchangeCode("x", "v".repeat(43))).rejects.toBeInstanceOf(CampusSsoRefusal);
  });

  it("401 / 403 is our credential being refused: unavailable, not a refusal", async () => {
    for (const status of [401, 403]) {
      const client = new CampusSsoClient(config, (async () => json(status, {})) as never);
      await expect(client.exchangeCode("x", "v".repeat(43))).rejects.toBeInstanceOf(CampusSsoUnavailable);
    }
  });

  it("a 5xx is retried once with the SAME Idempotency-Key", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json(502, {}))
      .mockResolvedValueOnce(json(200, { id_token: "a.b.c" }));
    const client = new CampusSsoClient(config, fetchImpl as unknown as typeof fetch);
    expect(await client.exchangeCode("x", "v".repeat(43))).toBe("a.b.c");
    const keys = fetchImpl.mock.calls.map(
      (c) => ((c as unknown as [string, RequestInit])[1].headers as Record<string, string>)["idempotency-key"],
    );
    expect(keys[0]).toBe(keys[1]);
  });

  it("no client secret configured: unavailable, and Campus is never called", async () => {
    const fetchImpl = vi.fn();
    const client = new CampusSsoClient(
      { ...config, CAMPUS_SSO_CLIENT_SECRET: undefined } as unknown as ServerConfig,
      fetchImpl as unknown as typeof fetch,
    );
    await expect(client.exchangeCode("x", "v".repeat(43))).rejects.toBeInstanceOf(CampusSsoUnavailable);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
