import { describe, expect, it } from "vitest";
import type { ReactElement, ReactNode } from "react";

/**
 * PUBLIC `/j/<id>` JOB LANDING (#3196).
 *
 * Like the `/i/<code>` page it is a Server Component, rendered to an element
 * tree and walked. The properties that matter:
 *  - a valid posting id offers an `intent://` URL that opens the app at the job
 *    and falls back to the Play Store;
 *  - a malformed id never becomes a dead `badabhai://j/...` — it goes straight
 *    to the Play Store;
 *  - the page is plain anchors, no client JavaScript (a ₹7k phone on 3G).
 */

const { default: JobLandingPage } = await import("./page");

const JOB = "11111111-1111-4111-8111-111111111111";

function findAllByTag(node: ReactNode, tag: string, acc: ReactElement[] = []): ReactElement[] {
  if (node === null || node === undefined || typeof node !== "object") return acc;
  if (Array.isArray(node)) {
    node.forEach((c) => findAllByTag(c, tag, acc));
    return acc;
  }
  const el = node as ReactElement<{ children?: ReactNode }>;
  if (el.type === tag) acc.push(el);
  if (el.props && "children" in el.props) findAllByTag(el.props.children, tag, acc);
  return acc;
}

function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  const el = node as ReactElement<{ children?: ReactNode }>;
  return el.props && "children" in el.props ? textOf(el.props.children) : "";
}

const render = (id: string) =>
  JobLandingPage({ params: Promise.resolve({ id }) }) as Promise<ReactElement>;

describe("/j/[id] — a valid posting opens the app, with a store fallback", () => {
  it("renders the app-open intent and a Play Store button", async () => {
    const hrefs = findAllByTag(await render(JOB), "a").map(
      (a) => (a.props as { href: string }).href,
    );
    expect(hrefs).toHaveLength(2);
    expect(hrefs[0]).toContain(`intent://j/${JOB}`);
    expect(hrefs[0]).toContain("scheme=badabhai");
    expect(hrefs[0]).toContain("S.browser_fallback_url=https%3A%2F%2Fplay.google.com");
    expect(hrefs[1]).toBe(`https://play.google.com/store/apps/details?id=com.badabhai.workerapp`);
  });

  it("a MALFORMED id never becomes a dead deep link — it goes to the Play Store", async () => {
    const hrefs = findAllByTag(await render("not-a-job"), "a").map(
      (a) => (a.props as { href: string }).href,
    );
    expect(hrefs.join(" ")).not.toContain("intent://");
    expect(hrefs.join(" ")).not.toContain("not-a-job");
    expect(hrefs[0]).toContain("play.google.com/store/apps/details?id=");
  });
});

describe("/j/[id] — worker persona copy (Hinglish, aap-form)", () => {
  it("uses aap-form, no banned address forms, no exclamation, no emoji", async () => {
    const txt = textOf(await render(JOB));
    expect(txt.toLowerCase()).toContain("aap");
    for (const banned of ["bhaiya", "beta", "behen", "yaar"]) {
      expect(txt.toLowerCase()).not.toContain(banned);
    }
    expect(txt.toLowerCase()).not.toMatch(/\b(tu|tum|tumhara|tumhe)\b/);
    expect(txt.replace(/BadaBhai/g, "")).not.toMatch(/\bbhai\b/i);
    expect(txt).not.toContain("!");
    expect(txt).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("carries zero client JavaScript — plain anchors only", async () => {
    const tree = await render(JOB);
    for (const a of findAllByTag(tree, "a")) {
      const props = a.props as Record<string, unknown>;
      expect(typeof props.href).toBe("string");
      for (const handler of ["onClick", "onSubmit", "onChange", "onTouchStart"]) {
        expect(props[handler], handler).toBeUndefined();
      }
    }
    const json = JSON.stringify(tree);
    expect(json).not.toContain("onClick");
    expect(json).not.toContain("useState");
  });
});
