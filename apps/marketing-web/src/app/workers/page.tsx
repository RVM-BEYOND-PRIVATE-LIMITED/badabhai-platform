import type { Metadata } from "next";
import { SiteHeader } from "../../components/site-header";
import { SiteFooter } from "../../components/site-footer";

export const metadata: Metadata = {
  title: "For workers — BadaBhai",
  description: "Tell BadaBhai about your work by voice or chat and get found by verified employers. No resume required.",
};

const STEPS = [
  "Talk about your trade, experience, city, and salary expectation.",
  "Get a clean profile + resume you control (photo/name visibility is yours).",
  "Appear in employer searches only with your consent — withdraw anytime.",
] as const;

/**
 * UI revamp P5b — the home page's section shell with the same words as before: the copy on the
 * left, "How it works" as a card of numbered steps on the right on a desktop, and "Contact us" as
 * a real button.
 */
export default function WorkersPage() {
  return (
    <>
      <SiteHeader />
      <main id="main-content">
        <section className="mkt-section mkt-page" aria-labelledby="workers-title">
          <div className="mkt-container mkt-page__grid">
            <div className="mkt-section__head mkt-page__head">
              <p className="mkt-eyebrow">For workers — free</p>
              <h1 className="mkt-section__title" id="workers-title">
                Kaam chahiye? Bada Bhai hai na.
              </h1>
              <p className="mkt-section__sub">
                Tell BadaBhai about your work by voice or by chat — no typing, no resume required.
                Our AI builds your professional profile, and verified employers reach out only once
                you choose to be found. Worker accounts are always free.
              </p>
            </div>

            <section className="mkt-page-card" aria-labelledby="how-it-works-title">
              <h2 className="mkt-page-card__title" id="how-it-works-title">
                How it works
              </h2>
              <ol className="mkt-story__steps">
                {STEPS.map((step, i) => (
                  <li key={step} className="mkt-story__step">
                    <span className="mkt-story__step-mark" aria-hidden="true">
                      {i + 1}
                    </span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
              <div className="mkt-page-card__foot">
                <p>Questions?</p>
                <a className="mkt-btn mkt-btn--secondary" href="/contact">
                  Contact us
                </a>
                <p>
                  Read our <a href="/privacy">Privacy Policy</a>.
                </p>
              </div>
            </section>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
