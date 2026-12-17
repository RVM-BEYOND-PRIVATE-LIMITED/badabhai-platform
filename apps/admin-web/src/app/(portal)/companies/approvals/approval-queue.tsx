"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import { successToast, timelineLink } from "../../../../components/admin-action-result-banner";
import { ConfirmDialog } from "../../../../components/confirm-dialog";
import { StatusPill } from "../../../../components/status-pill";
import { useToast } from "../../../../components/toast";
import type { AdminActionOutcome } from "../../../../lib/admin-action-result";
import {
  COMPANY_APPROVAL_DECISIONS,
  COMPANY_APPROVAL_UNANSWERED,
  companyApprovalCopy,
  companyApprovalReasons,
  type CompanyApprovalDecision,
} from "../../../../lib/company-approval";
import type {
  CompanyKind,
  CompanyReasonCode,
  CompanyStatus,
} from "../../../../lib/company-vocabulary";
import { formatCount, shortId } from "../../../../lib/format";
import { updateCompanyAction } from "../actions";

/**
 * THE QUEUE DOES NOT RE-READ ITSELF AFTER A DECISION. Every read of the list spends one name of
 * the admin's hourly name budget per row, so a refresh per decision would turn the names into ids
 * after about a dozen, and the rows would move up under the pointer. A decided row stays where it
 * is and says what was decided; "Refresh queue" loads the next companies when the admin is ready.
 */
interface Queue {
  decided: Readonly<Record<string, CompanyApprovalDecision>>;
  record: (id: string, decision: CompanyApprovalDecision) => void;
}
const QueueContext = createContext<Queue>({ decided: {}, record: () => undefined });

/** Mount it with the row ids as its `key`: a new set of rows starts with nothing decided. */
export function ApprovalQueueProvider({ children }: { children: ReactNode }) {
  const [decided, setDecided] = useState<Queue["decided"]>({});
  const record = useCallback(
    (id: string, decision: CompanyApprovalDecision) =>
      setDecided((all) => ({ ...all, [id]: decision })),
    [],
  );
  const queue = useMemo(() => ({ decided, record }), [decided, record]);
  return <QueueContext.Provider value={queue}>{children}</QueueContext.Provider>;
}

/** How many rows on screen are decided, and the one way to load the ones after them. */
export function RefreshQueue() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const count = Object.keys(useContext(QueueContext).decided).length;
  return (
    <div className="state__actions">
      <span className="panel__sub" role="status">
        {count > 0 ? `${formatCount(count)} decided on this page` : ""}
      </span>
      <button
        type="button"
        className="btn btn--ghost btn--sm"
        disabled={pending}
        onClick={() => startTransition(() => router.refresh())}
      >
        <Icon name={ACTION_ICON.retry} />
        <span>{pending ? "Refreshing…" : "Refresh queue"}</span>
      </button>
    </div>
  );
}

/** One row's Approve, Reject and Suspend, each confirmed with a reason. */
export function CompanyApprovalActions({
  company,
  timelineHref,
}: {
  company: { id: string; name: string | null; kind: CompanyKind; status: CompanyStatus };
  /** Null for a session without `read_events`, which that page would turn away. */
  timelineHref: string | null;
}) {
  const { decided, record } = useContext(QueueContext);
  const { show } = useToast();
  const [asking, setAsking] = useState<CompanyApprovalDecision | null>(null);
  const saved = useRef(false);
  const cell = useRef<HTMLDivElement>(null);
  const subject = company.name?.trim() || shortId(company.id);
  const decision = decided[company.id];

  // The API refuses every edit of an archived company (409), so no decision is offered.
  if (company.status === "archived") {
    return <span className="table__meta">Restore it to decide</span>;
  }

  async function decide(
    next: CompanyApprovalDecision,
    reason: { category: string; text: string },
  ): Promise<AdminActionOutcome> {
    // A Server Action that never answers REJECTS, and an unhandled one replaces the page (#3241).
    const outcome: AdminActionOutcome = await updateCompanyAction(
      company.id,
      { verification_status: next },
      { reasonCode: reason.category as CompanyReasonCode, reasonText: reason.text },
    ).catch(() => ({ ok: false as const, error: COMPANY_APPROVAL_UNANSWERED }));
    if (outcome.ok) {
      const done = { ...outcome, message: companyApprovalCopy(next, { ...company, subject }).done };
      show(successToast(done, timelineLink(timelineHref)));
      saved.current = true;
      record(company.id, next);
    }
    return outcome;
  }

  return (
    // It takes the focus back from the dialog once the buttons it opened from are gone.
    <div className="approval-actions" ref={cell} tabIndex={-1}>
      {decision ? (
        <StatusPill value={decision} />
      ) : (
        COMPANY_APPROVAL_DECISIONS.map((option) => (
          <button
            key={option}
            type="button"
            className={`btn btn--sm ${option === "verified" ? "btn--primary" : "btn--ghost"}`}
            aria-label={`${companyApprovalCopy(option, { ...company, subject }).action} ${subject}`}
            onClick={() => setAsking(option)}
          >
            {companyApprovalCopy(option, { ...company, subject }).action}
          </button>
        ))
      )}
      {COMPANY_APPROVAL_DECISIONS.map((option) => {
        const copy = companyApprovalCopy(option, { ...company, subject });
        return (
          <ConfirmDialog
            key={option}
            open={asking === option}
            onClose={() => setAsking(null)}
            tier="consequential"
            title={copy.title}
            description={copy.description}
            changes={[
              {
                label: "Verification",
                before: <StatusPill value="pending" />,
                after: <StatusPill value={option} />,
              },
            ]}
            categories={companyApprovalReasons(option)}
            confirmLabel={copy.confirmLabel}
            onConfirm={(reason) => decide(option, reason)}
            returnFocus={() => (saved.current ? cell.current : null)}
          />
        );
      })}
    </div>
  );
}
