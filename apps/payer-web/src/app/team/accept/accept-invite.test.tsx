import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { createHookHarness, findByType, propsOf, textOf } from "../../../../test/hook-harness";

/**
 * ADR-0027 — accepting a team invite when the request gets NO answer (offline, a dropped
 * connection, a deploy mid-session): `acceptInviteAction`'s promise rejects. The page says it
 * could not reach BadaBhai in its failure band and the button is usable again, instead of the
 * transition throwing to the error boundary. Rendered through the stateful hook harness.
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

const acceptInviteAction = vi.fn();
vi.mock("../../(portal)/team/actions", () => ({
  acceptInviteAction: (input: unknown) => acceptInviteAction(input),
}));

const { AcceptInvite } = await import("./accept-invite");
const { Button } = await import("../../../components/ds");
const { NETWORK_ERROR_MESSAGE } = await import("../../../lib/api-error-messages");

const render = (): ReactNode =>
  h.render(AcceptInvite as (p: { token: string }) => ReactElement, { token: "invite-token" });

beforeEach(() => {
  h.reset();
  acceptInviteAction.mockReset();
});

describe("AcceptInvite — a dropped connection (the action's promise rejects)", () => {
  it("shows the failure band with the network line and offers Accept again", async () => {
    acceptInviteAction.mockRejectedValue(new TypeError("Failed to fetch"));
    (propsOf(findByType(render(), Button)[0]!).onClick as () => void)();
    // settle() would reject if the transition threw (the error boundary in the browser).
    await h.settle();

    const tree = render();
    expect(textOf(tree)).toContain(NETWORK_ERROR_MESSAGE);
    expect(textOf(tree)).not.toContain("Invite accepted");
    const accept = findByType(tree, Button)[0]!;
    expect(textOf(propsOf(accept).children as ReactNode)).toBe("Accept invite");
    expect(acceptInviteAction).toHaveBeenCalledWith({ token: "invite-token" });
  });
});
