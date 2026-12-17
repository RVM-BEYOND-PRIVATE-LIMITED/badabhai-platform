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
import {
  POSTING_REASON_CATEGORIES,
  type PostingReasonCode,
} from "../../../../lib/company-vocabulary";
import { publishStaffDraftAction } from "./publish-staff-draft-actions";
import { PUBLISH_UNANSWERED, type PublishStaffDraftOutcome } from "./publish-staff-draft-copy";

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
  onMaybeLive,
}: {
  postingId: string;
  /** The company name workers will see on the job. */
  orgLabel: string;
  /** This posting's event timeline, or null for a reader without `read_events`. */
  timelineHref?: string | null;
  /** What to do once it is live. Omitted, the page reloads to show the job as it now is. */
  onPublished?: () => void;
  /** The publish failed in a way that may have left the job live. */
  onMaybeLive?: () => void;
}) {
  const router = useRouter();
  const { show } = useToast();
  const [confirming, setConfirming] = useState(false);

  function settled(outcome: PublishStaffDraftOutcome) {
    // A refusal stays in the dialog, which keeps the reason for a retry.
    if (!outcome.ok) {
      if (outcome.maybeLive) onMaybeLive?.();
      return;
    }
    // Raised here, not by a result banner: this control unmounts once the job is live.
    show(successToast(outcome, timelineLink(timelineHref)));
    if (onPublished) onPublished();
    else router.refresh();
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
          }).catch(
            (): PublishStaffDraftOutcome => ({
              ok: false,
              error: PUBLISH_UNANSWERED,
              maybeLive: true,
            }),
          )
        }
        onSettled={settled}
      />
    </>
  );
}
