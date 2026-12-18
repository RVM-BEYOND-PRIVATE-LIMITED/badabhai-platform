import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import HomePage from "./page";
import PricingPage from "./pricing/page";
import ContactPage from "./contact/page";
import TermsPage from "./terms/page";
import PrivacyPage from "./privacy/page";
import RefundPolicyPage from "./refund-policy/page";
import DeliveryPolicyPage from "./delivery-policy/page";
import EmployersPage from "./employers/page";
import WorkersPage from "./workers/page";
import DeleteAccountPage from "./delete-account/page";
import { COMPLIANCE_LINKS, SITE, gstTotalInr, priceWithGst } from "../site-config";

/**
 * Razorpay website review gate. Every page names BadaBhai Labs Private Limited as the seller
 * (owner ruling 2026-12-09, replacing RVM Beyond Private Limited), links every policy page from
 * the footer, and carries no placeholder. No GSTIN is shown until BadaBhai Labs has its own.
 * The other exact sentences below are the owner's wording from the Razorpay brief (December 2026).
 */

/** renderToStaticMarkup escapes apostrophes and ampersands; compare on decoded text. */
function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;|&#39;|’/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");
}

const POLICY_HREFS = ["/pricing", "/contact", "/terms", "/privacy", "/refund-policy", "/delivery-policy"];

