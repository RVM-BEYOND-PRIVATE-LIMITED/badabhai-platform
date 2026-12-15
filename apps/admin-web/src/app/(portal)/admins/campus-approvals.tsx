"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@badabhai/icons";
import { approveCampusAdminAction } from "./actions";

export interface CampusApprovalRow {
  adminId: string;
  /** The name from the admin directory (an audited identity read), or null when withheld. */
  name: string | null;
  campusRoleLabel: string;
  roleLabel: string;
  linkedAt: string;
}

/**
 * #3241 / ADR-0074 (owner ruling R2) — Campus admins who signed in with Campus and wait for a
 * BadaBhai super admin's approval, once per person. The role comes from Campus and is shown so the
 * approver knows what they are letting in; approving does not change it.
 */
export function CampusApprovals({ rows }: { rows: CampusApprovalRow[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  function approve(id: string) {
    setBusy(id);
    startTransition(async () => {
      const res = await approveCampusAdminAction(id);
      setMessage(res.ok ? { ok: true, text: res.message ?? "Approved." } : { ok: false, text: res.error });
      setBusy(null);
      router.refresh();
    });
  }

  return (
    <section className="panel" aria-labelledby="ad-campus">
      <div className="panel__head">
        <h2 className="panel__title" id="ad-campus">
          <Icon name="hourglass" /> Waiting for approval (Campus)
        </h2>
        <p className="panel__sub">
          These Campus admins signed in with Campus for the first time. Approve each person once to
          let them in. Their BadaBhai role comes from their Campus role and never includes super
          admin.
        </p>
      </div>
      <div role="status" aria-live="polite">
        {message ? (
          <span className={message.ok ? "auth-note" : "auth-error"}>{message.text}</span>
        ) : null}
      </div>
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Campus role</th>
            <th scope="col">BadaBhai role</th>
            <th scope="col">First signed in</th>
            <th scope="col">
              <span className="sr-only">Action</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.adminId}>
              <th scope="row">{r.name ?? "Name withheld"}</th>
              <td>{r.campusRoleLabel}</td>
              <td>{r.roleLabel}</td>
              <td>{new Date(r.linkedAt).toLocaleDateString("en-IN")}</td>
              <td>
                <button
                  className="btn btn--primary btn--sm"
                  type="button"
                  disabled={pending}
                  onClick={() => approve(r.adminId)}
                >
                  <Icon name="check" />
                  {busy === r.adminId ? "Approving…" : "Approve"}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
