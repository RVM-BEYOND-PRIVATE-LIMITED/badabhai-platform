import { describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";

/**
 * #3178 (P-36) — terms, privacy, refunds, contact and the support address, in the footer every
 * page shares (app/layout.tsx): the sign-in page and every portal screen.
 */

// The root layout is rendered below; its theme pieces read hooks, cookies and the stylesheet.
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return { ...actual, useState: (init: unknown) => [init, vi.fn()], useEffect: () => undefined };
});
vi.mock("../app/globals.css", () => ({}));
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const { SiteLinks } = await import("./site-links");
const { SUPPORT_EMAIL, SUPPORT_MAILTO } = await import("../lib/support");
const { SITE_PAGES, isSitePage, sitePageHref } = await import("../lib/site-links");

type El = ReactElement<{ children?: ReactNode } & Record<string, unknown>>;

function all(node: ReactNode, match: (el: El) => boolean, out: El[] = []): El[] {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    node.forEach((c) => all(c, match, out));
    return out;
  }
  const el = node as El;
  if (match(el)) out.push(el);
  if (el.props && "children" in el.props) all(el.props.children, match, out);
  return out;
}
function text(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  const el = node as El;
  return el.props ? text(el.props.children) : "";
}

describe("SiteLinks", () => {
  const links = all(SiteLinks(), (el) => el.type === "a");

  it("links Terms, Privacy, Refunds and Contact through the portal's /site/<page> redirect", () => {
    expect(links.slice(0, 4).map((a) => [text(a.props.children), a.props.href])).toEqual([
      ["Terms", "/site/terms"],
      ["Privacy", "/site/privacy"],
      ["Refunds", "/site/refund-policy"],
      ["Contact", "/site/contact"],
    ]);
  });

  it("opens those pages in a new tab, so a half-filled form is kept", () => {
    for (const a of links.slice(0, 4)) {
      expect(a.props.target).toBe("_blank");
      expect(String(a.props.rel)).toContain("noopener");
    }
  });

  it("names the support address as a real mail link", () => {
    const mail = links[4]!;
    expect(links).toHaveLength(5);
    expect(mail.props.href).toBe(SUPPORT_MAILTO);
    expect(text(mail.props.children)).toBe(SUPPORT_EMAIL);
  });

  it("is a labelled navigation landmark", () => {
    const nav = SiteLinks() as El;
    expect(nav.type).toBe("nav");
    expect(String(nav.props["aria-label"])).toMatch(/terms/i);
  });
});

describe("lib/site-links", () => {
  it("knows exactly the four public pages", () => {
    expect([...SITE_PAGES]).toEqual(["terms", "privacy", "refund-policy", "contact"]);
    expect(SITE_PAGES.every(isSitePage)).toBe(true);
    for (const other of ["careers", "", "Terms", "terms/"]) expect(isSitePage(other)).toBe(false);
    expect(sitePageHref("refund-policy")).toBe("/site/refund-policy");
  });
});

describe("the root layout's footer carries the links on every page", () => {
  it("renders SiteLinks inside .chrome-footer", async () => {
    const { default: RootLayout } = await import("../app/layout");
    const tree = (await RootLayout({ children: null })) as ReactElement;
    const footer = all(tree, (el) =>
      String(el.props?.className ?? "")
        .split(/\s+/)
        .includes("chrome-footer"),
    );
    expect(footer).toHaveLength(1);
    expect(all(footer[0]!.props.children, (el) => el.type === SiteLinks)).toHaveLength(1);
  });
});
