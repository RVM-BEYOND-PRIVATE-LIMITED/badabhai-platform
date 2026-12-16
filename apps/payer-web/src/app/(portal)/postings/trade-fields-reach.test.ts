import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { PostingTradeFormWire } from "../../../lib/contracts";
import { POSTINGS_UNREACHABLE_MESSAGE } from "../../../lib/postings-messages";

/**
 * #2635 / #2645 — THE LIVE "Reaches N workers" IS SCOPED AS PUBLISH WILL BE. A company form hands
 * the trade fields its job's role (`reachRoleKind`), and the reach-preview read carries it as
 * `role_kind`; an agency form hands none, and its read carries none (the API scopes only company
 * jobs by trade).
 *
 * Node env: hooks are injected — `useState` answers its initial value, `useRef` is a plain cell
 * and `useEffect` runs its effect at once — so calling the component fires the preview read the
 * real one fires after mount.
 */

/** Each useState's setter, in call order (preview, maxSkills, loading, error). */
const setters: Array<ReturnType<typeof vi.fn>> = [];
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return {
    ...actual,
    useState: (initial: unknown) => {
      const set = vi.fn();
      setters.push(set);
      return [initial, set];
    },
    useRef: (initial: unknown) => ({ current: initial }),
    useEffect: (effect: () => void) => effect(),
  };
});
const previewReachAction = vi.fn(async (_input: unknown) => ({ ok: false, error: "x" }));
vi.mock("./new/match-actions", () => ({
  previewReachAction: (input: unknown) => previewReachAction(input),
}));

const { TradePostingFields } = await import("./trade-fields");

const TRADE: PostingTradeFormWire = {
  role_kind: "cnc_turner",
  role_label: "CNC Turner",
  pack_id: "qp_cnc_turning",
  match_skill_id: "mskill_cnc_turner",
  ladder: [],
  questions: [],
};

function mount(reachRoleKind?: string) {
  TradePostingFields({
    trades: [TRADE],
    roleKind: "cnc_turner",
    value: { tradeLevel: "", answers: {} },
    onChange: () => undefined,
    onMatchSkillIdsChange: () => undefined,
    vocabulary: [],
    ...(reachRoleKind !== undefined ? { reachRoleKind } : {}),
  });
}

beforeEach(() => {
  previewReachAction.mockClear();
  setters.length = 0;
});

describe("TradePostingFields — the reach preview's role_kind", () => {
  it("a company form's trade rides the preview read", () => {
    mount("cnc_turner");
    expect(previewReachAction).toHaveBeenCalledWith({
      matchSkillIds: ["mskill_cnc_turner"],
      untickedRelatedIds: [],
      roleKind: "cnc_turner",
    });
  });

  it("an agency form passes none, and the read carries none", () => {
    mount();
    expect(previewReachAction).toHaveBeenCalledTimes(1);
    expect(previewReachAction.mock.calls[0]![0]).not.toHaveProperty("roleKind");
  });
});

describe("TradePostingFields — a dropped connection (the reach read's promise rejects)", () => {
  it("reads as a failed preview: the counter stops loading, says so, and keeps the last good count", async () => {
    previewReachAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const onPreviewChange = vi.fn();
    TradePostingFields({
      trades: [TRADE],
      roleKind: "cnc_turner",
      value: { tradeLevel: "", answers: {} },
      onChange: () => undefined,
      onMatchSkillIdsChange: () => undefined,
      onPreviewChange,
      vocabulary: [],
    });
    const [setPreview, , setLoading, setError] = setters;
    await vi.waitFor(() => expect(setLoading).toHaveBeenLastCalledWith(false));
    expect(setError).toHaveBeenLastCalledWith(POSTINGS_UNREACHABLE_MESSAGE);
    expect(setPreview).not.toHaveBeenCalled();
    expect(onPreviewChange).toHaveBeenLastCalledWith(null);
  });
});
