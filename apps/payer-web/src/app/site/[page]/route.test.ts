import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * `/site/<page>` (#3178, P-36) — the portal's links to the public site's terms, privacy policy,
 * refund policy and contact page. Each answers with a redirect to that page on MARKETING_SITE_URL
 * (server config, read at runtime); a page outside the four is a 404, so this never sends a visitor
 * anywhere else.
 */

/** The route with a fresh server config (it is read once per process). */
async function routeWith(marketingSiteUrl: string | undefined) {
  vi.resetModules();
  if (marketingSiteUrl === undefined)
    vi.stubEnv("MARKETING_SITE_URL", undefined as unknown as string);
  else vi.stubEnv("MARKETING_SITE_URL", marketingSiteUrl);
  return import("./route");
}
const get = async (mod: Awaited<ReturnType<typeof routeWith>>, page: string) =>
  mod.GET(new Request(`http://portal.test/site/${page}`), { params: Promise.resolve({ page }) });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/site/<page> — the public site's pages", () => {
  it.each(["terms", "privacy", "refund-policy", "contact"])(
    "%s → a temporary redirect to that page on MARKETING_SITE_URL",
    async (page) => {
      const res = await get(await routeWith("https://badabhai.ai"), page);
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toBe(`https://badabhai.ai/${page}`);
    },
  );

  it("an origin set with a path or a trailing slash still lands on the page", async () => {
    const res = await get(await routeWith("https://badabhai.ai/some/path/"), "terms");
    expect(res.headers.get("location")).toBe("https://badabhai.ai/terms");
  });

  it("unset, blank or not an http(s) address → the site's current address", async () => {
    for (const value of [undefined, "", "   ", "not a url", "ftp://files.example"]) {
      const res = await get(await routeWith(value), "privacy");
      expect(res.headers.get("location")).toBe("https://52-66-102-53.sslip.io/privacy");
    }
  });

  it("any other page is a plain 404 with no redirect", async () => {
    const mod = await routeWith("https://badabhai.ai");
    for (const page of ["careers", "", "..", "terms.html", "TERMS", "https:"]) {
      const res = await get(mod, page);
      expect(res.status).toBe(404);
      expect(res.headers.get("location")).toBeNull();
    }
  });
});
