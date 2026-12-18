"use client";

import {
  createContext,
  useContext,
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
  companyApprovalMessage,
  companyApprovalReasons,
  isCompanyApprovalDecision,
  type CompanyApprovalDecision,
  type CompanyApprovalStanding,
} from "../../../../lib/company-approval";
import type {
  CompanyKind,
  CompanyReasonCode,
  CompanyStatus,
} from "../../../../lib/company-vocabulary";
import { formatCount, shortId } from "../../../../lib/format";
import { decideCompanyApprovalAction } from "./actions";

/**
 * THE QUEUE DOES NOT RE-READ ITSELF AFTER A DECISION. Every read of the list spends one name of
 * the admin's hourly name budget per row, so a refresh per decision would turn the names into ids
 * after about a dozen, and the rows would move up under the pointer. A decided row stays where it
 * is and says where it stands; "Refresh queue" loads the next companies when the admin is ready.
 *
 * What was decided is kept per READ of the list (`readId`, made by the page for each render),
 * outside React: opening a company from the queue and coming Back redraws the same read from the
 * router's cache, and its decisions must still be on it. A refresh is a new read and starts clean.
 * Only this browser tab writes it; on the server it stays empty.
 */
type Standings = Readonly<Record<string, CompanyApprovalStanding>>;
const NONE: Standings = {};
const READS = new Map<string, Standings>();

interface Queue {
  standings: Standings;
  record: (companyId: string, standing: CompanyApprovalStanding) => void;
}
const QueueContext = createContext<Queue>({ standings: NONE, record: () => undefined });

export function ApprovalQueueProvider({
  readId,
  children,
}: {
  readId: string;
  children: ReactNode;
}) {
  const [, redraw] = useState(0);
  const record: Queue["record"] = (companyId, standing) => {
    READS.set(readId, { ...READS.get(readId), [companyId]: standing });
    redraw((n) => n + 1);
  };
  return (
    <QueueContext.Provider value={{ standings: READS.get(readId) ?? NONE, record }}>
      {children}
    </QueueContext.Provider>
  );
}

/** How many rows on screen have left the queue: an undecidable row is still in it. */
function useDecidedCount(): number {
  return Object.values(useContext(QueueContext).standings).filter(isCompanyApprovalDecision).length;
}

/** How many rows on screen are decided, and the one way to load the ones after them. */
export function RefreshQueue() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const count = useDecidedCount();
  return (
    <div className="state__actions">
      <span className="panel__sub" role="status">
        {count > 0 ? `${formatCount(count)} decided on this page` : ""}
      </span>
      <button
        type="button"
        className="btn btn--ghost btn--sm"
        // Not `disabled`: a browser drops the focus from a button that disables itself.
        aria-disabled={pending || undefined}
        onClick={() => {
          if (!pending) startTransition(() => router.refresh());
        }}
      >
        <Icon name={ACTION_ICON.retry} />
        <span>{pending ? "Refreshing…" : "Refresh queue"}</span>
      </button>
    </div>
  );
}

/**
 * The pager, until a row is decided. Pages are offsets into the companies that still wait, so after
 * N decisions "page 2" starts N companies too late and the longest-waiting ones would be skipped.
 */
export function QueuePager({ children }: { children: ReactNode }) {
  return useDecidedCount() > 0 ? (
    <p className="pager__range">Refresh the queue to load the next companies.</p>
  ) : (
    children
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
  const { standings, record } = useContext(QueueContext);
  const { show } = useToast();
  const [asking, setAsking] = useState<CompanyApprovalDecision | null>(null);
  const settled = useRef(false);
  const cell = useRef<HTMLDivElement>(null);
  const subject = company.name?.trim() || shortId(company.id);
  // The API refuses every edit of an archived company (409), so none is offered.
  const standing = standings[company.id] ?? (company.status === "archived" ? "archived" : null);

  async function decide(
    decision: CompanyApprovalDecision,
    reason: { category: string; text: string },
  ): Promise<AdminActionOutcome> {
    // A Server Action that never answers REJECTS, and an unhandled one replaces the page (#3241).
    const outcome = await decideCompanyApprovalAction(company.id, decision, {
      reasonCode: reason.category as CompanyReasonCode,
      reasonText: reason.text,
    }).catch(() => ({ ok: false as const, error: COMPANY_APPROVAL_UNANSWERED }));
    if (outcome.ok) {
      const message = companyApprovalMessage(subject, outcome.standing, outcome.changed);
      show(successToast({ ...outcome, message }, timelineLink(timelineHref)));
      settled.current = true;
      record(company.id, outcome.standing);
    }
    return outcome;
  }

  return (
    // It takes the focus back from the dialog once the buttons it opened from are gone.
    <div className="approval-actions" ref={cell} tabIndex={-1}>
      {standing ? (
        <Standing standing={standing} />
      ) : (
        COMPANY_APPROVAL_DECISIONS.map((option) => {
          const { action } = companyApprovalCopy(option, { ...company, subject });
          return (
            <button
              key={option}
              type="button"
              className={`btn btn--sm ${option === "verified" ? "btn--primary" : "btn--ghost"}`}
              aria-label={`${action} ${subject}`}
              onClick={() => {
                settled.current = false;
                setAsking(option);
              }}
            >
              {action}
            </button>
          );
        })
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
            returnFocus={() => (settled.current ? cell.current : null)}
          />
        );
      })}
    </div>
  );
}

function Standing({ standing }: { standing: CompanyApprovalStanding }) {
  if (isCompanyApprovalDecision(standing)) return <StatusPill value={standing} />;
  return (
    <span className="table__meta">
      {standing === "archived" ? "Restore it to decide" : "No company details yet"}
    </span>
  );
}
