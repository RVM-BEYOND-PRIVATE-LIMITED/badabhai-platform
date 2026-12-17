import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type * as ReactModule from "react";
import { createHookHarness, type HookHarness } from "../../../../../test/hook-harness";

/** #3286 — a queue row driven through its dialogs: what is sent, and what the row does after. */
const h = vi.hoisted(() => ({
  harness: null as unknown,
  queue: null as unknown,
  update: vi.fn(),
  show: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useState: (initial: unknown) => (h.harness as HookHarness).useState(initial),
  useRef: (initial: unknown) => (h.harness as HookHarness).useState({ current: initial })[0],
  useMemo: (make: () => unknown) => make(),
  useCallback: (fn: unknown) => fn,
  useContext: () => h.queue,
  useTransition: () => [false, (fn: () => unknown) => void fn()],
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("../../../../components/toast", () => ({ useToast: () => ({ show: h.show }) }));
vi.mock("../actions", () => ({ updateCompanyAction: h.update }));

const { ApprovalQueueProvider, CompanyApprovalActions, RefreshQueue } = await import("./approval-queue");
const { ConfirmDialog } = await import("../../../../components/confirm-dialog");
const { StatusPill } = await import("../../../../components/status-pill");
const { COMPANY_APPROVAL_UNANSWERED } = await import("../../../../lib/company-approval");

type El = ReactElement<Record<string, unknown>>;
type Queue = { decided: Record<string, string>; record: (id: string, d: string) => void };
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
/** The row as it stands, over the provider's latest value. */
function render(): El {
  h.harness = provider;
  h.queue = (provider.render(() => ApprovalQueueProvider({ children: null })) as El).props.value;
  h.harness = row;
  return row.render(() => CompanyApprovalActions({ company: COMPANY, timelineHref: "/t" })) as El;
}
const buttons = () => all(render(), (el) => el.type === "button");
const dialogs = () => all(render(), (el) => el.type === ConfirmDialog);
const openDialog = () => dialogs().find((d) => d.props.open === true);
function choose(action: string) {
  const button = buttons().find((b) => text(b) === action)!;
  (button.props.onClick as () => void)();
  return openDialog()!;
}
const confirm = (dialog: El) =>
  (dialog.props.onConfirm as (r: typeof REASON) => Promise<{ ok: boolean; error?: string }>)(REASON);

beforeEach(() => {
  provider = createHookHarness();
  row = createHookHarness();
  h.update.mockResolvedValue({ ok: true, changed: true, message: "Company record saved." });
});
afterEach(() => {
  vi.clearAllMocks();
  h.update.mockReset();
});

describe("deciding", () => {
  it("a button only opens its dialog; nothing is sent until it is confirmed", () => {
    expect(openDialog()).toBeUndefined();
    const dialog = choose("Reject");
    expect(dialog.props.title).toBe("Reject Acme Fabrication?");
    expect(h.update).not.toHaveBeenCalled();
  });

  it.each([
    ["Approve", "verified"],
    ["Reject", "rejected"],
    ["Suspend", "suspended"],
  ])("%s stores verification_status = %s and nothing else, with the reason", async (action, status) => {
    await confirm(choose(action));
    expect(h.update.mock.calls).toEqual([
      [
        COMPANY.id,
        { verification_status: status },
        { reasonCode: "verification_review", reasonText: REASON.text },
      ],
    ]);
  });

  it("the row then says what was decided, offers no second decision, and the list is not re-read", async () => {
    await confirm(choose("Approve"));
    const pills = all(render(), (el) => el.type === StatusPill);
    expect(pills.map((p) => p.props.value)).toEqual(["verified"]);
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

describe("a decision that did not go through", () => {
  it("leaves the row undecided when the API refuses", async () => {
    h.update.mockResolvedValue({ ok: false, error: "Not allowed." });
    expect(await confirm(choose("Approve"))).toEqual({ ok: false, error: "Not allowed." });
    expect(buttons().map(text)).toEqual(["Approve", "Reject", "Suspend"]);
    expect(h.show).not.toHaveBeenCalled();
  });

  it("turns a lost answer into an error in the dialog, not a crashed page (#3241)", async () => {
    h.update.mockRejectedValue(new Error("Failed to fetch"));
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
});
