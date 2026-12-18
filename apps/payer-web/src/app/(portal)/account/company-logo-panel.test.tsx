import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import type { CompanyLogo } from "../../../lib/contracts";
import { createHookHarness, findByType, propsOf, textOf } from "../../../../test/hook-harness";

/**
 * #3116 — the company-logo panel when the upload or remove request gets NO answer (offline, a
 * dropped connection, a deploy mid-session): the Server Action's promise rejects. The panel says
 * so in its own notice, is no longer busy, and keeps the chosen file and the logo on show.
 * Rendered through the stateful hook harness so the click → answer → next frame can be followed.
 */

const h = createHookHarness();
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return {
    ...actual,
    useState: (initial: unknown) => h.useState(initial),
    useTransition: () => h.useTransition(),
    useRef: (initial: unknown) => ({ current: initial }),
  };
});

const actions = { uploadCompanyLogoAction: vi.fn(), removeCompanyLogoAction: vi.fn() };
vi.mock("./company-logo-actions", () => ({
  uploadCompanyLogoAction: (data: unknown) => actions.uploadCompanyLogoAction(data),
  removeCompanyLogoAction: () => actions.removeCompanyLogoAction(),
}));

const { CompanyLogoPanel, logoFileProblem } = await import("./company-logo-panel");
const { Button, InlineNotice } = await import("../../../components/ds");
const { NETWORK_ERROR_MESSAGE } = await import("../../../lib/api-error-messages");

const LOGO: CompanyLogo = {
  logo_url: "https://storage.example/logo.png?sig=1",
  expires_in: 600,
  content_type: "image/png",
  updated_at: "2026-12-01T00:00:00.000Z",
};
const FILE = new File(["png"], "logo.png", { type: "image/png" });

// CompanyLogoPanel's useState order: logo, preview, file, error, saved.
const SLOT = { logo: 0, preview: 1, file: 2, error: 3, saved: 4 } as const;

const render = () =>
  h.render(CompanyLogoPanel as (p: { initialLogo: CompanyLogo; name: string }) => ReactElement, {
    initialLogo: LOGO,
    name: "Acme",
  });
const button = (tree: ReactNode, text: string) =>
  findByType(tree, Button).find((b) => textOf(propsOf(b).children as ReactNode).includes(text));
const danger = (tree: ReactNode) =>
  findByType(tree, InlineNotice).find((n) => propsOf(n).tone === "danger");

beforeEach(() => {
  actions.uploadCompanyLogoAction.mockReset();
  actions.removeCompanyLogoAction.mockReset();
});

describe("CompanyLogoPanel - browser size check (Play launch P-37)", () => {
  it("refuses an image over 1 MB before upload and accepts one up to the cap", () => {
    expect(logoFileProblem({ size: 1024 * 1024 })).toBeNull();
    expect(logoFileProblem({ size: 1024 * 1024 + 1 })).toBe("Choose an image up to 1 MB.");
  });
});

describe("CompanyLogoPanel - a dropped connection (the action's promise rejects)", () => {
  it("upload: says it could not reach BadaBhai, is no longer busy, and keeps the chosen file", async () => {
    actions.uploadCompanyLogoAction.mockRejectedValue(new TypeError("Failed to fetch"));
    const seed: unknown[] = [];
    seed[SLOT.preview] = "blob:preview";
    seed[SLOT.file] = FILE;
    h.reset(seed);
    (propsOf(button(render(), "Replace logo")!).onClick as () => void)();
    // settle() would reject if the transition threw (the error boundary in the browser).
    await h.settle();

    const tree = render();
    expect(textOf(propsOf(danger(tree)!).children as ReactNode)).toBe(NETWORK_ERROR_MESSAGE);
    expect(h.state()[SLOT.file]).toBe(FILE);
    expect(h.state()[SLOT.preview]).toBe("blob:preview");
    expect(h.state()[SLOT.logo]).toBe(LOGO);
    expect(h.state()[SLOT.saved]).toBe(false);
    const upload = button(tree, "Replace logo")!;
    expect(propsOf(upload).disabled).toBe(false);
  });

  it("remove: says it could not reach BadaBhai and keeps the logo on show", async () => {
    actions.removeCompanyLogoAction.mockRejectedValue(new TypeError("Failed to fetch"));
    h.reset();
    (propsOf(button(render(), "Remove")!).onClick as () => void)();
    await h.settle();

    const tree = render();
    expect(textOf(propsOf(danger(tree)!).children as ReactNode)).toBe(NETWORK_ERROR_MESSAGE);
    expect(h.state()[SLOT.logo]).toBe(LOGO);
    expect(propsOf(button(tree, "Remove")!).disabled).toBe(false);
  });
});
