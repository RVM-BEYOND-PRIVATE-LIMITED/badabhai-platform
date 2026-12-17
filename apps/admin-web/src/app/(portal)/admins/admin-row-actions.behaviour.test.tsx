import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type * as ReactModule from "react";
import { createHookHarness, type HookHarness } from "../../../../test/hook-harness";

/**
 * #3282 — the row hands "Erase details" the right admin, and shows what came of it. The name in
 * the confirmation is the safeguard against erasing the wrong person for good.
 */
const h = vi.hoisted(() => ({ harness: null as unknown, refresh: vi.fn() }));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useState: (initial: unknown) => (h.harness as HookHarness).useState(initial),
  useId: () => "row",
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("./actions", () => ({}));

const { AdminRowActions } = await import("./admin-row-actions");
const { EraseAdminDetails } = await import("./erase-admin-details");
const { AdminActionResultBanner } = await import(
  "../../../components/admin-action-result-banner"
);

type El = ReactElement<Record<string, unknown>>;
function find(node: ReactNode, type: unknown): El | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child as ReactNode, type);
      if (hit) return hit;
    }
    return undefined;
  }
  if (!isValidElement(node)) return undefined;
  const el = node as El;
  return el.type === type ? el : find(el.props.children as ReactNode, type);
}

const ADMIN = {
  id: "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  role: "ops_admin",
  status: "active",
  is_self: false,
  name: "Asha Verma",
} as const;
const render = () =>
  (h.harness as HookHarness).render(() =>
    AdminRowActions({ admin: ADMIN, mayReadEvents: false }),
  ) as ReactNode;

beforeEach(() => {
  h.refresh.mockClear();
  h.harness = createHookHarness();
});

describe("Erase details on a row", () => {
  it("is about this row's admin, by name and id", () => {
    expect(find(render(), EraseAdminDetails)!.props).toMatchObject({
      adminId: ADMIN.id,
      name: "Asha Verma",
    });
  });

  it("shows the result and reloads the directory once it is done", () => {
    const outcome = { ok: true, changed: true, message: "Details erased." };
    (find(render(), EraseAdminDetails)!.props.onErased as (o: unknown) => void)(outcome);
    expect(h.refresh).toHaveBeenCalledOnce();
    expect(find(render(), AdminActionResultBanner)!.props.outcome).toEqual(outcome);
  });

  it("reloads the directory after a failure, without a result", () => {
    (find(render(), EraseAdminDetails)!.props.onStale as () => void)();
    expect(h.refresh).toHaveBeenCalledOnce();
    expect(find(render(), AdminActionResultBanner)).toBeUndefined();
  });
});
