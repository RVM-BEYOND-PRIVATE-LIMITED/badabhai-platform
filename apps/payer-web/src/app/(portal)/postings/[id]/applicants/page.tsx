import { redirect } from "next/navigation";
import { z } from "zod";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import { requirePayer } from "../../../../../lib/auth";
import {
  getApplicantFeed,
  getApplicantStageOptions,
  getDashboard,
} from "../../../../../lib/payer-api";
import type { ApplicantFeed, UnlockHistoryItem } from "../../../../../lib/contracts";
import { COMPANY_POSTING_ROUTES } from "../../../../../lib/posting-routes";
import { liveUnlocksFor } from "../../../../../lib/unlock-history";
import { readUnlockContacts } from "../../../../../lib/unlock-contact.server";
import { Card } from "../../../../../components/ds";
import { PageHeader } from "../../../../../components/page-header";
import { PortalLink } from "../../../../../components/portal-link";
import { RetryButton } from "../../../../../components/retry-button";
import { PublishedReachNotice } from "../../../../../components/published-reach-notice";
import { PUBLISHED_REACH_PARAM, parsePublishedReach } from "../../../../../lib/published-reach";
import { ApplicantActions } from "./applicant-actions";
import { rethrowNavigation } from "../../../../../lib/navigation-signal";

export const dynamic = "force-dynamic";

/**
 * Faceless applicant feed for one of the payer's OWN company postings (ADR-0019 Decision E).
 *
 * XB-A: the feed is fetched payer-scoped; a posting that isn't the payer's returns null ⇒ a
 * NEUTRAL not-found (no cross-tenant existence oracle). XB-C: applicants are faceless (opaque id
 * + banded taxonomy signals) — no name/phone/employer.
 *
 * COMPANY postings only. An agent is sent to the posting's details BEFORE any read: an agency's
 * older company postings are view-only (owner ruling 2026-10-01), and this feed unlocks
 * contacts. An agency's OWN postings have their own feed, `/agency/jobs/<id>/applicants` (#1956),
 * which the same endpoint serves since #1955 — this company route is never its way in.
 *
 * The page NAMES ITS POSTING (in the back link and the description) from the read it already
 * makes: the dashboard read carries the payer's postings list. No extra fetch; if that read fails
 * or the posting is not in it, the head falls back to generic words.
 *
 * BALANCE (shown ONCE): the shell header's credits chip is the balance. This page still reads it,
 * independently, as an AFFORDANCE for the unlock band (a real zero disables Unlock; an unread
 * balance never does) — it does not print it a second time. A zero balance always links to
 * Credits: every member can buy (owner ruling 2026-10-07), so the feed takes no org role.
 *
 * ALREADY UNLOCKED: the same dashboard read carries the payer's own unlock history; its LIVE
 * grants for this feed's workers start those rows unlocked (an unlock is one grant per payer and
 * worker — ADR-0010 sign-off 1). A failed read starts every row locked, as before.
 *
 * A malformed id is the same neutral not-found as an unknown one, decided BEFORE any read (the
 * id never reaches the API path), like the posting's detail and edit pages.
 */
