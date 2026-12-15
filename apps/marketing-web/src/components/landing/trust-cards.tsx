import { Icon, type IconName } from "@badabhai/icons";

interface TrustCard {
  icon: IconName;
  title: string;
  text: string;
}

/**
 * Every sentence here restates existing product behaviour or policy copy —
 * no new claims. (Consent line: footer + Privacy Policy; faceless review:
 * For employers; workers never pay: Who pays + footer; skills match: hero +
 * For employers, "no keyword guesswork" comes from the site meta description.)
 */
const TRUST_CARDS: readonly TrustCard[] = [
  {
    icon: "shield-check",
    title: "Consent-first profiles",
    text: "Worker data is collected with consent and shown to companies only as the worker allows.",
  },
  {
    icon: "eye-slash",
    title: "Faceless until you choose to unlock",
    text: "Every applicant is faceless until you choose to unlock them — you review the work before the person.",
  },
  {
    icon: "currency-inr",
    title: "Workers never pay",
    text: "BadaBhai is free for workers: you never pay. Companies buy credits only to open a worker’s phone number, or pay for Managed Hiring.",
  },
  {
    icon: "crosshair",
    title: "Skills and experience over keywords",
    text: "Candidates are ranked by real skill and experience match, not keyword guesswork, using the clean profile AI builds from a worker’s own words.",
  },
];

/**
 * New trust section — "Bharosa by design": four cards with solid rounded icons.
 */
export function TrustCards() {
  return (
    <section className="mkt-section mkt-trust" aria-labelledby="trust-title">
      <div className="mkt-container">
        <div className="mkt-section__head">
          <p className="mkt-kicker">Trust</p>
          <h2 className="mkt-section__title" id="trust-title">
            Bharosa by design
          </h2>
          <p className="mkt-section__sub">
            The rules that protect workers and keep hiring honest are built into how BadaBhai
            works — not added later.
          </p>
        </div>
        <ul className="mkt-trust__grid">
          {TRUST_CARDS.map((card) => (
            <li key={card.title} className="mkt-trust-card">
              <span className="mkt-trust-card__icon" aria-hidden="true">
                <Icon name={card.icon} size="md" />
              </span>
              <h3 className="mkt-trust-card__title">{card.title}</h3>
              <p className="mkt-trust-card__text">{card.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
