import { Icon } from "@badabhai/icons";
import { SiteHeader } from "../components/site-header";
import { SiteFooter } from "../components/site-footer";
import { ProductTheatre } from "../components/landing/product-theatre";
import { TradeStrip } from "../components/landing/trade-strip";
import {
  EmployerShortlistVisual,
  WorkerFlowVisual,
} from "../components/landing/story-visuals";
import { JourneyLanes } from "../components/landing/journey-lanes";
import { TrustCards } from "../components/landing/trust-cards";
import { ClosingCta } from "../components/landing/closing-cta";
import { LandingPhotoFigure } from "../components/landing/landing-photo";
import { LANDING_PHOTOS, photoSrcSet } from "../lib/landing-photos";
import { CREDIT_RULES, PORTALS, PRICE_NOTE, PRICING, SITE, priceLine } from "../site-config";

/**
 * CTA DESTINATIONS — interim Lightsail testing.
 *
 *   - Workers: internal /workers info page (no worker web app exists).
 *   - Employers: live Company portal (NEXT_PUBLIC_PAYER_URL, fallback payer sslip.io).
 *   - The staff/admin portal is NOT advertised on the public site (BBF-SEC-012).
 *
 * Env-driven so the badabhai.ai DNS cutover is config-only (rebuild required —
 * NEXT_PUBLIC_* bakes at `next build` time, same as payer-web).
 */
const WORKER_CTA_HREF = "/workers";
const EMPLOYER_CTA_HREF = PORTALS.payerUrl;

const HERO_PHOTO = LANDING_PHOTOS.heroCncOperator;

/** Additive hero proof chips — each restates a promise already in the copy. */
const HERO_PROOF = [
  { icon: "currency-inr", label: "Free for workers" },
  { icon: "chat-circle-dots", label: "No resume required" },
  { icon: "lock-key", label: "Faceless until you unlock" },
] as const;

