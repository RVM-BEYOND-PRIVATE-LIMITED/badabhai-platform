import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { config, middleware } from "./middleware";
import { REQUEST_PATH_HEADER } from "./lib/return-path";

/**
 * #3178 (P-71) — the middleware records the page asked for in one request header, overwriting any
 * value the browser sent, and matches pages only.
 */

/** The request headers the middleware forwards (Next's `x-middleware-request-*` convention). */
function forwarded(res: Response, name: string): string | null {
  return res.headers.get(`x-middleware-request-${name}`);
}

describe("middleware — records the page asked for", () => {
  it("copies the path and query of an invite link", () => {
    const res = middleware(new NextRequest("https://payer.example/team/accept?token=abc"));
    expect(forwarded(res, REQUEST_PATH_HEADER)).toBe("/team/accept?token=abc");
  });

  it("drops Next's internal data-request parameter", () => {
    const res = middleware(new NextRequest("https://payer.example/postings?_rsc=abc12"));
    expect(forwarded(res, REQUEST_PATH_HEADER)).toBe("/postings");
  });

  it("overwrites a value the browser sent", () => {
    const res = middleware(
      new NextRequest("https://payer.example/dashboard", {
        headers: { [REQUEST_PATH_HEADER]: "https://elsewhere.example" },
      }),
    );
    expect(forwarded(res, REQUEST_PATH_HEADER)).toBe("/dashboard");
  });

  it("does not redirect or answer — the request continues", () => {
    const res = middleware(new NextRequest("https://payer.example/dashboard"));
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("location")).toBeNull();
  });
});

describe("middleware — matches pages only", () => {
  const matcher = new RegExp(`^${config.matcher[0]}$`);

  it.each([
    "/",
    "/dashboard",
    "/team/accept",
    "/postings/33333333-3333-4333-8333-333333333333/applicants",
  ])("matches the page %s", (path) => {
    expect(matcher.test(path)).toBe(true);
  });

  it.each(["/_next/static/chunks/main.js", "/health", "/icon.png", "/.well-known/assetlinks.json"])(
    "skips %s",
    (path) => {
      expect(matcher.test(path)).toBe(false);
    },
  );
});
