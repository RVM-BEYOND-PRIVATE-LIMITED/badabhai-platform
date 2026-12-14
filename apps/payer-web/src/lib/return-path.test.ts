import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIGNED_IN_PATH,
  requestPathOf,
  safeReturnPath,
  signedInDestination,
  signInPath,
} from "./return-path";

/**
 * #3178 (P-71) — the page a company asked for survives sign-in, and only a same-site relative path
 * is ever used as the destination.
 */

const INVITE = "/team/accept?token=abc.DEF_123-xyz";
const APPLICANTS = "/postings/33333333-3333-4333-8333-333333333333/applicants?stage=shortlisted";

describe("safeReturnPath — same-site relative paths only", () => {
  it.each([
    [INVITE, INVITE],
    [APPLICANTS, APPLICANTS],
    ["/dashboard", "/dashboard"],
    ["/candidates?q=welder#top", "/candidates?q=welder#top"],
    ["/postings/../credits", "/credits"],
    ["/", "/"],
  ])("keeps %s", (raw, expected) => {
    expect(safeReturnPath(raw)).toBe(expected);
  });

  it.each([
    ["an absolute URL", "https://elsewhere.example/x"],
    ["a protocol-relative URL", "//elsewhere.example/x"],
    ["a scheme", "mailto:someone@example.com"],
    ["a backslash", "/\\elsewhere.example"],
    ["a backslash after the slash", "\\/elsewhere.example"],
    ["a tab", "/\t/elsewhere.example"],
    ["a newline", "/\n/elsewhere.example"],
    ["a space", "/ /elsewhere.example"],
    ["a relative path without a slash", "dashboard"],
    ["the sign-in page", "/login"],
    ["the sign-in page with a query", "/login?next=/dashboard"],
    ["below the sign-in page", "/login/anything"],
    ["an empty string", ""],
    ["a very long path", `/${"a".repeat(3000)}`],
    ["a number", 42],
    ["an array (a repeated query parameter)", ["/a", "/b"]],
    ["undefined", undefined],
  ])("refuses %s", (_name, raw) => {
    expect(safeReturnPath(raw)).toBeNull();
  });

  it("keeps an encoded slash encoded (it never becomes //)", () => {
    expect(safeReturnPath("/%2F%2Felsewhere.example")).toBe("/%2F%2Felsewhere.example");
  });
});

describe("signInPath — /login?next=<the page asked for>", () => {
  it("carries an invite link and an applicant link, encoded", () => {
    expect(signInPath(INVITE)).toBe(`/login?next=${encodeURIComponent(INVITE)}`);
    expect(signInPath(APPLICANTS)).toBe(`/login?next=${encodeURIComponent(APPLICANTS)}`);
  });

  it("is the plain sign-in page for nothing, the root, or an unsafe path", () => {
    expect(signInPath(null)).toBe("/login");
    expect(signInPath("/")).toBe("/login");
    expect(signInPath("//elsewhere.example")).toBe("/login");
  });

  it("round-trips: the login page reads back exactly the path asked for", () => {
    const next = new URL(signInPath(INVITE), "https://x.invalid").searchParams.get("next");
    expect(signedInDestination(next)).toBe(INVITE);
  });
});

describe("signedInDestination — the safe next, else the dashboard", () => {
  it("opens the page asked for", () => {
    expect(signedInDestination(INVITE)).toBe(INVITE);
  });

  it.each([undefined, null, "", "https://elsewhere.example", "//elsewhere.example", "/login"])(
    "falls back to the dashboard for %s",
    (raw) => {
      expect(signedInDestination(raw)).toBe(DEFAULT_SIGNED_IN_PATH);
    },
  );
});

describe("requestPathOf — what the middleware records", () => {
  it("keeps the path and query", () => {
    expect(requestPathOf("/team/accept", "?token=abc")).toBe("/team/accept?token=abc");
    expect(requestPathOf("/dashboard", "")).toBe("/dashboard");
  });

  it("drops Next's internal data-request parameter", () => {
    expect(requestPathOf("/postings", "?_rsc=1x2y3")).toBe("/postings");
    expect(requestPathOf("/candidates", "?q=welder&_rsc=1x2y3")).toBe("/candidates?q=welder");
  });
});
