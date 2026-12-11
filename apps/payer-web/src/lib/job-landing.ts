/**
 * Config + link building for the PUBLIC `/j/<id>` job landing page (#3196).
 *
 * WHY IT EXISTS. Campus sends a student to `<BADABHAI_JOB_LINK_BASE>/j/<posting
 * id>` (the base is `https://payer.badabhai.ai`). That URL had no route, so a
 * shared job link opened by anyone WITHOUT the worker app installed 404'd — the
 * same dead end the `/i/<code>` referral resolver existed to fix. This page is
 * the fallback leg: it opens the app at the job when it is installed, and sends
 * a phone without it to the Play Store.
 *
 * NOT server-only: nothing here holds a secret — only the public app id and a
 * public link shape — so it is unit-testable.
 */
import { playStoreBrowseUrl, workerAppId } from "./invite-landing";

/**
 * The stable job URL a Campus student is sent to. Kept as one function so the
 * page, its tests and any future share surface build the same shape.
 */
export function jobLandingUrl(jobId: string): string {
  return `https://payer.badabhai.ai/j/${encodeURIComponent(jobId)}`;
}

/** The posting id shape: a UUID. Anything else is not a job this app can open. */
const JOB_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Is this a well-formed posting id? Used only to decide the link to render. */
export function isWellFormedJobId(jobId: string): boolean {
  return JOB_ID_RE.test(jobId);
}

/**
 * THE `intent://` LEG. "Open in BadaBhai": open the app at the job when it is
 * installed; otherwise go where `S.browser_fallback_url` says (the Play Store
 * listing, which carries no referral payload — a job link does not attribute an
 * invite).
 *
 * The nested fallback URL is percent-encoded: an unencoded `&` would terminate
 * the intent's own parameter list and strand a worker without the app.
 */
export function jobIntentUrl(jobId: string): string {
  const fallback = encodeURIComponent(playStoreBrowseUrl());
  return (
    `intent://j/${encodeURIComponent(jobId)}#Intent;scheme=badabhai;` +
    `package=${workerAppId()};S.browser_fallback_url=${fallback};end`
  );
}
