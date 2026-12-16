import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import {
  createHookHarness,
  findByType,
  propsOf,
  textOf,
} from "../../../../../../test/hook-harness";

/**
 * The online-interview block on an applicant card, when a request gets NO answer at all (a dropped
 * connection: the Server Action's promise rejects with "Failed to fetch"). Found by the UI revamp's
 * final check, which blocked every write: the load threw an uncaught error on every card, and a
 * failed schedule or cancel left its button busy for good.
 */
const h = createHookHarness();
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return {
    ...actual,
    useState: (initial: unknown) => h.useState(initial),
    useEffect: (effect: () => unknown, deps?: readonly unknown[]) => h.useEffect(effect, deps),
  };
});

const actions = { get: vi.fn(), schedule: vi.fn(), cancel: vi.fn() };
vi.mock("./online-interview-actions", () => ({
  getOnlineInterviewAction: (input: unknown) => actions.get(input),
  scheduleOnlineInterviewAction: (input: unknown) => actions.schedule(input),
  cancelOnlineInterviewAction: (input: unknown) => actions.cancel(input),
}));

const { OnlineInterview } = await import("./online-interview");
const { Button, Dialog, InlineNotice, Input } = await import("../../../../../components/ds");

const PROPS = {
  jobPostingId: "33333333-3333-4333-8333-333333333333",
  workerId: "55555555-5555-4555-8555-555555555555",
};
const RETRY = "Couldn't reach BadaBhai. Please retry.";
const dropped = () => new TypeError("Failed to fetch");
const flush = () => new Promise((r) => setTimeout(r, 0));
const draw = () => h.render(OnlineInterview, PROPS) as ReactNode;

function buttons(tree: ReactNode): ReactElement[] {
  // A dialog's footer is a prop, not a child: walk it too.
  const footers = findByType(tree, Dialog).map((d) => propsOf(d).footer as ReactNode);
  return [...findByType(tree, Button), ...footers.flatMap((f) => findByType(f, Button))];
}
function press(tree: ReactNode, label: string, nth = 0): void {
  const hit = buttons(tree).filter((b) => textOf(propsOf(b).children as ReactNode) === label)[nth];
  expect(hit, `a "${label}" button`).toBeDefined();
  (propsOf(hit!).onClick as () => void)();
}
const notices = (tree: ReactNode) =>
  findByType(tree, InlineNotice).map((n) => textOf(propsOf(n).children as ReactNode));

/** A time two days from now, as the IST `datetime-local` value the dialog takes. */
function inTwoDaysIst(): string {
  const ist = new Date(Date.now() + 2 * 86_400_000 + 5.5 * 3_600_000);
  return ist.toISOString().slice(0, 16);
}

beforeEach(() => {
  h.reset();
  vi.clearAllMocks();
});

describe("OnlineInterview — a request that gets no answer at all", () => {
  it("the load draws nothing, as for a card the feature does not apply to — no stuck line, no throw", async () => {
    actions.get.mockRejectedValue(dropped());
    expect(textOf(draw())).toContain("Checking online interview");
    await flush();
    expect(draw()).toBeNull();
  });

  it("scheduling keeps the dialog open with the chosen time, says to retry, and is not busy", async () => {
    actions.get.mockResolvedValue({ ok: true, interview: null });
    draw();
    await flush();
    press(draw(), "Schedule online interview");
    const when = inTwoDaysIst();
    (propsOf(findByType(draw(), Input)[0]!).onChange as (e: unknown) => void)({
      target: { value: when },
    });
    actions.schedule.mockRejectedValue(dropped());
    press(draw(), "Schedule");
    await flush();

    const tree = draw();
    expect(propsOf(findByType(tree, Dialog)[0]!).open).toBe(true);
    expect(propsOf(findByType(tree, Input)[0]!).value).toBe(when);
    expect(notices(tree)).toContain(RETRY);
    const schedule = buttons(tree).find(
      (b) => textOf(propsOf(b).children as ReactNode) === "Schedule",
    );
    expect(propsOf(schedule!).loading).toBe(false);
  });

  it("cancelling says to retry on the card, and the interview stays as it was", async () => {
    actions.get.mockResolvedValue({
      ok: true,
      interview: {
        status: "scheduled",
        interview_at: "2026-12-20T05:00:00.000Z",
        duration_minutes: 45,
        meeting_url: null,
        recording_status: "not_started",
      },
    });
    draw();
    await flush();
    press(draw(), "Cancel interview");
    actions.cancel.mockRejectedValue(dropped());
    press(draw(), "Cancel interview", 1); // the confirm dialog's own button
    await flush();

    const tree = draw();
    expect(notices(tree)).toContain(RETRY);
    expect(textOf(tree)).toContain("Online interview:");
    const reschedule = buttons(tree).find(
      (b) => textOf(propsOf(b).children as ReactNode) === "Reschedule",
    );
    expect(propsOf(reschedule!).disabled).toBe(false);
  });
});
