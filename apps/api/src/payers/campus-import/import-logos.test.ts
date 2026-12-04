import { describe, expect, it, vi } from "vitest";
import type { CampusBundle } from "./bundle.schema";
import { importLogos, logoLinkAllowed, type LogoImportDeps } from "./import-logos";

/** #3121 — Campus logos copied into BadaBhai's private bucket: never overwrite, never fatal. */

const PAYER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PAYER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const GOOD = "https://abcd.supabase.co/storage/v1/object/public/company_logo/a.png";

function bundleWith(logos: Record<string, string | null>): CampusBundle {
  return {
    companies: Object.entries(logos).map(([id, logo]) => ({
      source_id: id,
      profile: { logo_url: logo },
    })),
  } as unknown as CampusBundle;
}

function deps(over: Partial<LogoImportDeps> = {}) {
  const d = {
    bucket: "company-logos",
    fetchLogo: vi.fn(async () => ({ bytes: Buffer.from([1, 2, 3]), contentType: "image/png" })),
    upload: vi.fn(async () => undefined),
    hasLogo: vi.fn(async () => false),
    record: vi.fn(async () => undefined),
    ...over,
  };
  return d;
}

describe("logoLinkAllowed", () => {
  it("allows only https links on a Supabase host", () => {
    expect(logoLinkAllowed(GOOD)).toBe(true);
    expect(logoLinkAllowed("http://abcd.supabase.co/x.png")).toBe(false);
    expect(logoLinkAllowed("https://evil.example.com/x.png")).toBe(false);
    expect(logoLinkAllowed("https://supabase.co.evil.com/x.png")).toBe(false);
    expect(logoLinkAllowed("not a url")).toBe(false);
  });
});

describe("importLogos", () => {
  it("copies a placed company's logo into its own folder and records it", async () => {
    const d = deps();
    const out = await importLogos(d, bundleWith({ c1: GOOD }), new Map([["c1", PAYER_A]]));
    expect(out).toEqual({ copied: 1 });
    const calls = (d.upload as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    const [key, , type, bucket] = calls[0] as [string, Buffer, string, string];
    expect(key.startsWith(`company-logos/${PAYER_A}/`)).toBe(true);
    expect(key.endsWith(".png")).toBe(true);
    expect([type, bucket]).toEqual(["image/png", "company-logos"]);
    expect(d.record).toHaveBeenCalledWith(PAYER_A, {
      storageKey: key,
      contentType: "image/png",
      sizeBytes: 3,
    });
  });

  it("never overwrites an existing logo, and skips companies that were not placed", async () => {
    const d = deps({ hasLogo: vi.fn(async () => true) });
    const out = await importLogos(d, bundleWith({ c1: GOOD, c2: GOOD }), new Map([["c1", PAYER_A]]));
    expect(out).toEqual({ kept_existing: 1 });
    expect(d.fetchLogo).not.toHaveBeenCalled();
  });

  it("refuses a non-Supabase link without fetching it, and counts empty logos", async () => {
    const d = deps();
    const out = await importLogos(
      d,
      bundleWith({ c1: "https://evil.example.com/x.png", c2: null }),
      new Map([
        ["c1", PAYER_A],
        ["c2", PAYER_B],
      ]),
    );
    expect(out).toEqual({ link_refused: 1, no_logo: 1 });
    expect(d.fetchLogo).not.toHaveBeenCalled();
  });

  it("counts a failed fetch, a wrong type, a too-big file and a failed upload, and never throws", async () => {
    const cases: [Partial<LogoImportDeps>, string][] = [
      [{ fetchLogo: vi.fn(async () => null) }, "fetch_failed"],
      [{ fetchLogo: vi.fn(async () => ({ bytes: Buffer.from([1]), contentType: "image/svg+xml" })) }, "wrong_type"],
      [
        { fetchLogo: vi.fn(async () => ({ bytes: Buffer.alloc(1_048_577), contentType: "image/png" })) },
        "too_big",
      ],
      [{ upload: vi.fn(async () => Promise.reject(new Error("storage down"))) }, "upload_failed"],
    ];
    for (const [over, outcome] of cases) {
      const d = deps(over);
      const out = await importLogos(d, bundleWith({ c1: GOOD }), new Map([["c1", PAYER_A]]));
      expect(out).toEqual({ [outcome]: 1 });
      if (outcome !== "upload_failed") expect(d.upload).not.toHaveBeenCalled();
      expect(d.record).not.toHaveBeenCalled();
    }
  });
});
