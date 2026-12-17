import { postingTradeFor } from "@badabhai/taxonomy";
import { PublishStaffDraft } from "./publish-staff-draft";

/**
 * #3274 — the job page's panel for a draft staff created for a company: what it waits for, and
 * "Publish now". The page renders it only for a staff draft and a `manage_postings` session.
 *
 * A draft that names no trade companies can post is always refused by the API, and the console
 * cannot add a trade to it, so the panel says that instead of offering a button that can only
 * fail. `undefined` means an older API left the field out: unknown, so the button stays.
 */
export function StaffDraftPanel({
  postingId,
  orgLabel,
  roleKind,
  timelineHref,
}: {
  postingId: string;
  orgLabel: string;
  roleKind: string | null | undefined;
  timelineHref: string | null;
}) {
  const publishable = roleKind === undefined || postingTradeFor(roleKind) !== undefined;
  return (
    <section className="panel" aria-labelledby={`staff-draft-${postingId}`}>
      <div className="panel__head">
        <div className="panel__text">
          <h2 className="panel__title" id={`staff-draft-${postingId}`}>
            Staff draft, not live yet
          </h2>
          <p className="panel__sub">
            {publishable ? (
              <>
                Staff drafted this job for <strong>{orgLabel}</strong>. The company can publish it
                from its own job list, or you can publish it for them now.
              </>
            ) : (
              <>
                Staff drafted this job for <strong>{orgLabel}</strong> without a trade companies can
                post, so it can&rsquo;t be published from here. The company picks a trade, then
                publishes it.
              </>
            )}
          </p>
        </div>
      </div>
      {publishable ? (
        <div className="panel__body">
          <PublishStaffDraft
            postingId={postingId}
            orgLabel={orgLabel}
            timelineHref={timelineHref}
          />
        </div>
      ) : null}
    </section>
  );
}
