import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type * as ReactModule from "react";
import { createHookHarness, type HookHarness } from "../../../../../test/hook-harness";

/** #3274 — the "Publish now" button: its confirmation, the result, and a call with no answer. */
const h = vi.hoisted(() => ({
  harness: null as unknown,
  show: vi.fn(),
  refresh: vi.fn(),
  publish: vi.fn(),
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useState: (initial: unknown) => (h.harness as HookHarness).useState(initial),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("../../../../components/toast", () => ({ useToast: () => ({ show: h.show }) }));
vi.mock("./publish-staff-draft-actions", () => ({ publishStaffDraftAction: h.publish }));

const { PublishStaffDraft } = await import("./publish-staff-draft");
const { PUBLISH_UNANSWERED } = await import("./publish-staff-draft-copy");
const { ConfirmDialog } = await import("../../../../components/confirm-dialog");

type El = ReactElement<Record<string, unknown>>;
function find(node: ReactNode, match: (el: El) => boolean): El | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child as ReactNode, match);
      if (hit) return hit;
    }
    return undefined;
  }
  if (!isValidElement(node)) return undefined;
  const el = node as El;
  return match(el) ? el : find(el.props.children as ReactNode, match);
}
const text = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map((n) => text(n as ReactNode)).join("")
      : isValidElement(node)
        ? text((node as El).props.children as ReactNode)
        : "";

const onPublished = vi.fn();
const onMaybeLive = vi.fn();
/** On the job page the control has no `onPublished`; the create form passes one. */
let parent: (() => void) | undefined;
const render = () =>
  (h.harness as HookHarness).render(() =>
    PublishStaffDraft({ postingId: "p-1", orgLabel: "Acme Tools", onPublished: parent, onMaybeLive }),
  ) as ReactNode;
const dialog = () => find(render(), (el) => el.type === ConfirmDialog)!.props;
const confirm = () =>
  (dialog().onConfirm as (r: { category: string; text: string }) => Promise<{ ok: boolean }>)({
    category: "other",
    text: "The company asked us to.",
  });
const settle = (outcome: unknown) => (dialog().onSettled as (o: unknown) => void)(outcome);

beforeEach(() => {
  vi.clearAllMocks();
  h.harness = createHookHarness();
  parent = undefined;
});

describe("PublishStaffDraft", () => {
  it("asks first: nothing is sent until the dialog is confirmed", () => {
    expect(dialog().open).toBe(false);
    (find(render(), (el) => el.type === "button")!.props.onClick as () => void)();
    expect(dialog().open).toBe(true);
    expect(h.publish).not.toHaveBeenCalled();
  });

  it("says in plain words that it goes live in the company's name and the company is emailed", () => {
    const words = text(dialog().description as ReactNode);
    expect(words).toMatch(/goes live now in the company.s name \(Acme Tools\)/);
    expect(words).toContain("company gets an email");
    // The reason is asked for, like the other posting actions.
    expect(dialog().askReason).toBeUndefined();
  });

  it("sends the posting and the operator's reason", async () => {
    h.publish.mockResolvedValueOnce({ ok: true, changed: true, message: "Live." });
    await confirm();
    expect(h.publish).toHaveBeenCalledWith({
      postingId: "p-1",
      reasonCode: "other",
      reasonText: "The company asked us to.",
    });
  });

  it("turns a call that gets no answer into a message instead of crashing the page", async () => {
    h.publish.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(confirm()).resolves.toEqual({
      ok: false,
      error: PUBLISH_UNANSWERED,
      maybeLive: true,
    });
  });

  it("on the job page, success says so and reloads the job", () => {
    settle({ ok: true, changed: true, message: "The job is live." });
    expect(h.show).toHaveBeenCalledWith(expect.objectContaining({ message: "The job is live." }));
    expect(h.refresh).toHaveBeenCalledOnce();
  });

  it("with a parent that shows the result, tells it and does not re-read the page", () => {
    parent = onPublished;
    settle({ ok: true, changed: true, message: "The job is live." });
    expect(onPublished).toHaveBeenCalledOnce();
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it("on a refusal changes nothing: the dialog keeps the message and the reason", () => {
    parent = onPublished;
    settle({ ok: false, error: "no" });
    expect(h.show).not.toHaveBeenCalled();
    expect(onPublished).not.toHaveBeenCalled();
    expect(onMaybeLive).not.toHaveBeenCalled();
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it("tells its parent when a failed publish may have left the job live", () => {
    settle({ ok: false, error: "no clear answer", maybeLive: true });
    expect(onMaybeLive).toHaveBeenCalledOnce();
    expect(onPublished).not.toHaveBeenCalled();
  });
});
