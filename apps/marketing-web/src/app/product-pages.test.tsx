import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import EmployersPage from "./employers/page";
import WorkersPage from "./workers/page";
import PricingPage from "./pricing/page";
import { PORTALS } from "../site-config";

/**
 * UI revamp P5b (plan: "/employers, /workers and /pricing get the home page's section rhythm and
 * real buttons, with the same words"). The layout moved from the policy-page shell (`mkt-legal`)
 * to the home page's section shell; the words did not change. The CSS half is
 * product-pages.css.test.ts and the browser half is tests/browser/marketing.spec.ts.
 */

/** The text inside <main>, entities decoded and whitespace collapsed (as compliance.test.tsx). */
function mainText(html: string): string {
  const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
  return main
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;|’/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .replace(/ ([.,;])/g, "$1")
    .trim();
}

const PAGES = [
  ["employers", () => renderToStaticMarkup(<EmployersPage />)],
  ["workers", () => renderToStaticMarkup(<WorkersPage />)],
  ["pricing", () => renderToStaticMarkup(<PricingPage />)],
] as const;

/**
 * Every sentence of the three pages as they were before P5b, word for word. Only the joining
 * punctuation between a link and its line could change with the layout (the full stop after the
 * company login, which is now a button, and the "·" between the workers' two help links).
 */
const SAME_WORDS: Record<(typeof PAGES)[number][0], string[]> = {
  employers: [
    "For employers",
    "Hire skilled workers, without the guesswork",
    "Post a role and see candidates ranked by real skill and experience match. Every applicant is faceless until you choose to unlock them — you review the work before the person — then unlock verified contact details for the candidates worth a call.",
    "Start here",
    "Company login — open the live hiring portal",
    "Pricing — posting a job, searching and seeing who applied are free; credit packs from ₹999 + GST (₹1,179); Managed Hiring.",
    "Terms, Privacy, Refunds and Delivery.",
    "Contact us — sales, billing, and support.",
  ],
  workers: [
    "For workers — free",
    "Kaam chahiye? Bada Bhai hai na.",
    "Tell BadaBhai about your work by voice or by chat — no typing, no resume required. Our AI builds your professional profile, and verified employers reach out only once you choose to be found. Worker accounts are always free.",
    "How it works",
    "Talk about your trade, experience, city, and salary expectation.",
    "Get a clean profile + resume you control (photo/name visibility is yours).",
    "Appear in employer searches only with your consent — withdraw anytime.",
    "Questions? Contact us",
    "Read our Privacy Policy.",
  ],
  pricing: [
    "Pricing",
    "BadaBhai prices for companies",
    "Companies pay; workers never pay. Posting a job, searching for workers and seeing who applied are free. A company buys credits to open a worker's phone number, or pays for Managed Hiring, where our team finds workers for the job. Every price is in Indian rupees and shown as price + 18% GST (total). The total is what the payment screen charges.",
    "What you get Price Details",
    "What one contact costs",
    "Opening one worker's phone number costs 1 credit.",
    "It costs 2 credits for a skilled worker with 3 or more years' experience.",
    "Once your company has opened a worker's phone number, it stays open for your company. Seeing it again costs nothing.",
    "Managed Hiring",
    "You pay once per job. Our team looks for workers who confirm by phone that they are interested in your job: we aim for 5 such workers within 7 working days, and keep looking at no extra cost up to day 30. We do not promise that a worker will be hired. Payments for credit packs and Managed Hiring are non-refundable; see the Refund and Cancellation Policy.",
    "Paying",
    "Payments are taken securely by Razorpay (UPI, cards, net banking) on behalf of BadaBhai Labs Private Limited.",
    "A GST invoice is issued for every purchase.",
    "Packs are one-time purchases. Nothing renews automatically.",
    "Questions? Write to it@rvmcad.org or call +91 77220 47855.",
  ],
};

describe("product pages: the home page's section shell", () => {
  for (const [name, render] of PAGES) {
    it(`${name}: one mkt-section, its head holds the eyebrow and the h1, no policy-page shell`, () => {
      const html = render();
      expect(html).not.toContain("mkt-legal");
      expect(html.match(/<section class="mkt-section mkt-page"/g) ?? []).toHaveLength(1);
      expect(html).toMatch(
        /<div class="mkt-section__head mkt-page__head"><p class="mkt-eyebrow">[^<]+<\/p><h1 class="mkt-section__title"/,
      );
    });

    it(`${name}: the same words as before`, () => {
      const text = mainText(render());
      for (const sentence of SAME_WORDS[name]) {
        expect(text, `${name} lost "${sentence}"`).toContain(sentence);
      }
    });
  }
});

describe("product pages: real buttons", () => {
  it("employers: the company login is the primary, large button of the Start here card", () => {
    const html = renderToStaticMarkup(<EmployersPage />);
    expect(html).toContain(
      `<a class="mkt-btn mkt-btn--primary mkt-btn--lg mkt-start__cta" href="${PORTALS.payerUrl}">Company login — open the live hiring portal`,
    );
    // The Start here lines keep their links.
    const items = html
      .split('<li class="mkt-start__item">')
      .slice(1)
      .map((item) => item.slice(0, item.indexOf("</li>")));
    expect(items).toHaveLength(3);
    const hrefs = items.flatMap((item) => [...item.matchAll(/href="([^"]+)"/g)].map((m) => m[1]));
    expect(hrefs).toEqual([
      "/pricing",
      "/terms",
      "/privacy",
      "/refund-policy",
      "/delivery-policy",
      "/contact",
    ]);
  });

  it("workers: Contact us is a secondary button, and the steps are an ordered list of three", () => {
    const html = renderToStaticMarkup(<WorkersPage />);
    expect(html).toContain('<a class="mkt-btn mkt-btn--secondary" href="/contact">Contact us</a>');
    const steps = html.slice(html.indexOf('<ol class="mkt-story__steps">'), html.indexOf("</ol>"));
    expect(steps.match(/<li class="mkt-story__step">/g) ?? []).toHaveLength(3);
  });

  it("pricing: the three notes are cards with their h2s, in the order they had", () => {
    const html = renderToStaticMarkup(<PricingPage />);
    const titles = [...html.matchAll(/<h2 class="mkt-page-card__title"[^>]*>([^<]+)<\/h2>/g)].map(
      (m) => m[1],
    );
    expect(titles).toEqual(["What one contact costs", "Managed Hiring", "Paying"]);
  });

  it("pricing: the table keeps explicit table roles, since a phone re-lays its rows as cards", () => {
    const html = renderToStaticMarkup(<PricingPage />);
    expect(html).toContain('<table class="mkt-price-table" role="table">');
    expect(html.match(/<tr role="row">/g) ?? []).toHaveLength(8);
    expect(html.match(/<td role="cell">/g) ?? []).toHaveLength(21);
    expect(html.match(/role="columnheader"/g) ?? []).toHaveLength(3);
  });
});
