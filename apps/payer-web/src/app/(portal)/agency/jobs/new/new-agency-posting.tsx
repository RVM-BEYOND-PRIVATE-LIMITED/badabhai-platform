"use client";

import type { ReactNode } from "react";
import type { MatchSkillWire, PostingTradeFormWire } from "../../../../../lib/contracts";
import { AgencyJobForm } from "../../dashboard/agency-job-form";
import { usePortalNavigation } from "../../../../../components/portal-navigation";
import { createAgencyJobAction } from "../../dashboard/jobs-actions";
import { agencyErrorMessage } from "../../../../../lib/agency-messages";
import { rethrowNavigation } from "../../../../../lib/navigation-signal";

/**
 * The agency's CREATE form on its own page (`/agency/jobs/new`). The form, its worker-card gap
 * rule and the live action are the ones the dashboard's inline form used — only the placement
 * moved: "New posting" is one destination, reached the same way from the rail, the dashboard
 * and the Postings list.
 *
 * Runs in the browser and sees no secret: the Server Action binds to the server-held session
 * (XB-A) and re-checks the role and the card rule itself. The match vocabulary (#2104) is handed
 * down from the page's own server read for the same reason — the picker never fetches it. On
 * success the payer lands on the posting they just published; Cancel returns to the list — each
 * with the shell's "Opening …" cue while the page renders. `lead` is the page head, drawn at the
 * top of the form column so the preview rail starts level with it.
 */
export function NewAgencyPosting({
  matchSkills,
  postingTrades,
  lead,
  payerRef,
}: {
  matchSkills: MatchSkillWire[];
  postingTrades?: PostingTradeFormWire[];
  lead: ReactNode;
  payerRef?: string;
}) {
  const { navigate } = usePortalNavigation();
  return (
    <AgencyJobForm
      mode="create"
      matchSkills={matchSkills}
      postingTrades={postingTrades}
      lead={lead}
      payerRef={payerRef}
      submitLabel="Publish posting"
      onCancel={() => navigate("/agency/jobs", { pendingLabel: "Postings" })}
      onSubmit={async (input) => {
        let res: Awaited<ReturnType<typeof createAgencyJobAction>>;
        try {
          res = await createAgencyJobAction(input);
        } catch (err) {
          rethrowNavigation(err);
          // A rejected Server Action promise (offline / deploy mid-session) is a failed publish:
          // the form says so and keeps what was typed, instead of spinning for good.
          return { ok: false, error: agencyErrorMessage("network_error") };
        }
        if (!res.ok) return { ok: false, error: agencyErrorMessage(res.error) };
        navigate(`/agency/jobs/${res.job.id}`, { pendingLabel: res.job.title });
        return { ok: true };
      }}
    />
  );
}
