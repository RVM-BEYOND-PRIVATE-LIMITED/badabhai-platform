import { describe, expect, it } from "vitest";
import {
  HSTS_MAX_AGE_SECONDS,
  contentSecurityPolicy,
  securityHeaders,
} from "../security-headers.mjs";

/**
 * Play launch PL-K24 (P-75) — the company website sends a content security policy on every path,
 * and HSTS from production builds. What each source is for is written in security-headers.mjs.
 */

function directivesOf(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(";").map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name!, sources] as const;
    }),
  );
}

function header(headers: Array<{ key: string; value: string }>, key: string): string | undefined {
  return headers.find((h) => h.key === key)?.value;
}

describe("the website's security headers (PL-K24)", () => {
  const production = securityHeaders({ production: true });
  const development = securityHeaders({ production: false });

  it("keeps every PAY-SEC-08 header", () => {
    for (const headers of [production, development]) {
      expect(header(headers, "X-Content-Type-Options")).toBe("nosniff");
      expect(header(headers, "X-Frame-Options")).toBe("DENY");
      expect(header(headers, "Referrer-Policy")).toBe("strict-origin-when-cross-origin");
      expect(header(headers, "Permissions-Policy")).toContain("camera=()");
      expect(header(headers, "Permissions-Policy")).toContain("microphone=(self)");
      expect(header(headers, "Permissions-Policy")).toContain(
        'payment=(self "https://checkout.razorpay.com" "https://api.razorpay.com")',
      );
      expect(header(headers, "X-DNS-Prefetch-Control")).toBe("off");
    }
  });

  it("sends a content security policy in production and in development", () => {
    expect(header(production, "Content-Security-Policy")).toBe(
      contentSecurityPolicy({ production: true }),
    );
    expect(header(development, "Content-Security-Policy")).toBe(
      contentSecurityPolicy({ production: false }),
    );
  });

  it("sends HSTS for one year, this host only, from production builds only", () => {
    expect(header(production, "Strict-Transport-Security")).toBe(`max-age=${HSTS_MAX_AGE_SECONDS}`);
    expect(HSTS_MAX_AGE_SECONDS).toBe(365 * 24 * 60 * 60);
    expect(header(production, "Strict-Transport-Security")).not.toMatch(/includeSubDomains|preload/);
    expect(header(development, "Strict-Transport-Security")).toBeUndefined();
  });

  it("each header is sent once", () => {
    for (const headers of [production, development]) {
      const keys = headers.map((h) => h.key.toLowerCase());
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe("the production content security policy (PL-K24)", () => {
  const csp = directivesOf(contentSecurityPolicy({ production: true }));

  it("loads everything from this site by default, and nothing as a plugin", () => {
    expect(csp.get("default-src")).toEqual(["'self'"]);
    expect(csp.get("object-src")).toEqual(["'none'"]);
    expect(csp.get("base-uri")).toEqual(["'self'"]);
  });

  it("is never framed", () => {
    expect(csp.get("frame-ancestors")).toEqual(["'none'"]);
  });

  it("runs scripts only from this site and Razorpay's checkout, and never eval in production", () => {
    expect(csp.get("script-src")).toEqual([
      "'self'",
      "'unsafe-inline'",
      "https://checkout.razorpay.com",
    ]);
  });

  it("lets the Razorpay payment window open, call home and post its forms", () => {
    expect(csp.get("frame-src")).toEqual(["https://*.razorpay.com"]);
    expect(csp.get("connect-src")).toEqual(["'self'", "https://*.razorpay.com"]);
    expect(csp.get("form-action")).toEqual(["'self'", "https://*.razorpay.com"]);
  });

  it("allows the web fonts the layout appends", () => {
    expect(csp.get("style-src")).toContain("https://fonts.googleapis.com");
    expect(csp.get("font-src")).toContain("https://fonts.gstatic.com");
  });

  it("allows a company logo from the storage host and blob previews", () => {
    expect(csp.get("img-src")).toEqual(["'self'", "data:", "blob:", "https:"]);
  });

  it("names every origin the app's own source loads from the browser", async () => {
    // The theme's font stylesheet and Razorpay's script are the two third-party URLs the browser
    // fetches; each must be allowed by the directive that governs it.
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const theme = readFileSync(join(__dirname, "lib", "theme.ts"), "utf8");
    expect(theme).toContain("https://fonts.googleapis.com/css2");
    const checkout = readFileSync(
      join(__dirname, "app", "(portal)", "credits", "razorpay-checkout.ts"),
      "utf8",
    );
    expect(checkout).toContain("https://checkout.razorpay.com/");
  });
});

describe("the development content security policy", () => {
  const csp = directivesOf(contentSecurityPolicy({ production: false }));

  it("adds only what the dev server needs to reload", () => {
    expect(csp.get("script-src")).toContain("'unsafe-eval'");
    expect(csp.get("connect-src")).toEqual(["'self'", "https://*.razorpay.com", "ws:", "wss:"]);
    expect(csp.get("frame-ancestors")).toEqual(["'none'"]);
  });
});
