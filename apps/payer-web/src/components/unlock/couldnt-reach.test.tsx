import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { NETWORK_ERROR_MESSAGE } from "../../lib/api-error-messages";

/**
 * "Couldn't reach?" (#2750 item 7) when the connection drops: a Server Action's promise REJECTS
 * (`TypeError: Failed to fetch`) instead of answering `{ ok: false }`.
 *  - the background case read falls back as a refused read does: no case, the action stays;
 *  - the report frees its button and shows the reason — never "Reporting…" for good.
 * A rejection either path left unhandled fails this file (vitest reports unhandled rejections).
 *
 * Node env, no DOM: `useState` is injected by call order (reachCase, busy, error), `useEffect`
 * runs its effect at once, and the component function is called directly.
 */

const getReachCaseAction = vi.fn();
const reportCouldntReachAction = vi.fn();
vi.mock("./couldnt-reach-actions", () => ({
  getReachCaseAction: (id: unknown) => getReachCaseAction(id),
  reportCouldntReachAction: (id: unknown) => reportCouldntReachAction(id),
}));

let stateCursor = 0;
const setters: Array<ReturnType<typeof vi.fn>> = [];
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return {
    ...actual,
    useState: (initial: unknown) => {
      const i = stateCursor++;
      const set = vi.fn();
      setters[i] = set;
      return [initial, set];
    },
    useEffect: (effect: () => void) => effect(),
  };
});

const { CouldntReach } = await import("./couldnt-reach");

const NOW = Date.parse("2026-12-10T10:00:00.000Z");
const OPENED = "2026-12-08T10:00:00.000Z"; // inside the 7-day window

/** The native buttons the component draws. */
function buttons(node: ReactNode, out: Array<{ onClick: () => void; children: ReactNode }> = []) {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const c of node) buttons(c, out);
    return out;
  }
  const el = node as ReactElement<Record<string, unknown> & { children?: ReactNode }>;
  if (el.type === "button")
    out.push(el.props as unknown as { onClick: () => void; children: ReactNode });
  if (el.props && "children" in el.props) buttons(el.props.children, out);
  return out;
}

function render() {
  stateCursor = 0;
  setters.length = 0;
  return CouldntReach({ unlockId: "u1", openedAt: OPENED, now: NOW }) as ReactElement;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  getReachCaseAction.mockReset().mockResolvedValue({ ok: true, reachCase: null });
  reportCouldntReachAction.mockReset();
});

describe("CouldntReach — a dropped connection (the action's promise rejects)", () => {
  it("the case read falls back as a refused read: no case set, and the action is still offered", async () => {
    getReachCaseAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const tree = render();
    await flush();
    const [setReachCase, , setError] = setters;
    expect(setReachCase).not.toHaveBeenCalled();
    expect(setError).not.toHaveBeenCalled(); // a background read says nothing
    expect(buttons(tree).map((b) => b.children)).toEqual(["Couldn't reach?"]);
  });

  it("the report frees its button and shows the network line; no case is claimed", async () => {
    reportCouldntReachAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    getReachCaseAction.mockResolvedValueOnce({ ok: false, error: "x" }); // no case read either
    const tree = render();
    await flush();
    buttons(tree)[0]!.onClick();
    const [setReachCase, setBusy, setError] = setters;
    await vi.waitFor(() => expect(setBusy).toHaveBeenLastCalledWith(false));
    expect(setBusy).toHaveBeenCalledWith(true);
    expect(setError).toHaveBeenLastCalledWith(NETWORK_ERROR_MESSAGE);
    expect(setReachCase).not.toHaveBeenCalled();
  });
});
