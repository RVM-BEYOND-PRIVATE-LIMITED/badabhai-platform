import { Icon } from "@badabhai/icons";

/**
 * New closing CTA band — "Sahi kaam. Sahi banda." with the same two CTAs
 * (labels and hrefs) as the hero. No new destination is introduced.
 */
export function ClosingCta({
  employerHref,
  workerHref,
}: {
  employerHref: string;
  workerHref: string;
}) {
  return (
    <section className="mkt-closing" aria-labelledby="closing-title">
      <div className="mkt-container">
        <div className="mkt-closing__panel">
          <div className="mkt-closing__copy">
            <p className="mkt-closing__kicker">Awaaz se profile. Skill se match.</p>
            <h2 className="mkt-closing__title" id="closing-title">
              Sahi kaam. Sahi banda.
            </h2>
            <p className="mkt-closing__sub">
              Workers build a profile by voice or chat. Companies see the workers whose skills
              match the job.
            </p>
            <div className="mkt-closing__ctas">
              <a className="mkt-btn mkt-btn--primary mkt-btn--lg" href={employerHref}>
                Post a job
                <Icon name="arrow-right" size="sm" className="mkt-btn__arrow" />
              </a>
              <a className="mkt-btn mkt-btn--ink-outline mkt-btn--lg" href={workerHref}>
                Get hired
              </a>
            </div>
          </div>
          <div className="mkt-closing__art" aria-hidden="true">
            <span className="mkt-closing__ring mkt-closing__ring--outer" />
            <span className="mkt-closing__ring mkt-closing__ring--inner" />
            <span className="mkt-closing__badge">
              <Icon name="handshake" size="lg" />
            </span>
            <span className="mkt-closing__pip mkt-closing__pip--a">
              <Icon name="chat-circle-dots" size="sm" />
            </span>
            <span className="mkt-closing__pip mkt-closing__pip--b">
              <Icon name="shield-check" size="sm" />
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
