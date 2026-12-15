import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import HomePage from "./page";
import { PORTALS } from "../site-config";

/**
 * HomePage is a pure Server Component (no hooks, no client state) — rendered here via
 * `react-dom/server` in plain "node", same pattern the rest of the monorepo uses for a
 * static page (no jsdom/RTL needed).
 */
describe("HomePage", () => {
  const html = renderToStaticMarkup(<HomePage />);

  it("renders the hero headline and value proposition", () => {
    expect(html).toContain("Skilled workers. Verified employers. Matched by AI.");
    expect(html).toContain("no resume required");
    expect(html).toContain("BadaBhai is a product of BadaBhai Labs Private Limited.");
  });

  it("has no visible skip link (removed at the owner's request)", () => {
    expect(html).not.toContain("Skip to content");
  });

  it("represents both audiences with a labelled section each", () => {
    expect(html).toContain('id="workers"');
    expect(html).toContain('id="for-workers-title"');
    expect(html).toContain("For workers");
    expect(html).toContain('id="employers"');
    expect(html).toContain('id="for-employers-title"');
    expect(html).toContain("For employers");
  });

  it("never claims a worker's contact is shown before an employer unlocks it", () => {
    expect(html).toContain("faceless until you choose to unlock");
    expect(html).not.toMatch(/instant(ly)? (see|contact|call)/i);
  });

  it("CTA links are real hrefs (internal or live portal), never a dead '#' placeholder", () => {
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1] ?? "");
    const ctaHrefs = hrefs.filter((h) => h !== "#main-content" && h !== "/");
    expect(ctaHrefs.length).toBeGreaterThan(0);
    for (const href of ctaHrefs) {
      expect(href).not.toBe("#");
      expect(
        href.startsWith("/") ||
          href.startsWith("#") ||
          href.startsWith("mailto:") ||
          href.startsWith("tel:") ||
          href.startsWith("https://"),
      ).toBe(true);
    }
    expect(hrefs).toContain("/workers");
  });

  it("employer CTA + header/footer route to the live Company portal only", () => {
    const html = renderToStaticMarkup(<HomePage />);
    expect(html).toContain(PORTALS.payerUrl);
    expect(html).toContain("Company login");
    // BBF-SEC-012 — the staff/admin portal is never advertised publicly.
    expect(html).not.toContain("Admin login");
    expect(html).not.toContain("admin.52-66-102-53.sslip.io");
  });

  it("footer states the consent invariant and carries real support channels", () => {
    expect(html).toContain("collected with consent");
    // Razorpay compliance: verifiable operational channels (domain-matched email + phone).
    expect(html).toContain("mailto:it@rvmcad.org");
    expect(html).toContain("tel:");
  });

  it("footer links every Razorpay-mandatory page (1 click from homepage)", () => {
    for (const href of ["/pricing", "/contact", "/terms", "/privacy", "/refund-policy", "/delivery-policy"]) {
      expect(html).toContain(`href="${href}"`);
    }
  });

  it("shows INR pricing with GST disclosure on the landing section", () => {
    expect(html).toContain("₹");
    expect(html).toContain("GST");
  });

  it("renders exactly one h1 (single clear page title, WCAG heading structure)", () => {
    const h1Count = (html.match(/<h1[ >]/g) ?? []).length;
    expect(h1Count).toBe(1);
  });

  it("renders the refreshed landing sections and campaign copy", () => {
    for (const copy of [
      "Sahi kaam. Sahi banda.",
      "Built for the people who build India",
      "Teen kadam, kaam shuru",
      "Bharosa by design",
      "Awaaz se profile. Skill se match.",
    ]) {
      expect(html).toContain(copy);
    }
  });

  it("gives every code-drawn product visual an accessible name", () => {
    const labels = [...html.matchAll(/role="img"[^>]*aria-label="([^"]+)"/g)].map((m) => m[1] ?? "");
    expect(labels.some((label) => label.startsWith("BadaBhai product preview"))).toBe(true);
    expect(labels.filter((label) => label.startsWith("Product preview:")).length).toBeGreaterThanOrEqual(2);
  });


  it("ships licensed workshop photography with alt text, responsive sources and credits", () => {
    const html = renderToStaticMarkup(<HomePage />);
    // Three photographs: hero (eager) + two below-fold lazy story photos.
    const images = [...html.matchAll(/<img[^>]*>/g)].map((m) => m[0]);
    expect(images).toHaveLength(3);
    for (const img of images) {
      expect(img).toMatch(/alt="[^"]{15,}"/);
      expect(img).toContain('width="');
      expect(img).toContain('height="');
    }
    expect(images.filter((img) => img.includes('loading="lazy"'))).toHaveLength(2);
    const heroImg = images.find((img) => img.includes("CNC machine operator"))!;
    expect(heroImg).toContain('loading="eager"');
    expect(heroImg.toLowerCase()).toContain('fetchpriority="high"');
    // AVIF + WebP sources for every photo; JPEG fallback on the img.
    expect((html.match(/<source type="image\/avif"/g) ?? []).length).toBe(3);
    expect((html.match(/<source type="image\/webp"/g) ?? []).length).toBe(3);
    expect(html).toContain("/images/landing/hero-cnc-operator-");
    expect(html).toContain("/images/landing/welder-sparks-");
    expect(html).toContain("/images/landing/factory-floor-");
    // Hero photograph is preloaded, and attribution names every licence + source.
    expect(html).toContain('rel="preload"');
    expect(html).toContain('as="image"');
    expect(html).toContain("Shixart1985");
    expect(html).toContain("CC BY 2.0");
    expect(html).toContain("CC BY 4.0");
    expect(html).toContain("CC0 1.0");
    expect(html).toContain("commons.wikimedia.org/wiki/File:Man_working_at_programmable_cnc_machine_clseup.jpg");
    expect(html).toContain("Photography credits");
  });

  it("ships an accessible mobile menu disclosure, closed by default", () => {
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="mkt-mobile-menu"');
    expect(html).toContain('aria-label="Open menu"');
    expect(html).toMatch(/<div[^>]*id="mkt-mobile-menu"[^>]*hidden=""/);
    // The sheet carries the same five links as the desktop nav.
    for (const label of ["For workers", "For employers", "Pricing", "Contact", "Company login"]) {
      expect(html).toContain(label);
    }
  });

  it("never hides page content in markup (reveals are CSS motion-safe only)", () => {
    expect(html).not.toMatch(/<(section|article|li)[^>]*\shidden/);
    expect(html).not.toMatch(/style="[^"]*opacity:\s*0/);
  });
});