export default function HomePage() {
  return (
    <>
      <link
        rel="preload"
        as="image"
        type="image/avif"
        href="/images/landing/hero-cnc-operator-480.avif"
        imageSrcSet={photoSrcSet(HERO_PHOTO, "avif")}
        imageSizes="(min-width: 60em) 10rem, 32vw"
      />
      <SiteHeader />

      <main id="main-content">
        <section className="mkt-hero" aria-labelledby="hero-title">
          <div className="mkt-hero__bg" aria-hidden="true" />
          <div className="mkt-container mkt-hero__inner">
            <div className="mkt-hero__copy">
              <p className="mkt-eyebrow">
                <Icon name="sparkle" size="sm" />
                AI-first hiring platform
              </p>
              <h1 className="mkt-hero__title" id="hero-title">
                Skilled workers. Verified employers. Matched by AI.
              </h1>
              <span className="mkt-hero__rule" aria-hidden="true" />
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
                  <Icon name="arrow-right" size="sm" className="mkt-btn__arrow" />
                </a>
                <a className="mkt-btn mkt-btn--ink-outline" href={WORKER_CTA_HREF}>
                  Get hired
                </a>
              </div>
              <ul className="mkt-hero__proof" aria-label="Why workers and employers choose BadaBhai">
                {HERO_PROOF.map((item) => (
                  <li key={item.label} className="mkt-proof">
                    <Icon name={item.icon} size="sm" className="mkt-proof__icon" />
                    {item.label}
                  </li>
                ))}
              </ul>
            </div>

            <div className="mkt-hero__stage">
              <ProductTheatre />
            </div>
          </div>
        </section>

        <TradeStrip />

        <section className="mkt-section mkt-story-section" aria-labelledby="what-badabhai-does">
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

            <div className="mkt-story-stack">
              <article
                className="mkt-story mkt-story--workers"
                id="workers"
                aria-labelledby="for-workers-title"
              >
                <div className="mkt-story__copy">
                  <p className="mkt-story__badge">
                    <Icon name="chat-circle-dots" size="sm" />
                    Awaaz se profile
                  </p>
                  <h3 className="mkt-story__title" id="for-workers-title">
                    For workers
                  </h3>
                  <ul className="mkt-story__steps">
                    <li className="mkt-story__step">
                      <span className="mkt-story__step-mark" aria-hidden="true">
                        1
                      </span>
                      <span>
                        Tell BadaBhai about your work by voice or by chat — no typing required.
                      </span>
                    </li>
                    <li className="mkt-story__step">
                      <span className="mkt-story__step-mark" aria-hidden="true">
                        2
                      </span>
                      <span>
                        AI turns that conversation into a clean, professional profile and resume.
                      </span>
                    </li>
                    <li className="mkt-story__step">
                      <span className="mkt-story__step-mark" aria-hidden="true">
                        3
                      </span>
                      <span>
                        Companies reach out only once you choose to be found. BadaBhai is free for
                        workers: you never pay.
                      </span>
                    </li>
                  </ul>
                  <a
                    className="mkt-btn mkt-btn--secondary mkt-story__cta"
                    href={WORKER_CTA_HREF}
                  >
                    Get the BadaBhai app
                  </a>
                </div>
                <div className="mkt-story__visual">
                  <WorkerFlowVisual />
                </div>
              </article>

              <article
                className="mkt-story mkt-story--employers"
                id="employers"
                aria-labelledby="for-employers-title"
              >
                <div className="mkt-story__copy">
                  <p className="mkt-story__badge mkt-story__badge--accent">
                    <Icon name="crosshair" size="sm" />
                    Skill se match
                  </p>
                  <h3 className="mkt-story__title" id="for-employers-title">
                    For employers
                  </h3>
                  <ul className="mkt-story__steps">
                    <li className="mkt-story__step">
                      <span className="mkt-story__step-mark" aria-hidden="true">
                        1
                      </span>
                      <span>
                        Post a role and see candidates ranked by real skill and experience match.
                      </span>
                    </li>
                    <li className="mkt-story__step">
                      <span className="mkt-story__step-mark" aria-hidden="true">
                        2
                      </span>
                      <span>
                        Every applicant is faceless until you choose to unlock them — you review the
                        work before the person.
                      </span>
                    </li>
                    <li className="mkt-story__step">
                      <span className="mkt-story__step-mark" aria-hidden="true">
                        3
                      </span>
                      <span>Open the phone number of the workers worth a call, with credits.</span>
                    </li>
                  </ul>
                  <a
                    className="mkt-btn mkt-btn--primary mkt-story__cta"
                    href={EMPLOYER_CTA_HREF}
                  >
                    Start hiring
                    <Icon name="arrow-right" size="sm" className="mkt-btn__arrow" />
                  </a>
                </div>
                <div className="mkt-story__visual">
                  <EmployerShortlistVisual />
                </div>
              </article>
            </div>
          </div>
        </section>

        <section className="mkt-photo-band" aria-label="Workshop photography">
          <div className="mkt-container mkt-photo-band__grid">
            <LandingPhotoFigure
              photo="welderSparks"
              sizes="(min-width: 56.25em) 46vw, calc(100vw - 2 * var(--space-5))"
              ratio="4 / 3"
              position="center 42%"
            />
            <LandingPhotoFigure
              photo="factoryFloor"
              sizes="(min-width: 56.25em) 46vw, calc(100vw - 2 * var(--space-5))"
              ratio="4 / 3"
              position="center 55%"
            />
          </div>
        </section>

        <JourneyLanes />

        <TrustCards />

        <section className="mkt-whopays" aria-labelledby="who-pays-title">
          <div className="mkt-container mkt-whopays__inner">
            <div className="mkt-whopays__copy">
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

            <div className="mkt-whopays__board">
              <div className="mkt-paycard mkt-paycard--worker">
                <div className="mkt-paycard__head">
                  <span className="mkt-paycard__icon" aria-hidden="true">
                    <Icon name="currency-inr" size="md" />
                  </span>
                  <div>
                    <p className="mkt-paycard__label">Workers</p>
                    <p className="mkt-paycard__value">₹0</p>
                  </div>
                </div>
                <p className="mkt-paycard__hint">
                  BadaBhai is free for workers: you never pay.
                </p>
              </div>

              <div className="mkt-paycard mkt-paycard--company">
                <div className="mkt-paycard__head">
                  <span className="mkt-paycard__icon" aria-hidden="true">
                    <Icon name="hand-coins" size="md" />
                  </span>
                  <div>
                    <p className="mkt-paycard__label">Companies</p>
                    <p className="mkt-paycard__value mkt-paycard__value--sm">
                      Pay to unlock or for Managed Hiring
                    </p>
                  </div>
                </div>
                <p className="mkt-paycard__hint">
                  A company buys credits only to open a worker&rsquo;s phone number, or pays for
                  Managed Hiring.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section className="mkt-section mkt-pricing" aria-labelledby="employer-pricing-title">
          <div className="mkt-container">
            <div className="mkt-section__head">
              <h2 className="mkt-section__title" id="employer-pricing-title">
                Credit packs for companies
              </h2>
              <p className="mkt-section__sub">
                One credit opens one worker&rsquo;s phone number ({CREDIT_RULES.higherCost} credits
                for a skilled worker with {CREDIT_RULES.higherCostMinYears} or more years&rsquo;
                experience). Prices in rupees, shown as {PRICE_NOTE}.
              </p>
            </div>
            <div className="mkt-price-grid">
              {PRICING.creditPacks.map((t) => (
                <article key={t.code} className="mkt-price-card">
                  <div className="mkt-price-card__top">
                    <h3 className="mkt-price-card__name">{t.name}</h3>
                    <span className="mkt-price-card__icon" aria-hidden="true">
                      <Icon name="tag" size="sm" />
                    </span>
                  </div>
                  <p className="mkt-price-card__amount">{priceLine(t.priceInr)}</p>
                  <p className="mkt-price-card__blurb">
                    {t.credits} credits · valid {t.validityDays} days
                  </p>
                </article>
              ))}
            </div>
            <p className="mkt-pricing__cta">
              <a className="mkt-btn mkt-btn--primary mkt-cta-block" href="/pricing">
                See full pricing
                <Icon name="arrow-right" size="sm" className="mkt-btn__arrow" />
              </a>
            </p>
          </div>
        </section>

        <ClosingCta employerHref={EMPLOYER_CTA_HREF} workerHref={WORKER_CTA_HREF} />

        <section className="mkt-photo-credits" aria-label="Photography credits">
          <div className="mkt-container">
            <p>
              <strong>Photography:</strong> CNC setup by{" "}
              <a href={LANDING_PHOTOS.heroCncOperator.credit.sourceUrl} target="_blank" rel="noreferrer">
                {LANDING_PHOTOS.heroCncOperator.credit.author}
              </a>{" "}
              ({LANDING_PHOTOS.heroCncOperator.credit.license}, via{" "}
              {LANDING_PHOTOS.heroCncOperator.credit.sourceLabel}); welding by{" "}
              <a href={LANDING_PHOTOS.welderSparks.credit.sourceUrl} target="_blank" rel="noreferrer">
                {LANDING_PHOTOS.welderSparks.credit.author}
              </a>{" "}
              ({LANDING_PHOTOS.welderSparks.credit.license}); factory floor by{" "}
              <a href={LANDING_PHOTOS.factoryFloor.credit.sourceUrl} target="_blank" rel="noreferrer">
                {LANDING_PHOTOS.factoryFloor.credit.author}
              </a>{" "}
              ({LANDING_PHOTOS.factoryFloor.credit.license}, via{" "}
              {LANDING_PHOTOS.factoryFloor.credit.sourceLabel}).
            </p>
          </div>
        </section>
      </main>

      <SiteFooter />
    </>
  );
}
