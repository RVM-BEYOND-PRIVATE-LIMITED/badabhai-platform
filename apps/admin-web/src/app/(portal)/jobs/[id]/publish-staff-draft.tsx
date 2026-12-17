"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import {
  successToast,
  timelineLink,
} from "../../../../components/admin-action-result-banner";
import { ConfirmDialog } from "../../../../components/confirm-dialog";
import { useToast } from "../../../../components/toast";
import type { AdminActionOutcome } from "../../../../lib/admin-action-result";
import {
  POSTING_REASON_CATEGORIES,
  type PostingReasonCode,
} from "../../../../lib/company-vocabulary";
import { publishStaffDraftAction } from "./publish-staff-draft-actions";

/** No answer at all (offline, or a deploy mid-session): the publish may still have happened. */
export const PUBLISH_UNANSWERED =
  "Couldn't reach BadaBhai, so the job may or may not be live. Refresh the page to check before trying again.";

/**
 * #3274 — "Publish now" for a job staff drafted for a company: the button and its confirmation,
 * with a written reason like the other posting actions. Shown on the job page and straight after
 * "Post for a company". The caller decides who sees it (`manage_postings`) and on which job (a
 * staff draft that names a postable trade); the API checks both again.
 */
export function PublishStaffDraft({
  postingId,
  orgLabel,
  timelineHref = null,
  onPublished,
}: {
  postingId: string;
  /** The company name workers will see on the job. */
  orgLabel: string;
  /** This posting's event timeline, or null for a reader without `read_events`. */
  timelineHref?: string | null;
  onPublished?: () => void;
}) {
  const router = useRouter();
  const { show } = useToast();
  const [confirming, setConfirming] = useState(false);

  function settled(outcome: AdminActionOutcome) {
    // A refusal stays in the dialog, which keeps the reason for a retry.
    if (!outcome.ok) return;
    // Raised here, not by a result banner: this control unmounts once the job is live.
    show(successToast(outcome, timelineLink(timelineHref)));
    onPublished?.();
    router.refresh();
  }

  return (
    <>
      <button type="button" className="btn btn--primary" onClick={() => setConfirming(true)}>
        <Icon name={ACTION_ICON.publish} />
        <span>Publish now</span>
      </button>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        tier="consequential"
        title="Publish this job now?"
        description={
          <>
            This job goes live now in the company&rsquo;s name (<strong>{orgLabel}</strong>). The
            company gets an email. A job in a trade RVM trains then waits in the job approval queue,
            like any company job.
          </>
        }
        changes={[{ label: "Status", before: "Draft", after: "Live" }]}
        categories={POSTING_REASON_CATEGORIES}
        confirmLabel="Publish now"
        icon={ACTION_ICON.publish}
        onConfirm={({ category, text }) =>
          publishStaffDraftAction({
            postingId,
            reasonCode: category as PostingReasonCode,
            reasonText: text,
          }).catch((): AdminActionOutcome => ({ ok: false, error: PUBLISH_UNANSWERED }))
        }
        onSettled={settled}
      />
    </>
  );
}
