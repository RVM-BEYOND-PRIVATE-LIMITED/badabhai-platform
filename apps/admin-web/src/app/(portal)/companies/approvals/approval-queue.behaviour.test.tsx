import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type * as ReactModule from "react";
import { createHookHarness, type HookHarness } from "../../../../../test/hook-harness";

/** #3286 — a queue row driven through its dialogs: what is sent, and what the row does after. */
const h = vi.hoisted(() => ({
  harness: null as unknown,
  pending: false,
  queue: null as unknown,
  decide: vi.fn(),
  show: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useState: (initial: unknown) => (h.harness as HookHarness).useState(initial),
  useRef: (initial: unknown) => (h.harness as HookHarness).useState({ current: initial })[0],
  useContext: () => h.queue,
  useTransition: () => [h.pending, (fn: () => unknown) => void fn()],
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("../../../../components/toast", () => ({ useToast: () => ({ show: h.show }) }));
vi.mock("./actions", () => ({ decideCompanyApprovalAction: h.decide }));

const { ApprovalQueueProvider, CompanyApprovalActions, QueuePager, RefreshQueue } =
  await import("./approval-queue");
const { ConfirmDialog } = await import("../../../../components/confirm-dialog");
const { COMPANY_APPROVAL_UNANSWERED } = await import("../../../../lib/company-approval");

type El = ReactElement<Record<string, unknown>>;
type Queue = { record: (id: string, standing: string) => void };
function all(node: ReactNode, match: (el: El) => boolean, out: El[] = []): El[] {
  if (Array.isArray(node)) {
    for (const child of node) all(child as ReactNode, match, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  if (match(node as El)) out.push(node as El);
  return all((node as El).props.children as ReactNode, match, out);
}
const text = (node: ReactNode): string =>
  Array.isArray(node)
    ? node.map((n) => text(n as ReactNode)).join("")
    : isValidElement(node)
      ? text((node as El).props.children as ReactNode)
      : typeof node === "string" || typeof node === "number"
        ? String(node)
        : "";

const COMPANY = {
  id: "6155050c-c91b-4c6e-96a7-8da023f1d2d2",
  name: "Acme Fabrication",
  kind: "employer",
  status: "active",
} as const;
const REASON = { category: "verification_review", text: "The GST certificate matches the company." };

let provider: HookHarness;
let row: HookHarness;
let readId: string;
let reads = 0;
/** The row as it stands, over the provider's latest value. */
function render(): El {
  h.harness = provider;
  h.queue = (provider.render(() => ApprovalQueueProvider({ readId, children: null })) as El).props.value;
  h.harness = row;
  return row.render(() => CompanyApprovalActions({ company: COMPANY, timelineHref: "/t" })) as El;
}
const buttons = () => all(render(), (el) => el.type === "button");
const dialogs = () => all(render(), (el) => el.type === ConfirmDialog);
/** Where the row says the company stands, in place of its buttons. */
const standings = () =>
  all(render(), (el) => el.props.standing !== undefined).map((el) => el.props.standing);
const openDialog = () => dialogs().find((d) => d.props.open === true);
function choose(action: string) {
  const button = buttons().find((b) => text(b) === action)!;
  (button.props.onClick as () => void)();
  return openDialog()!;
}
const confirm = (dialog: El) =>
  (dialog.props.onConfirm as (r: typeof REASON) => Promise<{ ok: boolean; error?: string }>)(REASON);

/** The page drawn anew: every component's own state is gone, as after leaving it. */
function mount() {
  provider = createHookHarness();
  row = createHookHarness();
}
beforeEach(() => {
  mount();
  readId = `read-${reads++}`;
  h.decide.mockImplementation(async (_id: string, standing: string) => ({
    ok: true,
    changed: true,
    message: "Company record saved.",
    standing,
  }));
});
afterEach(() => {
  vi.clearAllMocks();
  h.decide.mockReset();
});

describe("deciding", () => {
  it("a button only opens its dialog; nothing is sent until it is confirmed", () => {
    expect(openDialog()).toBeUndefined();
    const dialog = choose("Reject");
    expect(dialog.props.title).toBe("Reject Acme Fabrication?");
    expect(h.decide).not.toHaveBeenCalled();
  });

  it.each([
    ["Approve", "verified"],
    ["Reject", "rejected"],
    ["Suspend", "suspended"],
  ])("%s asks for %s, with the reason", async (action, status) => {
    await confirm(choose(action));
    expect(h.decide.mock.calls).toEqual([
      [COMPANY.id, status, { reasonCode: "verification_review", reasonText: REASON.text }],
    ]);
  });

  it("the row then says what was decided, offers no second decision, and the list is not re-read", async () => {
    await confirm(choose("Approve"));
    expect(standings()).toEqual(["verified"]);
    expect(buttons()).toEqual([]);
    expect(h.refresh).not.toHaveBeenCalled();
    expect(h.show).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Acme Fabrication is approved.",
        action: { label: "View event timeline", href: "/t" },
      }),
    );
  });

  it("hands the focus to the row only once the buttons are gone", async () => {
    const dialog = choose("Approve");
    const cell = { focus: () => undefined };
    ((render().props as { ref: { current: unknown } }).ref).current = cell;
    const returnFocus = dialog.props.returnFocus as () => unknown;
    expect(returnFocus()).toBeNull();
    await confirm(dialog);
    expect(returnFocus()).toBe(cell);
  });
});

describe("what was decided belongs to the read it was decided on", () => {
  it("is still there after opening a company and coming Back, which redraws the same read", async () => {
    await confirm(choose("Approve"));
    mount();
    expect(standings()).toEqual(["verified"]);
    expect(buttons()).toEqual([]);
  });

  it("is gone after a refresh: a company that waits again can be decided again", async () => {
    await confirm(choose("Approve"));
    readId = `read-${reads++}`;
    expect(standings()).toEqual([]);
    expect(buttons()).toHaveLength(3);
  });
});

describe("a company that could not be decided", () => {
  it.each([
    ["unregistered", "has no company details yet, so nothing was saved"],
    ["rejected", "was already rejected, so nothing was saved"],
  ])("%s: the row says so and stops asking", async (standing, message) => {
    h.decide.mockResolvedValue({ ok: true, changed: false, message: "", standing });
    await confirm(choose("Approve"));
    expect(standings()).toEqual([standing]);
    expect(buttons()).toEqual([]);
    expect(h.show).toHaveBeenCalledWith(
      expect.objectContaining({ tone: "info", message: expect.stringContaining(message) }),
    );
  });
});

describe("a decision that did not go through", () => {
  it("leaves the row undecided when the API refuses", async () => {
    h.decide.mockResolvedValue({ ok: false, error: "Not allowed." });
    expect(await confirm(choose("Approve"))).toEqual({ ok: false, error: "Not allowed." });
    expect(buttons().map(text)).toEqual(["Approve", "Reject", "Suspend"]);
    expect(h.show).not.toHaveBeenCalled();
  });

  it("turns a lost answer into an error in the dialog, not a crashed page (#3241)", async () => {
    h.decide.mockRejectedValue(new Error("Failed to fetch"));
    expect(await confirm(choose("Approve"))).toEqual({
      ok: false,
      error: COMPANY_APPROVAL_UNANSWERED,
    });
    expect(buttons()).toHaveLength(3);
  });
});

describe("the refresh control", () => {
  const refresh = () => {
    h.harness = createHookHarness();
    return (h.harness as HookHarness).render(() => RefreshQueue()) as El;
  };

  it("counts the rows decided on this page, and loads the next ones when asked", () => {
    render();
    expect(text(refresh())).toBe("Refresh queue");
    (h.queue as Queue).record(COMPANY.id, "verified");
    render();
    expect(text(refresh())).toContain("1 decided on this page");
    (all(refresh(), (el) => el.type === "button")[0]!.props.onClick as () => void)();
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it("while it loads, ignores a second press but is never disabled, which would drop the focus", () => {
    render();
    h.pending = true;
    const button = all(refresh(), (el) => el.type === "button")[0]!;
    h.pending = false;
    expect(button.props["aria-disabled"]).toBe(true);
    expect(button.props.disabled).toBeUndefined();
    (button.props.onClick as () => void)();
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it("does not count a row that could not be decided: it is still in the queue", () => {
    render();
    (h.queue as Queue).record(COMPANY.id, "unregistered");
    render();
    expect(text(refresh())).toBe("Refresh queue");
  });
});

describe("the pager", () => {
  const pager = () => {
    render();
    return text(QueuePager({ children: "1 2 3" }));
  };

  it("gives way to a refresh once a row has left the queue, or page 2 would skip companies", () => {
    expect(pager()).toBe("1 2 3");
    (h.queue as Queue).record(COMPANY.id, "rejected");
    expect(pager()).toBe("Refresh the queue to load the next companies.");
  });

  it("stays while every row is still in the queue", () => {
    pager();
    (h.queue as Queue).record(COMPANY.id, "unregistered");
    expect(pager()).toBe("1 2 3");
  });
});
