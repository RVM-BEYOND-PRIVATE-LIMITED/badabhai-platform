import type { Metadata } from "next";
import { SiteHeader } from "../../components/site-header";
import { SiteFooter } from "../../components/site-footer";
import { PORTALS, PRICING, priceWithGst } from "../../site-config";

export const metadata: Metadata = {
  title: "For employers — BadaBhai",
  description: "Post jobs and search for skilled workers for free, see who applied, and open the phone numbers of the workers worth a call with credits.",
};

const STARTING_PACK_PRICE = priceWithGst(Math.min(...PRICING.creditPacks.map((p) => p.priceInr)));

export default function EmployersPage() {
  return (
    <>
      <SiteHeader />
      <main id="main-content">
        <div className="mkt-container mkt-legal">
          <div className="mkt-legal__inner">
            <p className="mkt-eyebrow">For employers</p>
            <h1>Hire skilled workers, without the guesswork</h1>
            <p>
              Post a role and see candidates ranked by real skill and experience match. Every
              applicant is faceless until you choose to unlock them — you review the work before
              the person — then unlock verified contact details for the candidates worth a call.
            </p>
            <h2>Start here</h2>
            <ul>
              <li><a href={PORTALS.payerUrl}>Company login — open the live hiring portal</a>.</li>
              <li>
                <a href="/pricing">Pricing</a> — posting a job, searching and seeing who applied are
                free; credit packs from {STARTING_PACK_PRICE}; Managed Hiring.
              </li>
              <li>
                <a href="/terms">Terms</a>, <a href="/privacy">Privacy</a>,{" "}
                <a href="/refund-policy">Refunds</a> and <a href="/delivery-policy">Delivery</a>.
              </li>
              <li><a href="/contact">Contact us</a> — sales, billing, and support.</li>
            </ul>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
