"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import type { OrgMemberView, OrgMemberStatus } from "../../../lib/org-members";
import type { OrgRole } from "../../../lib/auth/org-roles";
import { Badge, Button, Dialog, Input } from "../../../components/ds";
import { useToast } from "../../../components/ds/toast-provider";
import { RetryButton } from "../../../components/retry-button";
import { inviteMemberAction, removeMemberAction, type TeamActionResult } from "./actions";
import { NETWORK_ERROR_MESSAGE } from "../../../lib/api-error-messages";
import { rethrowNavigation } from "../../../lib/navigation-signal";

/**
 * The outcome when a request got no answer at all (a dropped connection): the Server Action's
 * promise rejects instead of answering, and inside a transition that rejection would replace the
 * page with the error boundary — losing the typed email. It is reported as a refusal instead.
 */
const NO_ANSWER: TeamActionResult = { ok: false, message: NETWORK_ERROR_MESSAGE };

/**
 * Client TEAM-management UI (Owner-only), wired to the LIVE org API (ADR-0027 / B5.5). Runs in the
 * BROWSER and sees NO secret; it calls the Owner-gated Server Actions, which RE-ASSERT
 * `requireOwner` and bind to the server-held org. Invites are RECRUITER-only (the API rejects
 * `owner`; co-owner/transfer is a later capability), so there is no role picker.
 *
 * PII: members render with a SERVER-MASKED email (`h•••@domain`) + role + status only — never a
 * raw address. The invite email is typed locally and sent to the action; it is never rendered back
 * into the member list or any result message. A member cannot remove themselves or an owner (the
 * affordance is hidden and the API re-checks).
 *
 * UI-1: both blocks are `panel`s — the invite form on the shared `form` spine, the directory as a
 * `panel--table` whose body is the `table` primitive with an empty `state` that says what to do
 * next. The action result is a TONED `alert` band — success (green ✓) or danger (red ⚠) driven by
 * the action's `ok` flag, mirroring accept-invite. The message string is already PII-safe (it
 * never echoes an email), so tone conveys outcome without becoming an enumeration oracle.
 *
 * `members === null` means the list read FAILED (F30): the directory shows the standard in-place
 * error with a Retry, and the invite form stays. On a phone the table is re-laid as one card per
 * member so Remove is on screen without scrolling it sideways (F38, globals.css); because CSS
 * re-display can drop a table's semantics in some engines, every part states its role.
 *
 * REMOVE ASKS FIRST: a row's Remove opens the generic DS Dialog ("Remove <masked email> from your
 * team?" — Cancel / Remove); only its Remove calls the action (and only then is the last result
 * message cleared — asking or cancelling leaves it). A successful removal revalidates /team, so the
 * row leaves the list.
 *
 * FOCUS, ONLY WHEN IT WAS LOST. The Dialog hands focus back to its trigger on close — but a
 * confirmed removal disables every Remove while it runs, so that restore falls to the body. Once
 * the dialog is closed and the removal has settled (and, after a SUCCESS, once the refreshed list
 * has dropped the row), focus goes back to the row's Remove — or to the Members heading when the
 * row is gone. It is put back only when it is still LOST (on the body): a payer who moved on in the
 * meantime — typing in the invite field — is left where they are.
 */
const ROLE_TONE: Record<OrgRole, "brand" | "neutral"> = { owner: "brand", recruiter: "neutral" };
const ROLE_LABEL: Record<OrgRole, string> = { owner: "Owner", recruiter: "Recruiter" };
const STATUS_LABEL: Record<OrgMemberStatus, string> = {
  active: "Active",
  invited: "Invited",
  removed: "Removed",
};
/** The directory's heading — also the NAME of its scroll region (aria-labelledby). */
const MEMBERS_HEADING_ID = "team-members-title";
/** A row's Remove — where focus returns after its confirm. The member id is the org's own. */
const removeButtonId = (memberId: string) => `team-remove-${memberId}`;
const STATUS_TONE: Record<OrgMemberStatus, "success" | "warning" | "neutral"> = {
  active: "success",
  invited: "warning",
  removed: "neutral",
};

