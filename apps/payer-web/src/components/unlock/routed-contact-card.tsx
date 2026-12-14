/**
 * Shared unlock→reveal CARDS (DS1.5) — the routed-contact + masked-resume reveal surfaces,
 * extracted VERBATIM from the applicant feed so every payer surface renders ONE implementation.
 *
 * SHARED (no "use client"): purely presentational — no hooks, no handlers, no network. The caller
 * passes the already-mapped, PII-free view (from lib/unlock-view). Style is DS Card + tokens only.
 *
 * FACELESS / ADR-0010 F-4: there is deliberately NO field here that could show a phone or a number.
 * `ContactView`/`RevealView` carry neither, so a raw phone is a COMPILE error, not a review miss —
 * the routed artifact is an opaque, expiring relay; the masked resume is initials + a link only.
 */
import { ACTION_ICON, Icon } from "@badabhai/icons";
import type { ContactView, RevealView } from "../../lib/unlock-view";
import { Card } from "../ds";

/** Format an ISO timestamp as YYYY-MM-DD (no time component reaches the DOM). */
function day(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : d.toISOString().slice(0, 10);
}

/**
 * Renders the LIVE reveal: a ROUTED relay handle ONLY (ADR-0010 F-4). There is NO
 * field here that could show a phone or a number — the artifact is an opaque, expiring
 * relay; the raw contact stays server-side and is never sent to the browser. The words are plain
 * (#2585): a "contact reference" reached "through BadaBhai" — no "routed" or "relay".
 */
export function RoutedContactCard({ view }: { view: Extract<ContactView, { kind: "routed" }> }) {
  return (
    <Card variant="flat" padding="sm" className="reveal-card">
      <p className="reveal-card__lead">
        <strong>Contact reference.</strong> This is how you reach them through BadaBhai —{" "}
        <strong>not a phone number</strong>. Contact through BadaBhai isn&rsquo;t open yet, so there
        is nothing to dial or message today; the reference ends with your access.
      </p>
      <dl className="reveal-card__dl">
        <dt>Reference</dt>
        <dd className="bb-mono">{view.relayHandle}</dd>
        <dt>Channel</dt>
        <dd>{view.channel === "in_app_relay" ? "In the BadaBhai app" : "Proxy number"}</dd>
        <dt>Access until</dt>
        <dd className="bb-mono">{day(view.expiresAt)}</dd>
      </dl>
    </Card>
  );
}

/** A short, human file-type label for a Campus upload (never rendered raw). */
function fileLabel(contentType: string | undefined): string | null {
  if (contentType === undefined) return null;
  if (contentType === "application/pdf") return "PDF";
  if (
    contentType === "application/msword" ||
    contentType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return "Word";
  }
  return null;
}

/**
 * LIVE résumé reveal (XB-E, POST /payer/resume-disclosures): a link + NO phone.
 * There is no field here that could show a raw phone — the artifact carries none.
 * The live wire has no initials field (masking lives inside the PDF), so the
 * candidate line renders the masked initials when present, else a neutral label.
 *
 * #3119 item 5 — a Campus-only application answers `source: "campus_own"` with
 * the student's OWN uploaded file. That is opened or downloaded (PDF or Word),
 * never described as a masked PDF, and the link is short-lived so it is never
 * stored.
 */
export function MaskedResumeCard({ view }: { view: Extract<RevealView, { kind: "masked" }> }) {
  const campus = view.source === "campus_own";
  const kind = fileLabel(view.contentType);
  return (
    <Card variant="flat" padding="sm" className="reveal-card">
      <p className="reveal-card__lead">
        {campus ? (
          <>
            <strong>Student&rsquo;s résumé.</strong> Uploaded by the student on Campus.
          </>
        ) : (
          <>
            <strong>Masked resume.</strong> Identity is masked —{" "}
            <strong>no phone, no full name</strong> is shown.
          </>
        )}
      </p>
      <dl className="reveal-card__dl">
        <dt>Applicant</dt>
        <dd className="bb-mono">{view.displayInitials ?? (campus ? "Applicant" : "Masked applicant")}</dd>
        <dt>Resume</dt>
        <dd>
          {/* It opens in a NEW TAB: the external-link icon shows it, and the link's name says it. */}
          <a
            className="reveal-card__ext"
            href={view.resumeUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <span>
              {campus
                ? `Open résumé${kind === null ? "" : ` (${kind})`}`
                : "Open masked resume (PDF)"}
            </span>
            <Icon name={ACTION_ICON.external} />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </dd>
        <dt>Access until</dt>
        <dd className="bb-mono">{day(view.expiresAt)}</dd>
      </dl>
    </Card>
  );
}

/**
 * #3119 item 5 — a Campus-only application whose student has no résumé link to
 * give. "Try again later" only when Campus could not be reached (`retryable`).
 */
export function ResumeNotAvailableCard({ retryable }: { retryable: boolean }) {
  return (
    <Card variant="flat" padding="sm" className="reveal-card">
      <p className="reveal-card__lead">
        <strong>Résumé not available.</strong>
      </p>
      {retryable ? <p className="reveal-card__lead">Try again later.</p> : null}
    </Card>
  );
}
