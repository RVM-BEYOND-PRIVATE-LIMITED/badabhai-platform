import type { Metadata } from "next";
import { Icon } from "@badabhai/icons";
import { SiteHeader } from "../../components/site-header";
import { SiteFooter } from "../../components/site-footer";
import { PORTALS, PRICING, priceLine } from "../../site-config";

export const metadata: Metadata = {
  title: "For employers — BadaBhai",
  description: "Post jobs and search for skilled workers for free, see who applied, and open the phone numbers of the workers worth a call with credits.",
};

const STARTING_PACK_PRICE = priceLine(Math.min(...PRICING.creditPacks.map((p) => p.priceInr)));

/**
 * UI revamp P5b — the home page's section shell (`mkt-section`, a section head, cards) with the
 * same words as before: the copy on the left, "Start here" as a card on the right on a desktop.
 * The company login, which was a plain link in the list, is now the page's primary button.
 */
export default function EmployersPage() {
  return (
    <>
      <SiteHeader />
      <main id="main-content">
        <section className="mkt-section mkt-page" aria-labelledby="employers-title">
          <div className="mkt-container mkt-page__grid">
            <div className="mkt-section__head mkt-page__head">
              <p className="mkt-eyebrow">For employers</p>
              <h1 className="mkt-section__title" id="employers-title">
                Hire skilled workers, without the guesswork
              </h1>
              <p className="mkt-section__sub">
                Post a role and see candidates ranked by real skill and experience match. Every
                applicant is faceless until you choose to unlock them — you review the work before
                the person — then unlock verified contact details for the candidates worth a call.
              </p>
            </div>

            <section className="mkt-page-card" aria-labelledby="start-here-title">
              <h2 className="mkt-page-card__title" id="start-here-title">
                Start here
              </h2>
              <ul className="mkt-start">
                <li className="mkt-start__lead">
                  <a className="mkt-btn mkt-btn--primary mkt-btn--lg mkt-start__cta" href={PORTALS.payerUrl}>
                    Company login — open the live hiring portal
                    <Icon name="arrow-right" size="sm" className="mkt-btn__arrow" />
                  </a>
                </li>
                <li className="mkt-start__item">
                  <span className="mkt-start__icon" aria-hidden="true">
                    <Icon name="tag" size="sm" />
                  </span>
                  <span>
                    <a href="/pricing">Pricing</a> — posting a job, searching and seeing who applied
                    are free; credit packs from {STARTING_PACK_PRICE}; Managed Hiring.
                  </span>
                </li>
                <li className="mkt-start__item">
                  <span className="mkt-start__icon" aria-hidden="true">
                    <Icon name="shield-check" size="sm" />
                  </span>
                  <span>
                    <a href="/terms">Terms</a>, <a href="/privacy">Privacy</a>,{" "}
                    <a href="/refund-policy">Refunds</a> and <a href="/delivery-policy">Delivery</a>.
                  </span>
                </li>
                <li className="mkt-start__item">
                  <span className="mkt-start__icon" aria-hidden="true">
                    <Icon name="chat-circle-dots" size="sm" />
                  </span>
                  <span>
                    <a href="/contact">Contact us</a> — sales, billing, and support.
                  </span>
                </li>
              </ul>
            </section>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