describe("Razorpay review pages", () => {
  const pages: [string, () => string][] = [
    ["home", () => renderToStaticMarkup(<HomePage />)],
    ["pricing", () => renderToStaticMarkup(<PricingPage />)],
    ["contact", () => renderToStaticMarkup(<ContactPage />)],
    ["terms", () => renderToStaticMarkup(<TermsPage />)],
    ["privacy", () => renderToStaticMarkup(<PrivacyPage />)],
    ["refund-policy", () => renderToStaticMarkup(<RefundPolicyPage />)],
    ["delivery-policy", () => renderToStaticMarkup(<DeliveryPolicyPage />)],
    ["employers", () => renderToStaticMarkup(<EmployersPage />)],
    ["workers", () => renderToStaticMarkup(<WorkersPage />)],
    ["delete-account", () => renderToStaticMarkup(<DeleteAccountPage />)],
  ];

  it("the footer link list is exactly the six policy pages", () => {
    expect(COMPLIANCE_LINKS.map((l) => l.href)).toEqual(POLICY_HREFS);
  });

  for (const [name, render] of pages) {
    it(`${name}: footer links every policy page`, () => {
      const html = render();
      for (const href of POLICY_HREFS) {
        expect(html, `${name} missing footer link ${href}`).toContain(`href="${href}"`);
      }
    });

    it(`${name}: footer carries the exact copyright line`, () => {
      expect(text(render())).toContain(
        "© 2026 BadaBhai Labs Private Limited. All rights reserved.",
      );
    });

    it(`${name}: no placeholder, coming-soon or old-entity text`, () => {
      const t = text(render()).toLowerCase();
      for (const bad of [
        "lorem ipsum",
        "todo",
        "coming soon",
        "[company]",
        "[working hours]",
        "xxxx",
        "rvm beyond",
        "06aamcr6124p1zt",
        "gstin:",
        "hr@rvmcad.org",
        "support@badabhai.ai",
        "associated with",
        "partner of",
        "powered by",
      ]) {
        expect(t, `${name} contains "${bad}"`).not.toContain(bad);
      }
    });

    it(`${name}: single h1`, () => {
      expect((render().match(/<h1[ >]/g) ?? []).length).toBe(1);
    });
  }

  it("home names the seller in the exact product line and says who pays", () => {
    const t = text(renderToStaticMarkup(<HomePage />));
    expect(t).toContain("BadaBhai is a product of BadaBhai Labs Private Limited.");
    expect(t).toContain("Companies only. Workers never pay.");
    for (const trade of ["CNC", "sheet metal", "3D CAD"]) expect(t).toContain(trade);
  });

  it("GST totals match the brief to the rupee", () => {
    expect([999, 1599, 2999, 4000, 8000].map(gstTotalInr)).toEqual([1179, 1887, 3539, 4720, 9440]);
    expect(priceWithGst(999)).toBe("₹999 + GST (₹1,179)");
  });

  it("pricing lists every item of the brief as price + GST (total), and no Annual pack", () => {
    const t = text(renderToStaticMarkup(<PricingPage />));
    for (const line of [
      "₹999 + GST (₹1,179)",
      "₹1,599 + GST (₹1,887)",
      "₹2,999 + GST (₹3,539)",
      "₹4,000 + GST (₹4,720)",
      "₹8,000 + GST (₹9,440)",
      "20 credits, valid 30 days.",
      "40 credits, valid 60 days.",
      "100 credits, valid 90 days.",
      "5 credits, once per verified company, after the first real job post. Valid 30 days.",
      "One job, up to 5 vacancies",
      "6 to 10 vacancies, or workers with 3+ years' experience",
      "Posting a job, searching for workers, seeing who applied",
      "Free",
    ]) {
      expect(t, `pricing missing "${line}"`).toContain(line);
    }
    expect(t).toMatch(/costs 1 credit\b/);
    expect(t).toMatch(/costs 2 credits for a skilled worker with 3 or more years' experience/);
    expect(t.toLowerCase()).not.toContain("annual");
    expect(t).not.toContain("₹9,999");
  });

  it("contact carries every company detail exactly", () => {
    const t = text(renderToStaticMarkup(<ContactPage />));
    for (const detail of [
      "BadaBhai Labs Private Limited",
      "Third, 5R/5, Neelam Chowk, Behind Saluja Petrol Pump,",
      "New Industrial Township 5,",
      "Faridabad, Haryana 121001",
      "it@rvmcad.org",
      "+91 77220 47855",
      SITE.supportHours,
    ]) {
      expect(t, `contact missing "${detail}"`).toContain(detail);
    }
  });

  it("terms: seller, credits, opened contacts, Indian law and Faridabad courts", () => {
    const t = text(renderToStaticMarkup(<TermsPage />));
    expect(t).toContain("a service provided by BadaBhai Labs Private Limited");
    expect(t).toContain("Post fake jobs");
    expect(t).toContain("Misuse a worker's phone number");
    expect(t).toContain("They cannot be moved to another company");
    expect(t).toContain("it stays open for your company forever");
    expect(t).toContain("governed by the laws of India");
    expect(t).toContain("The courts of Faridabad, Haryana");
  });

  it("privacy: phone visibility, no sale of data, removal, grievance contact", () => {
    const t = text(renderToStaticMarkup(<PrivacyPage />));
    expect(t).toContain("only after it opens that worker's contact with credits");
    expect(t).toContain("We do not sell personal data");
    expect(t).toContain("remove your personal data");
    expect(t).toContain("Vishal Narwat, Head of Operations");
    expect(t).toContain("it@rvmcad.org");
    expect(t).toContain("+91 77220 47855");
    expect(t).toContain("Razorpay");
  });

  it("refund policy: non-refundable, with only the duplicate / not-delivered exception", () => {
    const t = text(renderToStaticMarkup(<RefundPolicyPage />));
    expect(t).toContain("Payments for credit packs and for Managed Hiring are non-refundable.");
    expect(t).toContain("you were charged twice for the same purchase");
    expect(t).toContain("money left your account but the credits were never added");
    expect(t).toContain("Packs do not renew automatically, so there is nothing to cancel.");
    expect(t).toContain("Email it@rvmcad.org with the payment details");
    expect(t).toContain("5 to 7 working days, to the original payment method");
    // Owner ruling 2026-12-08: the old refund rules must never come back on this page.
    expect(t).not.toContain("can be refunded within 7 days");
    expect(t).not.toContain("fewer than 3 matching workers");
    expect(t).not.toContain("part refund");
    expect(t).not.toContain("₹944");
  });

  it("pricing and terms point to the non-refundable policy", () => {
    expect(text(renderToStaticMarkup(<PricingPage />))).toContain(
      "Payments for credit packs and Managed Hiring are non-refundable",
    );
    expect(text(renderToStaticMarkup(<TermsPage />))).toContain("Payments are non-refundable, except");
  });

  it("delivery policy carries the brief's sentence", () => {
    const t = text(renderToStaticMarkup(<DeliveryPolicyPage />));
    expect(t).toContain(
      "BadaBhai is an online service. Nothing is shipped. Credits are added to your account right after payment. If credits do not appear within 1 hour, contact us at it@rvmcad.org.",
    );
  });
});
