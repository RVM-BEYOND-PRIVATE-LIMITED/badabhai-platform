import { redirect } from "next/navigation";
import { requirePayer } from "../../../../../lib/auth";
import { agentPostingRedirect } from "../../../../../lib/posting-routes";
import { PageHeader } from "../../../../../components/page-header";
import { getJobPostingChatSessions } from "../../../../../lib/payer-api";
import { readPostingTradeCatalogue } from "../../../../../lib/posting-trades.server";
import type { JobPostingChatSessionSummary } from "../../../../../lib/contracts";
import { JobPostingChat } from "./job-posting-chat";
import { rethrowNavigation } from "../../../../../lib/navigation-signal";

export const dynamic = "force-dynamic";

/**
 * AI-assisted job posting (ADR-0035) — the chat-first alternative to the manual form.
 *
 * On load this SERVER page calls `GET /payer/job-posting-chat/sessions` (the frozen
 * cross-device entry point): if the payer already has a conversation in progress — very
 * plausibly started in the BadaBhai payer app on their phone, since ownership is the
 * ACCOUNT and not a device/browser session — the client offers "Continue where you left
 * off" instead of a blank chat.
 *
 * The list read is best-effort: a failure degrades to the start-fresh path with an honest
 * note (`loadFailed`), never to fabricated sessions and never to a blocked page. Starting
 * or resuming is an explicit payer action, so merely opening this page creates no session row.
 *
 * Company-only (owner ruling 2026-10-01): it creates a company `job_postings` row, and an agency
 * posts AGENCY jobs only — an agent who opens it is sent to their own New posting form.
 */
export default async function AiPostingChatPage() {
  const session = await requirePayer();
  if (session.role === "agent") redirect(agentPostingRedirect("create"));

  // #3020 — the catalogue the draft's trade is picked from at publish (a company job with none can
  // never go live, #2635). A failure is said at that picker with a Retry (it never throws), and
  // the chat itself still runs.
  const tradesRead = readPostingTradeCatalogue();

  let sessions: JobPostingChatSessionSummary[] = [];
  let loadFailed = false;
  try {
    sessions = await getJobPostingChatSessions();
  } catch (err) {
    rethrowNavigation(err);
    loadFailed = true;
  }

  // Only an unfinished conversation is resumable — published/abandoned ones are history.
  const resumable = sessions.filter(
    (s) => s.status === "active" || s.status === "draft_ready",
  );

  const { trades: postingTrades, problem: postingTradesProblem } = await tradesRead;

  return (
    <>
      {/* A MODE of New posting (the same destination, by conversation) — not a page below it, so
          no back link: the chat's own "Use the manual form instead" is the one way to the form
          (F15), and the rail keeps New posting lit. */}
      <PageHeader
        title="Post with AI"
        description="Have a short conversation instead of filling a form — applicants stay faceless until you unlock them."
      />

      <JobPostingChat
        resumable={resumable}
        loadFailed={loadFailed}
        postingTrades={postingTrades}
        postingTradesProblem={postingTradesProblem}
      />
    </>
  );
}
