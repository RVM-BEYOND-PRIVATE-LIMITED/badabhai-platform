"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import { AdminActionResultBanner } from "../../../components/admin-action-result-banner";
import type { AdminActionOutcome } from "../../../lib/admin-action-result";
import {
  CREDIT_CALL_RESULT_LABELS,
  CREDIT_CALL_RESULTS,
  type CreditCallResult,
} from "../../../lib/numbers-vocabulary";
import { logCreditCallAction } from "./actions";

/**
 * "Log call" — a single trigger opening the five closed results in a compact menu.
 * Each result tap mints its own Idempotency-Key; a failed tap keeps it for a safe retry.
 */
export function LogCallButtons({ payerId }: { payerId: string }) {
  const router = useRouter();
  const menu = useRef<HTMLDetailsElement>(null);
  const [outcome, setOutcome] = useState<AdminActionOutcome | null>(null);
  const [keys, setKeys] = useState<Partial<Record<CreditCallResult, string>>>({});
  const [pending, startTransition] = useTransition();

  function log(result: CreditCallResult) {
    if (pending) return;
    const key = keys[result] ?? crypto.randomUUID();
    setKeys((current) => ({ ...current, [result]: key }));
    startTransition(async () => {
      const answer = await logCreditCallAction(payerId, result, key);
      setOutcome(answer);
      if (answer.ok) {
        setKeys((current) => {
          const next = { ...current };
          delete next[result];
          return next;
        });
        if (menu.current) menu.current.open = false;
        router.refresh();
      }
    });
  }

  return (
    <div className="call-menu-wrap">
      <details className="call-menu" ref={menu}>
        <summary className="btn btn--primary btn--sm">
          <Icon name={ACTION_ICON.call} />
          Log call
          <Icon name="caret-down" className="disclosure__caret" />
        </summary>
        <div className="call-menu__panel" role="group" aria-label="Call result">
          <p className="call-menu__hint">Records the result only — a closed code, never free text.</p>
          {CREDIT_CALL_RESULTS.map((result) => (
            <button
              key={result}
              className="btn btn--ghost btn--sm call-menu__option"
              type="button"
              disabled={pending}
              onClick={() => log(result)}
              aria-label={`Log call: ${CREDIT_CALL_RESULT_LABELS[result]}`}
            >
              {CREDIT_CALL_RESULT_LABELS[result]}
            </button>
          ))}
        </div>
      </details>
      {outcome ? <AdminActionResultBanner outcome={outcome} eventsLink={null} /> : null}
    </div>
  );
}
