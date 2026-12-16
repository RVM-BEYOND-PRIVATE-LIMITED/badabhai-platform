import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { createHookHarness, findByType, propsOf, textOf } from "../../../../../test/hook-harness";

/**
 * #2813 — cancelling a campus-drive request when the request gets NO answer (offline, a dropped
 * connection, a deploy mid-session): `cancelCampusDriveAction`'s promise rejects. The button says
 * it could not reach BadaBhai in its own notice and is no longer busy; nothing navigates. A repeat
 * cancel is a 200 server-side, so pressing it again is safe.
 */

const h = createHookHarness();
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return {
    ...actual,
    useState: (initial: unknown) => h.useState(initial),
    useTransition: () => h.useTransition(),
  };
});

const navigate = vi.fn();
vi.mock("../../../../components/portal-navigation", () => ({
  usePortalNavigation: () => ({ pending: false, navigate: (...a: unknown[]) => navigate(...a) }),
}));
const cancelCampusDriveAction = vi.fn();
vi.mock("../actions", () => ({
  cancelCampusDriveAction: (id: string) => cancelCampusDriveAction(id),
}));

const { CancelCampusDriveButton } = await import("./cancel-button");
const { Button, Dialog, InlineNotice } = await import("../../../../components/ds");
const { NETWORK_ERROR_MESSAGE } = await import("../../../../lib/api-error-messages");

const render = (): ReactNode =>
  h.render(CancelCampusDriveButton as (p: { id: string }) => ReactElement, { id: "drive-1" });

beforeEach(() => {
  h.reset([true]); // the confirm Dialog is open (useState order: asking, error)
  navigate.mockReset();
  cancelCampusDriveAction.mockReset();
});

describe("CancelCampusDriveButton — a dropped connection (the action's promise rejects)", () => {
  it("says it could not reach BadaBhai, is no longer busy, and goes nowhere", async () => {
    cancelCampusDriveAction.mockRejectedValue(new TypeError("Failed to fetch"));
    const footer = propsOf(findByType(render(), Dialog)[0]!).footer as ReactNode;
    const confirm = findByType(footer, Button).find(
      (b) => textOf(propsOf(b).children as ReactNode) === "Cancel request",
    )!;
    (propsOf(confirm).onClick as () => void)();
    // settle() would reject if the transition threw (the error boundary in the browser).
    await h.settle();

    const tree = render();
    const notice = findByType(tree, InlineNotice).find((n) => propsOf(n).tone === "danger");
    expect(textOf(propsOf(notice!).children as ReactNode)).toBe(NETWORK_ERROR_MESSAGE);
    expect(propsOf(findByType(tree, Dialog)[0]!).open).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    expect(cancelCampusDriveAction).toHaveBeenCalledWith("drive-1");
  });
});
