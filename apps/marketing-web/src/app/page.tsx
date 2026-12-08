import { SiteHeader } from "../components/site-header";
import { SiteFooter } from "../components/site-footer";
import { CREDIT_RULES, PORTALS, PRICING, SITE, priceWithGst } from "../site-config";

/**
 * CTA DESTINATIONS — interim Lightsail testing.
 *
 *   - Workers: internal /workers info page (no worker web app exists).
 *   - Employers: live Company portal (NEXT_PUBLIC_PAYER_URL, fallback payer sslip.io).
 *   - Admin login lives in the footer only (PORTALS.adminLoginUrl), not as a hero CTA.
 *
 * Env-driven so the badabhai.ai DNS cutover is config-only (rebuild required —
 * NEXT_PUBLIC_* bakes at `next build` time, same as payer-web).
 */
const WORKER_CTA_HREF = "/workers";
const EMPLOYER_CTA_HREF = PORTALS.payerUrl;

export default function HomePage() {
  return (
    <>
      <SiteHeader />

      <main id="main-content">
        <section className="mkt-hero">
          <div className="mkt-container mkt-hero__inner">
            <p className="mkt-eyebrow">AI-first hiring platform</p>
            <h1 className="mkt-hero__title">Skilled workers. Verified employers. Matched by AI.</h1>
            <p className="mkt-hero__sub">
              BadaBhai helps companies and factories find skilled workers: CNC operators and
              programmers, sheet metal workers, 3D CAD designers, welders, electricians, fitters and
              more. Workers build a professional profile by voice or chat, with no resume required,
              and companies see the workers whose skills match the job.
            </p>
            <p className="mkt-hero__sub mkt-product-line">{SITE.productLine}</p>
            <div className="mkt-hero__ctas">
              <a className="mkt-btn mkt-btn--primary" href={EMPLOYER_CTA_HREF}>
                Post a job
              </a>
              <a className="mkt-btn mkt-btn--secondary" href={WORKER_CTA_HREF}>
                Get hired
              </a>
            </div>
          </div>
        </section>

        <section className="mkt-section" aria-labelledby="what-badabhai-does">
          <div className="mkt-container">
            <div className="mkt-section__head">
              <h2 className="mkt-section__title" id="what-badabhai-does">
                What BadaBhai does
              </h2>
              <p className="mkt-section__sub">
                One platform, two sides of the same hiring loop — a worker&rsquo;s profile and an
                employer&rsquo;s search, both driven by the same AI matching.
              </p>
            </div>

            <div className="mkt-split">
              <article className="mkt-panel" id="workers" aria-labelledby="for-workers-title">
                <h3 className="mkt-panel__title" id="for-workers-title">
                  For workers
                </h3>
                <ul className="mkt-panel__list">
                  <li className="mkt-panel__item">
                    <span className="mkt-panel__item-mark" aria-hidden="true">
                      1
                    </span>
                    <span>Tell BadaBhai about your work by voice or by chat — no typing required.</span>
                  </li>
                  <li className="mkt-panel__item">
                    <span className="mkt-panel__item-mark" aria-hidden="true">
                      2
                    </span>
                    <span>AI turns that conversation into a clean, professional profile and resume.</span>
                  </li>
                  <li className="mkt-panel__item">
                    <span className="mkt-panel__item-mark" aria-hidden="true">
                      3
                    </span>
                    <span>
                      Companies reach out only once you choose to be found. BadaBhai is free for
                      workers: you never pay.
                    </span>
                  </li>
                </ul>
                <a className="mkt-btn mkt-btn--secondary mkt-panel__cta" href={WORKER_CTA_HREF}>
                  Get the BadaBhai app
                </a>
              </article>

              <article className="mkt-panel" id="employers" aria-labelledby="for-employers-title">
                <h3 className="mkt-panel__title" id="for-employers-title">
                  For employers
                </h3>
                <ul className="mkt-panel__list">
                  <li className="mkt-panel__item">
                    <span className="mkt-panel__item-mark" aria-hidden="true">
                      1
                    </span>
                    <span>Post a role and see candidates ranked by real skill and experience match.</span>
                  </li>
                  <li className="mkt-panel__item">
                    <span className="mkt-panel__item-mark" aria-hidden="true">
                      2
                    </span>
                    <span>
                      Every applicant is faceless until you choose to unlock them — you review the
                      work before the person.
                    </span>
                  </li>
                  <li className="mkt-panel__item">
                    <span className="mkt-panel__item-mark" aria-hidden="true">
                      3
                    </span>
                    <span>Open the phone number of the workers worth a call, with credits.</span>
                  </li>
                </ul>
                <a className="mkt-btn mkt-btn--primary mkt-panel__cta" href={EMPLOYER_CTA_HREF}>
                  Start hiring
                </a>
              </article>
            </div>
          </div>
        </section>

        <section className="mkt-section" aria-labelledby="who-pays-title">
          <div className="mkt-container">
            <div className="mkt-section__head">
              <h2 className="mkt-section__title" id="who-pays-title">
                Who pays
              </h2>
              <p className="mkt-section__sub">
                <strong>Companies only. Workers never pay.</strong> Posting a job, searching for
                workers and seeing who applied are free for companies. A company buys credits only
                to open a worker&rsquo;s phone number, or pays for Managed Hiring, where our team
                finds workers for the job.
              </p>
            </div>
          </div>
        </section>

        <section className="mkt-section" aria-labelledby="employer-pricing-title">
          <div className="mkt-container">
            <div className="mkt-section__head">
              <h2 className="mkt-section__title" id="employer-pricing-title">
                Credit packs for companies
              </h2>
              <p className="mkt-section__sub">
                One credit opens one worker&rsquo;s phone number ({CREDIT_RULES.higherCost} credits
                for a skilled worker with {CREDIT_RULES.higherCostMinYears} or more years&rsquo;
                experience). Prices in rupees, shown as price + 18% GST (total).
              </p>
            </div>
            <div className="mkt-price-grid">
              {PRICING.creditPacks.map((t) => (
                <article key={t.code} className="mkt-price-card">
                  <h3 className="mkt-price-card__name">{t.name}</h3>
                  <p className="mkt-price-card__amount">{priceWithGst(t.priceInr)}</p>
                  <p className="mkt-price-card__blurb">
                    {t.credits} credits · valid {t.validityDays} days
                  </p>
                </article>
              ))}
            </div>
            <p className="mkt-gst-note">
              <a className="mkt-btn mkt-btn--primary mkt-cta-block" href="/pricing">
                See full pricing
              </a>
            </p>
          </div>
        </section>
      </main>

      <SiteFooter />
    </>
  );
}
