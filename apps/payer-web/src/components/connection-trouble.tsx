"use client";

import { Icon } from "@badabhai/icons";

/**
 * "Trouble connecting" (#3178, P-27) — what the error boundaries show when the session could not be
 * CHECKED (a 5xx, a network failure or an unreadable answer from `GET /payer/me`;
 * lib/auth/session-unavailable.ts). The company is still signed in, so it is told so, and Try again
 * reloads the page — a fresh request reads the session again. It never sends the company to sign in.
 *
 * Same `.state state--error` block as every other failure screen; no error detail is shown.
 */
export function ConnectionTrouble() {
  return (
    <div className="state state--error" role="alert">
      <span className="state__icon">
        <Icon name="warning-circle" />
      </span>
      <h1 className="state__title">Trouble connecting</h1>
      <p className="state__body">
        We couldn&rsquo;t reach BadaBhai just now. You&rsquo;re still signed in &mdash; please try
        again in a moment.
      </p>
      <div className="state__actions">
        <button
          className="bb-btn bb-btn--primary"
          type="button"
          onClick={() => window.location.reload()}
        >
          <span>Try again</span>
        </button>
      </div>
    </div>
  );
}
