"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@badabhai/icons";
import { approveCampusAdminAction } from "./actions";
import { DataGrid, type GridColumn } from "../../../components/data-grid";
import { DateCell } from "../../../components/date-cell";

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

  // UI revamp P2c/P2d: the console's data grid, small and fixed (no column chooser): the person
  // labels the row, the day is an IST day with the exact time on hover, Approve keeps its target.
  const columns: GridColumn<CampusApprovalRow>[] = [
    {
      id: "name",
      header: "Name",
      rowHeader: true,
      cell: (r) => r.name ?? "Name withheld",
      title: (r) => r.name ?? undefined,
    },
    { id: "campus-role", header: "Campus role", cell: (r) => r.campusRoleLabel },
    { id: "role", header: "BadaBhai role", cell: (r) => r.roleLabel },
    { id: "linked", header: "First signed in", width: "date", cell: (r) => <DateCell value={r.linkedAt} /> },
    {
      id: "action",
      header: "Action",
      width: "short",
      cell: (r) => (
        <button
          className="btn btn--primary btn--sm"
          type="button"
          disabled={pending}
          onClick={() => approve(r.adminId)}
        >
          <Icon name="check" />
          {busy === r.adminId ? "Approving…" : "Approve"}
        </button>
      ),
    },
  ];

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
      <DataGrid
        id="campus-approvals"
        caption="Campus admins waiting for approval"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.adminId}
        viewControls={false}
      />
    </section>
  );
}
