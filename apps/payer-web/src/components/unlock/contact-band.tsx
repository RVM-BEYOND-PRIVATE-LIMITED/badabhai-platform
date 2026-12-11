/**
 * The faceless card's CONTACT BAND — the ONE spend → reveal surface every candidate card ends on:
 * the Unlock CTA (with its zero-balance next step), the neutral "Currently engaged" state, and —
 * once granted — "Unlocked until", Open contact (the relay handle, NEVER a phone) and View
 * masked resume. Used by a posting's Applicants feed / the applicant inbox (ApplicantActions) and
 * by the all-candidates search (CandidateSearchList), so the spend and the reveal read the same
 * everywhere (ADR-0010 F-4 / XB-C; C11's confirm gate stays in the caller's screen).
 *
 * A grant made THIS session (`row.fresh`, #2585) arrives with a 320ms blur-to-clear reveal and the
 * Unlocked badge's seal stamping in (0.6 → 1.08 → 1 over 520ms) — once: when the stamp ends the
 * caller clears `fresh` (`onRevealed`), so a card that re-mounts (moved to another tab) never
 * replays it. A grant read from the unlock history shows the same band, still. No motion under
 * reduced motion (globals.css, W5 block).
 *
 * A RENDER FUNCTION, not a component: it returns the band's elements in place, so the caller's
 * returned tree is exactly what it would be with the band written inline (the card suites walk
 * that tree without expanding components). Hook-free and handler-free: the caller owns the row's
 * state and passes the callbacks; nothing here calls the network, logs, or names a candidate.
 */
import type { ReactElement } from "react";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import type {
  ContactLookupView,
  ContactView,
  RevealView,
  UnlockView,
} from "../../lib/unlock-view";
import { NOT_GIVEN } from "../../lib/prepay-facts";
import { isoDay } from "../../lib/unlock-history";
import { CouldntReach } from "./couldnt-reach";
import {
  creditsLabel,
  openButtonLabel,
  retryOpenButtonLabel,
  STARTER_PACK_LABEL,
  unaffordable,
} from "../../lib/unlock-quotes";
import { Badge, Button } from "../ds";
import { PortalLink } from "../portal-link";
import {
  MaskedResumeCard,
  ResumeNotAvailableCard,
  RoutedContactCard,
} from "./routed-contact-card";

/** One card's spend / reveal state this session (layered over the page's unlock history). */
export interface UnlockRowState {
  busy: boolean;
  unlock: UnlockView | null;
  unlockError: string | null;
  contactBusy: boolean;
  contact: ContactView | null;
  contactError: string | null;
  resumeBusy: boolean;
  resume: RevealView | null;
  resumeError: string | null;
  /** Granted this session and its reveal not yet played (see the top). Never from the history. */
  fresh: boolean;
}

export const EMPTY_UNLOCK_ROW: UnlockRowState = {
  busy: false,
  unlock: null,
  unlockError: null,
  contactBusy: false,
  contact: null,
  contactError: null,
  resumeBusy: false,
  resume: null,
  resumeError: null,
  fresh: false,
};

export interface ContactBandInput {
  row: UnlockRowState;
  /**
   * The failed unlock's error line, when THIS card owns it (the caller decides: in the inbox a
   * worker's other card never inherits it). Non-null also relabels Unlock to "Retry unlock".
   */
  unlockError: string | null;
  /** The payer's own balance — an affordance only (an unread balance arrives as 1). */
  balance: number;
  /** #2750 — this worker's quoted credits, when the page has a quote (null = no quote). */
  quoteCredits?: number | null;
  /** #2750 — the quote response's spendable balance. */
  creditsAvailable?: number | null;
  /** #2750 part C — this open is free because RVM's placement team waived it. */
  quoteWaived?: boolean;
  /** The id of the visible "why Unlock is disabled" line — position-keyed, never a worker id. */
  unlockHintId: string;
  /** The card's posting offers this session no unlock (an inbox card's view-only posting). */
  viewOnly: boolean;
  onUnlock: () => void;
  onRevealContact: (unlockId: string) => void;
  onMaskedResume: (unlockId: string) => void;
  /** A fresh grant's stamp has played: clear the row's `fresh`, so it never plays again. */
  onRevealed: () => void;
  /**
   * #2747 — the contact read for this unlock (read when the screen opens, never cached). A
   * success shows the name and number; `off`/`unavailable`/null keeps today's relay screen; a
   * `limited` (429) says so politely.
   */
  contactLookup?: ContactLookupView | null;
}

