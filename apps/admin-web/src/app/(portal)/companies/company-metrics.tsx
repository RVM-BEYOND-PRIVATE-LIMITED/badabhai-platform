"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { formatCount, formatDate, formatRupees, timestampTitle } from "../../../lib/format";

/**
 * Deferred, batched company row metrics (postings, credit balance, last payment).
 *
 * The Companies list renders its rows immediately; this provider fetches all visible rows'
 * metrics in ONE same-origin request after hydration, so the first paint no longer waits on two
 * admin API reads per row. A failed read renders an honest dash, never zeros.
 */

export interface CompanyMetricsRow {
  openPostings: number | null;
  totalPostings: number | null;
  balance: number | null;
  lastPaymentAt: string | null;
  lastPaymentInr: number | null;
  countsLoaded: boolean;
  paymentsLoaded: boolean;
}

type State =
  | { status: "loading"; metrics: Record<string, CompanyMetricsRow> }
  | { status: "ready"; metrics: Record<string, CompanyMetricsRow> }
  | { status: "error"; metrics: Record<string, CompanyMetricsRow> };

const CompanyMetricsContext = createContext<State>({ status: "loading", metrics: {} });

export function CompanyMetricsProvider({ ids, children }: { ids: string[]; children: ReactNode }) {
  const [state, setState] = useState<State>({ status: "loading", metrics: {} });
  const idsKey = ids.join(",");

  useEffect(() => {
    if (ids.length === 0) {
      setState({ status: "ready", metrics: {} });
      return;
    }
    const controller = new AbortController();
    fetch(`/companies/metrics?ids=${encodeURIComponent(idsKey)}`, {
      cache: "no-store",
      headers: { accept: "application/json" },
      signal: controller.signal,
    })
      .then(async (res) => {
        const payload = (await res.json()) as
          | { ok: true; metrics: Record<string, CompanyMetricsRow> }
          | { ok: false };
        if (!payload.ok) {
          setState({ status: "error", metrics: {} });
          return;
        }
        setState({ status: "ready", metrics: payload.metrics });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setState({ status: "error", metrics: {} });
      });
    return () => controller.abort();
    // `idsKey` captures the id list; a new page of rows re-runs the single read.
  }, [idsKey]);

  return <CompanyMetricsContext.Provider value={state}>{children}</CompanyMetricsContext.Provider>;
}

function dash(title: string) {
  return (
    <span className="table__meta" title={title}>
      —
    </span>
  );
}

export function CompanyMetricCell({
  id,
  field,
}: {
  id: string;
  field: "postings" | "balance" | "last-payment";
}) {
  const state = useContext(CompanyMetricsContext);
  const m = state.metrics[id];

  if (!m) {
    if (state.status === "error") return dash("The company metrics could not be loaded.");
    return (
      <span className="table__meta" aria-label="Loading company metric">
        …
      </span>
    );
  }

  if (field === "postings") {
    if (!m.countsLoaded) return dash("The postings count could not be loaded.");
    return (
      <span title={`${formatCount(m.openPostings ?? 0)} open of ${formatCount(m.totalPostings ?? 0)} in all`}>
        {`${formatCount(m.openPostings ?? 0)} / ${formatCount(m.totalPostings ?? 0)}`}
      </span>
    );
  }
  if (field === "balance") {
    if (m.balance === null) return dash("The balance could not be loaded.");
    return <>{formatCount(m.balance)}</>;
  }
  if (!m.paymentsLoaded) return dash("The payment timeline could not be loaded.");
  if (!m.lastPaymentAt) return <span className="table__meta">No payment yet</span>;
  return (
    <span title={timestampTitle(m.lastPaymentAt)}>
      {formatDate(m.lastPaymentAt)}
      {m.lastPaymentInr !== null ? ` · ${formatRupees(m.lastPaymentInr)}` : ""}
    </span>
  );
}