export default async function ApplicantsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  /** `?reached=N` — set by the create form's publish (see `lib/published-reach.ts`). */
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requirePayer();
  const { id } = await params;
  const query = (await searchParams) ?? {};
  if (session.role === "agent") redirect(`/postings/${encodeURIComponent(id)}`);

  if (!z.string().uuid().safeParse(id).success) {
    return (
      <div className="applicants-page">
        {/* No posting to go back to (see the not-found branch below). */}
        <PageHeader {...applicantsHeader(id, null)} back={undefined} />
        <PostingNotFound />
      </div>
    );
  }

  // The two concerns are DECOUPLED (C2): a failure fetching the balance/dashboard must
  // NOT blank the applicant feed. The feed is the page's primary content; the balance is
  // only an affordance signal. Each has its own try/catch and its own degraded state.
  let feed: ApplicantFeed | null = null;
  let feedError = false;
  let notFound = false;
  try {
    feed = await getApplicantFeed(id);
    if (!feed) notFound = true;
  } catch (err) {
    rethrowNavigation(err);
    feedError = true;
  }

  let balance: number | null = null;
  let roleTitle: string | null = null;
  let postingStatus: string | null = null;
  let unlocks: UnlockHistoryItem[] = [];
  // When the balance was read (#2585 — the feed orders it against an unlock's read-back).
  const balanceAsOf = Date.now();
  try {
    const dashboard = await getDashboard({ withPostings: true });
    balance = dashboard.credits.balance;
    const posting = dashboard.postings.find((p) => p.id === id);
    roleTitle = posting?.roleTitle ?? null;
    postingStatus = posting?.status ?? null;
    unlocks = dashboard.unlocks;
  } catch (err) {
    rethrowNavigation(err);
    // Balance unavailable → the feed renders with Unlock enabled; never blank it.
    balance = null;
  }

  // #2747 — the board's stages, read once per board load; a failed/off read leaves today's board.
  let stageOptions = null;
  try {
    stageOptions = await getApplicantStageOptions();
  } catch (err) {
    rethrowNavigation(err);
    stageOptions = null;
  }

  const header = applicantsHeader(id, roleTitle);

  // `.applicants-page` only NAMESPACES this screen's layout rules (see the "APPLICANT FEED
  // (DS1.3 · W2-B polish)" block in globals.css); it carries no styling of its own.
  if (feed && feed.applicants.length > 0) {
    const granted = liveUnlocksFor(
      unlocks,
      feed.applicants.map((a) => a.workerId),
      Date.now(),
    );
    // #2747 — the contact read for what this company already opened. Read on every open, never
    // cached; a 404 (the rule off) keeps today's relay + résumé screen.
    const contacts = await readUnlockContacts(Object.values(granted));
    return (
      <div className="applicants-page">
        {/* The feed renders its own head: the New / Shortlist tabs are its state and sit in the
            head's toolbar row. */}
        <ApplicantActions
          header={header}
          postingId={feed.postingId}
          applicants={feed.applicants}
          // Balance is an affordance hint only. If it failed to load (null), keep unlock
          // ENABLED — the no-oracle server still makes the real decision; we never block on a
          // UI-side balance we couldn't read.
          balance={balance ?? 1}
          balanceAsOf={balanceAsOf}
          // Only this feed's workers, only live grants — the client gets no unlock id it has no
          // row for. Request time: this page is force-dynamic.
          unlocked={granted}
          stageOptions={stageOptions}
          contacts={contacts}
        />
      </div>
    );
  }

  return (
    <div className="applicants-page">
      {/* Not found: there is no posting to go back to, so no back link; the state's own link to
          Postings is the way out (the header trail is not drawn on the narrowest phones). */}
      <PageHeader {...header} back={notFound ? undefined : header.back} />

      {/* A fresh publish lands HERE with no applicants yet — confirm how many it reached. Only a
          posting known to be LIVE claims a reach: a stale link onto a since-paused one shows none. */}
      {notFound || postingStatus !== "open" ? null : (
        <PublishedReachNotice reached={parsePublishedReach(query[PUBLISHED_REACH_PARAM])} />
      )}

      {notFound ? (
        <PostingNotFound />
      ) : feedError || !feed ? (
        <Card>
          <div className="state state--error">
            <span className="state__icon">
              <Icon name="warning-circle" />
            </span>
            <h2 className="state__title">We couldn&rsquo;t load applicants</h2>
            <p className="state__body">
              This is usually temporary — nothing about this posting has changed. Please retry.
            </p>
            <div className="state__actions">
              <RetryButton />
            </div>
          </div>
        </Card>
      ) : (
        <Card>
          <div className="state">
            <span className="state__icon">
              <Icon name={ACTION_ICON.users} />
            </span>
            <h2 className="state__title">No applicants on this posting yet</h2>
            <p className="state__body">
              Matching workers appear here — faceless — as they apply. Nothing is needed from you
              meanwhile; a wider skill list on the posting reaches more of them.
            </p>
          </div>
        </Card>
      )}
    </div>
  );
}

/** The screen's head text, named from the payer's own postings read (null → generic words). */
function applicantsHeader(id: string, roleTitle: string | null) {
  return {
    // Back to the posting this feed belongs to, by its own name (its detail page's H1).
    back: { href: `/postings/${id}`, label: roleTitle ?? "Posting details" },
    title: "Applicants",
    description: roleTitle
      ? `Everyone who applied to ${roleTitle}, best match first and faceless until you unlock a contact.`
      : "Everyone who applied to this posting, best match first and faceless until you unlock a contact.",
  };
}

/**
 * NEUTRAL not-found (XB-A): the copy is the UNION of "does not exist" and "not yours", so it can
 * never be read as an existence oracle for another payer's posting. A malformed id gets it too.
 */
function PostingNotFound() {
  return (
    <Card>
      <div className="state">
        <span className="state__icon">
          <Icon name="file-dashed" />
        </span>
        <h2 className="state__title">No posting found here</h2>
        <p className="state__body">It may not exist, or it isn&rsquo;t one of your postings.</p>
        <div className="state__actions">
          <PortalLink
            className="bb-btn bb-btn--secondary"
            href={COMPANY_POSTING_ROUTES.list}
            pendingLabel="Postings"
          >
            <Icon name={ACTION_ICON.posting} />
            <span>Postings</span>
          </PortalLink>
        </div>
      </div>
    </Card>
  );
}