export function TeamManager({ members }: { members: OrgMemberView[] | null }) {
  const [email, setEmail] = useState("");
  // `warning` (#3178): an invite that was saved but whose email did not go — not a success.
  const [message, setMessage] = useState<{ ok: boolean; text: string; warning?: boolean } | null>(
    null,
  );
  // The member a Remove is waiting to be confirmed for — the confirm dialog is open while set.
  const [confirming, setConfirming] = useState<OrgMemberView | null>(null);
  const [pending, startTransition] = useTransition();
  const toast = useToast();
  // Where focus goes back once the confirm has closed and any removal has settled: the trigger's
  // id, and — after a successful removal — the member whose row must leave the list first.
  const focusBack = useRef<{ id: string; untilGone: string | null } | null>(null);

  useEffect(() => {
    const back = focusBack.current;
    if (back === null || confirming !== null || pending) return;
    // Removed, but the refreshed list still draws the row: wait for it (never focus the Remove
    // of a member who is already gone).
    if (back.untilGone !== null && members?.some((m) => m.memberId === back.untilGone)) return;
    focusBack.current = null;
    // Only when focus was LOST: the payer may have moved on while it ran — leave them there.
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    (document.getElementById(back.id) ?? document.getElementById(MEMBERS_HEADING_ID))?.focus();
  }, [confirming, pending, members]);

  /**
   * An action's outcome: a success is the portal's one success toast (#2583); a refusal stays in
   * this panel's region, beside the form it is about.
   *
   * #3178 — an invite saved WITHOUT its email is not a success: no toast, a warning band in the
   * panel that stays until the next action, so the owner knows the teammate has no link yet.
   */
  function report(res: { ok: boolean; message: string; emailNotSent?: true }) {
    if (res.ok && res.emailNotSent) {
      setMessage({ ok: true, text: res.message, warning: true });
    } else if (res.ok) {
      setMessage(null);
      toast.show({ tone: "success", message: res.message });
    } else {
      setMessage({ ok: false, text: res.message });
    }
  }

  function onInvite(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    startTransition(async () => {
      let res: TeamActionResult;
      try {
        res = await inviteMemberAction({ email });
      } catch (err) {
        rethrowNavigation(err);
        res = NO_ANSWER;
      }
      report(res);
      if (res.ok) setEmail("");
    });
  }

  function askRemove(member: OrgMemberView) {
    focusBack.current = { id: removeButtonId(member.memberId), untilGone: null };
    setConfirming(member);
  }

  function confirmRemove() {
    const member = confirming;
    if (member === null) return;
    setMessage(null);
    setConfirming(null);
    startTransition(async () => {
      let res: TeamActionResult;
      try {
        res = await removeMemberAction({ memberId: member.memberId });
      } catch (err) {
        rethrowNavigation(err);
        res = NO_ANSWER;
      }
      report(res);
      // The action revalidated /team: focus waits for the refreshed list to drop the row.
      if (res.ok && focusBack.current !== null) {
        focusBack.current = { ...focusBack.current, untilGone: member.memberId };
      }
    });
  }

  return (
    <>
      <section className="panel">
        <div className="panel__head">
          <h2 className="panel__title">Invite a recruiter</h2>
        </div>
        <div className="panel__body">
          <form className="form" onSubmit={onInvite}>
            <Input
              id="invite-email"
              label="Email"
              type="email"
              iconLeft="envelope"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="recruiter@yourcompany.example"
              autoComplete="off"
            />
            <p className="form__hint">
              Recruiters can post, search, unlock and buy credits. Managing the team stays with
              owners.
            </p>
            <div className="form-actions">
              <Button type="submit" variant="primary" loading={pending} aria-busy={pending}>
                {pending ? "Working…" : "Send invite"}
              </Button>
            </div>
          </form>
          <div aria-live="polite" className="form-status">
            {message ? (
              <div
                className={`alert ${
                  message.warning
                    ? "alert--warning"
                    : message.ok
                      ? "alert--success"
                      : "alert--danger"
                }`}
              >
                <Icon
                  name={message.ok && !message.warning ? "check-circle" : "warning-circle"}
                  className="alert__icon"
                />
                <div className="alert__text">
                  <p className="alert__body">{message.text}</p>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </section>

      <section className="panel panel--table">
        <div className="panel__head">
          <div className="panel__text">
            {/* tabIndex -1: focus can be PUT here (after a removed row is gone), never Tabbed to. */}
            <h2 className="panel__title" id={MEMBERS_HEADING_ID} tabIndex={-1}>
              Members
            </h2>
            <p className="panel__sub">
              Everyone who can sign in to this hiring desk. Emails stay masked.
            </p>
          </div>
        </div>
        <div className="panel__body">
          {members === null ? (
            <div className="state state--error">
              <span className="state__icon">
                <Icon name="warning-circle" />
              </span>
              <h3 className="state__title">We couldn&rsquo;t load your team</h3>
              <p className="state__body">
                Nothing has changed — everyone still has the access they had. You can still invite a
                recruiter above; retry to see the list.
              </p>
              <div className="state__actions">
                <RetryButton />
              </div>
            </div>
          ) : members.length === 0 ? (
            <div className="state">
              <span className="state__icon">
                <Icon name={ACTION_ICON.users} />
              </span>
              <h3 className="state__title">No members yet</h3>
              <p className="state__body">
                Invites you send appear here as “invited” until they accept.
              </p>
              <div className="state__actions">
                {/* Same-page recovery: the invite field is directly above. */}
                <a className="bb-btn bb-btn--secondary bb-btn--sm" href="#invite-email">
                  Invite a recruiter
                </a>
              </div>
            </div>
          ) : (
            <div
              className="tablewrap"
              tabIndex={0}
              role="region"
              aria-labelledby={MEMBERS_HEADING_ID}
            >
              <table className="table" role="table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th scope="col" role="columnheader">
                      Member
                    </th>
                    <th scope="col" role="columnheader">
                      Role
                    </th>
                    <th scope="col" role="columnheader">
                      Status
                    </th>
                    <th scope="col" role="columnheader">
                      Manage
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {members.map((m) => (
                    <tr key={m.memberId} role="row">
                      <td className="mono" role="cell">
                        {m.emailMasked}
                        {m.isSelf ? (
                          <>
                            {" "}
                            <Badge tone="info">You</Badge>
                          </>
                        ) : null}
                      </td>
                      <td role="cell">
                        <Badge tone={ROLE_TONE[m.orgRole]}>{ROLE_LABEL[m.orgRole]}</Badge>
                      </td>
                      <td role="cell">
                        <Badge tone={STATUS_TONE[m.status]}>{STATUS_LABEL[m.status]}</Badge>
                      </td>
                      <td className="rowactions" role="cell">
                        {m.isSelf || m.orgRole === "owner" ? (
                          // Decorative placeholder: this row has no remove affordance (own row
                          // or an owner). Hidden from AT so the cell reads as empty, not as "—".
                          <span aria-hidden="true">—</span>
                        ) : (
                          <Button
                            id={removeButtonId(m.memberId)}
                            variant="secondary"
                            size="sm"
                            disabled={pending}
                            onClick={() => askRemove(m)}
                          >
                            Remove
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Remove asks first — the generic DS Dialog (never the credit-spend confirm). */}
      <Dialog
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        title={confirming ? `Remove ${confirming.emailMasked} from your team?` : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirming(null)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={confirmRemove}>
              Remove
            </Button>
          </>
        }
      >
        They will lose access to this hiring desk.
      </Dialog>
    </>
  );
}
