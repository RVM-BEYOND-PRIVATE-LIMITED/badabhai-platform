import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import {
  createHookHarness,
  findByProp,
  findByType,
  propsOf,
  textOf,
} from "../../../../../test/hook-harness";

/**
 * #2813 — the campus-drive create form when the request gets NO answer (offline, a dropped
 * connection, a deploy mid-session): `createCampusDriveAction`'s promise rejects. The request may
 * or may not exist, so the form says it could not complete, is no longer busy, keeps everything
 * typed, and KEEPS its Idempotency-Key — sending again replays the same request. Rendered through
 * the stateful hook harness so submit → answer → next frame → retry can be followed.
 */

const h = createHookHarness();
let refs: { current: unknown }[] = [];
let refCursor = 0;
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return {
    ...actual,
    useState: (initial: unknown) => h.useState(initial),
    useTransition: () => h.useTransition(),
    useRef: (initial: unknown) => {
      const i = refCursor++;
      if (!(i in refs)) refs[i] = { current: initial };
      return refs[i];
    },
  };
});

const navigate = vi.fn();
vi.mock("../../../../components/portal-navigation", () => ({
  usePortalNavigation: () => ({ pending: false, navigate: (...a: unknown[]) => navigate(...a) }),
}));
const createCampusDriveAction = vi.fn();
vi.mock("../actions", () => ({
  createCampusDriveAction: (input: unknown) => createCampusDriveAction(input),
}));

const { CampusDriveForm } = await import("./campus-drive-form");
const { Button, InlineNotice } = await import("../../../../components/ds");
const { CAMPUS_DRIVE_FALLBACK } = await import("../../../../lib/campus-drive-messages");

// CampusDriveForm's useState order: jobPostingId, branchIds, preferredFrom, preferredTo, openings,
// rolesNote, contactName, contactPhone, error.
const TYPED = [
  "",
  [],
  "2027-01-10",
  "2027-01-20",
  "12",
  "Fitters and welders, 15,000 to 18,000",
  "Asha Rao",
  "+919876543210",
];

function render(): ReactNode {
  refCursor = 0;
  return h.render(
    CampusDriveForm as (p: {
      postings: [];
      branches: [];
      minDate: string;
      maxDate: string;
    }) => ReactElement,
    { postings: [], branches: [], minDate: "2026-12-16", maxDate: "2027-12-16" },
  );
}
const submit = (tree: ReactNode) =>
  (propsOf(tree as ReactElement).onSubmit as (e: { preventDefault: () => void }) => void)({
    preventDefault: () => {},
  });
const valueOf = (tree: ReactNode, id: string) => propsOf(findByProp(tree, "id", id)[0]!).value;

let keys: string[] = [];
beforeEach(() => {
  h.reset(TYPED);
  refs = [];
  refCursor = 0;
  keys = ["drive-key-1", "drive-key-2"];
  vi.stubGlobal("crypto", { randomUUID: () => keys.shift() ?? "drive-key-fallback" });
  navigate.mockReset();
  createCampusDriveAction.mockReset();
});

describe("CampusDriveForm — a dropped connection (the action's promise rejects)", () => {
  it("says it could not complete, keeps every typed value, and is ready to send again", async () => {
    createCampusDriveAction.mockRejectedValue(new TypeError("Failed to fetch"));
    submit(render());
    // settle() would reject if the transition threw (the error boundary in the browser).
    await h.settle();

    const tree = render();
    const notice = findByType(tree, InlineNotice).find((n) => propsOf(n).tone === "danger");
    expect(textOf(propsOf(notice!).children as ReactNode)).toContain(CAMPUS_DRIVE_FALLBACK);
    expect(valueOf(tree, "preferredFrom")).toBe("2027-01-10");
    expect(valueOf(tree, "openings")).toBe("12");
    expect(valueOf(tree, "rolesNote")).toBe("Fitters and welders, 15,000 to 18,000");
    expect(valueOf(tree, "contactName")).toBe("Asha Rao");
    expect(valueOf(tree, "contactPhone")).toBe("+919876543210");
    const send = findByType(tree, Button).find((b) => propsOf(b).type === "submit")!;
    expect(textOf(propsOf(send).children as ReactNode)).toBe("Send request");
    expect(navigate).not.toHaveBeenCalled();
  });

  it("sending again replays the SAME Idempotency-Key (the lost request may exist)", async () => {
    createCampusDriveAction
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({
        ok: true,
        request: { id: "drive-1" },
      });
    submit(render());
    await h.settle();
    submit(render());
    await h.settle();
    const sent = createCampusDriveAction.mock.calls.map(
      (c) => (c[0] as { idempotencyKey: string }).idempotencyKey,
    );
    expect(sent).toEqual(["drive-key-1", "drive-key-1"]);
    expect(navigate).toHaveBeenCalledWith("/campus-drives/drive-1", expect.anything());
  });
});
