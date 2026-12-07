"use client";

import { SubmitPendingCue, usePendingPush } from "../../../../components/nav-pending";
import { useUrlState } from "../../../../components/use-url-state";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import {
  OUTBOUND_SIGNAL_FAILURES,
  OUTBOUND_SIGNAL_KINDS,
  outboundSignalFailureLabel,
  outboundSignalKindLabel,
} from "../../../../lib/outbound-signals-view";

/**
 * The failed-signals filters (#3155): Dead / Retrying, kind, failure code and one worker id.
 *
 * Every value travels RAW. The API's query is `.strict()`, so a hand-edited value earns an honest
 * 400 the page renders as a refusal; dropping it here would show the whole list under a URL that
 * claims a filter. The page cursor is not carried — page three's cursor applied to a different
 * query is an arbitrary slice that looks like data.
 */
export function FailedSignalsFilterBar({
  state,
  kind,
  failure,
  workerId,
}: {
  state: string;
  kind: string;
  failure: string;
  workerId: string;
}) {
  const [pending, push] = usePendingPush();
  const [values, setValues] = useUrlState({ state, kind, failure, workerId });

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const q = new URLSearchParams();
    // `dead` is the list's default, so a clean URL omits it.
    if (values.state.trim() && values.state.trim() !== "dead") q.set("state", values.state.trim());
    for (const key of ["kind", "failure"] as const) {
      const value = values[key].trim();
      if (value) q.set(key, value);
    }
    const worker = values.workerId.trim();
    if (worker) q.set("worker_id", worker);
    const query = q.toString();
    push(query ? `/operations/failed-signals?${query}` : "/operations/failed-signals");
  }

  return (
    <form className="filters" onSubmit={submit} role="search">
      <label className="field">
        <span className="field__label">State</span>
        <select
          className="field__input"
          value={values.state}
          onChange={(e) => setValues((v) => ({ ...v, state: e.target.value }))}
        >
          <option value="dead">Dead (given up)</option>
          <option value="retrying">Retrying</option>
        </select>
      </label>

      <label className="field">
        <span className="field__label">Kind</span>
        <select
          className="field__input"
          value={values.kind}
          onChange={(e) => setValues((v) => ({ ...v, kind: e.target.value }))}
        >
          <option value="">Any</option>
          {OUTBOUND_SIGNAL_KINDS.map((k) => (
            <option key={k} value={k}>
              {outboundSignalKindLabel(k)}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span className="field__label">Last failure</span>
        <select
          className="field__input"
          value={values.failure}
          onChange={(e) => setValues((v) => ({ ...v, failure: e.target.value }))}
        >
          <option value="">Any</option>
          {OUTBOUND_SIGNAL_FAILURES.map((f) => (
            <option key={f} value={f}>
              {outboundSignalFailureLabel(f)}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span className="field__label">Worker id</span>
        <input
          className="field__input mono"
          value={values.workerId}
          onChange={(e) => setValues((v) => ({ ...v, workerId: e.target.value }))}
          placeholder="e.g. 0b7c5d2e-1f3a-4c8e-9d61-2a4f6b8c0e13"
          spellCheck={false}
          autoComplete="off"
        />
      </label>

      <div className="filters__actions">
        <button className="btn btn--primary" type="submit">
          <Icon name={ACTION_ICON.filter} />
          Apply
          <SubmitPendingCue pending={pending} message="Applying the filters…" />
        </button>
      </div>
    </form>
  );
}