export function contactBand({
  row,
  unlockError,
  balance,
  quoteCredits = null,
  creditsAvailable = null,
  quoteWaived = false,
  unlockHintId,
  viewOnly,
  onUnlock,
  onRevealContact,
  onMaskedResume,
  onRevealed,
  contactLookup = null,
}: ContactBandInput): ReactElement {
  const granted = row.unlock?.kind === "granted" ? row.unlock : null;
  const quoted = quoteCredits !== null;
  const tooDear = unaffordable(quoteCredits, creditsAvailable);
  // With a quote the quote's balance decides; without one, today's 1-credit affordance.
  const disabled = row.busy || (quoted ? tooDear : balance === 0);
  const showOffer = quoted ? tooDear : balance === 0;
  return (
    <div className="applicant__contact">
      {viewOnly ? (
        // Its posting's own Applicants page offers this session no unlock, so
        // neither does its card (candidate-inbox.ts). A constant line, never a
        // statement about this applicant.
        <p className="applicant__neutral">
          View only — applicants to this posting can&rsquo;t be unlocked here.
        </p>
      ) : granted ? (
        <div
          className={
            row.fresh ? "applicant__granted applicant__granted--fresh" : "applicant__granted"
          }
        >
          {/* The UNLOCK status only. "Contacted" is a pipeline stage and shows once,
              in the toolbar where "Mark as contacted" was (W3-A: it was repeated
              here as a second solid badge); the unlock itself stays true. Its seal is the
              success stamp a fresh grant plays (the event bubbles up from the icon). */}
          <div className="applicant__granted-head">
            <Badge
              tone="success"
              icon="seal-check"
              className="applicant__unlocked"
              onAnimationEnd={row.fresh ? onRevealed : undefined}
            >
              Unlocked
            </Badge>
            {/* #2747 — `openUntil: null` is open for good: no "until" date at all. An old
                server sends none, and then the stored window's end still shows. */}
            {granted.openUntil === null ? null : (
              <span className="applicant__until">
                until{" "}
                <span className="bb-mono">{isoDay(granted.openUntil ?? granted.expiresAt)}</span>
              </span>
            )}
          </div>
          {contactLookup?.kind === "contact" ? (
            <div className="applicant__reveal">
              <div className="applicant__granted-head">
                <Badge tone="success">{contactLookup.fullName || NOT_GIVEN}</Badge>
              </div>
              <span className="bb-mono applicant__until">{contactLookup.phone}</span>
              <div className="applicant__unlock-actions">
                <a className="bb-btn bb-btn--secondary" href={`tel:${contactLookup.phone}`}>
                  Call
                </a>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    // The number is read from the response in memory; nothing is stored or logged.
                    void navigator.clipboard?.writeText(contactLookup.phone);
                  }}
                >
                  Copy
                </Button>
              </div>
            </div>
          ) : contactLookup?.kind === "limited" ? (
            <p className="applicant__neutral">
              Contact details are unavailable right now. Please try again later.
            </p>
          ) : null}
          <div className="applicant__reveal">
            {row.contact?.kind === "routed" ? (
              <RoutedContactCard view={row.contact} />
            ) : row.contact?.kind === "unavailable" ? (
              // No-oracle: a reveal that comes back unavailable shows the SAME
              // neutral message for every cause; no retry button (not transient).
              <p className="applicant__neutral">{row.contact.message}</p>
            ) : (
              // A read-out of what the unlock already granted: the VIEW glyph (no
              // spend, no new tab, nothing to message or dial yet), as on the resume.
              <Button
                variant="secondary"
                size="sm"
                iconLeft={ACTION_ICON.view}
                disabled={row.contactBusy}
                loading={row.contactBusy}
                aria-busy={row.contactBusy}
                onClick={() => onRevealContact(granted.unlockId)}
              >
                {row.contactBusy
                  ? "Opening…"
                  : row.contactError
                    ? "Retry — open contact"
                    : "Open contact"}
              </Button>
            )}
            {/* Transient reveal failure: retryable inline error (the button above
                stays), aria-live for SRs; the row/feed are never blanked. */}
            <div aria-live="polite">
              {row.contactError ? <p className="applicant__error">{row.contactError}</p> : null}
            </div>
            {/* #2750 item 7 — a report window on this open (hidden after day 7). */}
            <CouldntReach unlockId={granted.unlockId} openedAt={granted.grantedAt ?? null} />
          </div>
          <div className="applicant__reveal">
            {row.resume?.kind === "masked" ? (
              <MaskedResumeCard view={row.resume} />
            ) : row.resume?.kind === "not_available" ? (
              <ResumeNotAvailableCard retryable={row.resume.retryable} />
            ) : row.resume?.kind === "unavailable" ? (
              <p className="applicant__neutral">{row.resume.message}</p>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                iconLeft={ACTION_ICON.view}
                disabled={row.resumeBusy}
                loading={row.resumeBusy}
                aria-busy={row.resumeBusy}
                onClick={() => onMaskedResume(granted.unlockId)}
              >
                {row.resumeBusy
                  ? "Loading…"
                  : row.resumeError
                    ? "Retry — view masked resume"
                    : "View masked resume"}
              </Button>
            )}
            <div aria-live="polite">
              {row.resumeError ? <p className="applicant__error">{row.resumeError}</p> : null}
            </div>
          </div>
        </div>
      ) : row.unlock?.kind === "insufficient" ? (
        // #2750 — the honest refusal: about the payer's balance, never the worker.
        // No generic error toast; the Starter pack is offered right here.
        <div className="applicant__engaged">
          <Badge tone="warning">Not enough credits</Badge>
          <p className="applicant__neutral">{row.unlock.message}</p>
          <div className="applicant__unlock-actions">
            <PortalLink
              className="bb-btn bb-btn--secondary"
              href="/credits"
              pendingLabel="Credits"
            >
              <Icon name={ACTION_ICON.credits} />
              <span>{STARTER_PACK_LABEL}</span>
            </PortalLink>
          </div>
        </div>
      ) : row.unlock?.kind === "week_limit" ? (
        <div className="applicant__engaged">
          <Badge tone="warning">Not available this week</Badge>
          <p className="applicant__neutral">{row.unlock.message}</p>
        </div>
      ) : row.unlock?.kind === "daily_limit" ? (
        <div className="applicant__engaged">
          <Badge tone="warning">Daily opening limit</Badge>
          <p className="applicant__neutral">{row.unlock.message}</p>
        </div>
      ) : row.unlock?.kind === "unavailable" ? (
        // CURRENTLY ENGAGED / UNAVAILABLE (no-oracle): one neutral state, IDENTICAL
        // copy for capped vs unknown vs no-consent vs already-unlocked. The badge is
        // a constant label (never a deny reason); the message comes from the mapper.
        <div className="applicant__engaged">
          <Badge tone="warning">Currently engaged</Badge>
          <p className="applicant__neutral">{row.unlock.message}</p>
        </div>
      ) : (
        <div className="applicant__unlock">
          <div className="applicant__unlock-actions">
            {/* A disabled button takes no hover, so a `title` here was never shown:
                the reason is the visible line below, tied to the button. Safety Yellow
                (`primary`), as the confirm dialog's Unlock: one action, one colour. */}
            <Button
              variant="primary"
              size="md"
              iconLeft={ACTION_ICON.unlock}
              disabled={disabled}
              loading={row.busy}
              aria-busy={row.busy}
              aria-describedby={showOffer ? unlockHintId : undefined}
              onClick={() => onUnlock()}
            >
              {row.busy
                ? "Unlocking…"
                : unlockError
                  ? retryOpenButtonLabel(quoteCredits, quoteWaived)
                  : openButtonLabel(quoteCredits, quoteWaived)}
            </Button>
            {/* A REAL zero balance only — an unread balance arrives here as 1 (the
                page's affordance default), so Unlock stays enabled and this never
                shows. Every member can open Credits, so the disabled Unlock always
                gets an enabled next step beside it; it is about the payer's own
                balance, never a signal about this applicant. */}
            {showOffer ? (
              <PortalLink className="bb-btn bb-btn--secondary" href="/credits" pendingLabel="Credits">
                <Icon name={ACTION_ICON.credits} />
                <span>{quoted ? STARTER_PACK_LABEL : "Buy credits"}</span>
              </PortalLink>
            ) : null}
          </div>
          {/* Plain text, not a link: the offer button right above is this band's one
              way to /credits (a second link to the same page would be a redundant tab
              stop on every card). */}
          {showOffer ? (
            <p className="applicant__hint" id={unlockHintId}>
              {quoteWaived
                ? "This RVM applicant was waived by the placement team. Opening costs 0 credits. "
                : quoted && quoteCredits !== null && creditsAvailable !== null
                ? `You need ${creditsLabel(quoteCredits)}, you have ${creditsAvailable}. ` +
                  "The Starter pack has more credits. Guidance only — this is your own " +
                  "balance, never a signal about this applicant."
                : "Buy credits to unlock. Guidance only — this is your own balance, never a signal about this applicant."}
            </p>
          ) : null}
          {/* Transient unlock failure: retryable inline error (the Unlock button
              stays + relabels to "Retry"); aria-live for SRs; never blanks the row. */}
          <div aria-live="polite">
            {unlockError ? <p className="applicant__error">{unlockError}</p> : null}
          </div>
        </div>
      )}
    </div>
  );
}
