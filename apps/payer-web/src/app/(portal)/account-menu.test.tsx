import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";

/**
 * ACCOUNT MENU (PROF-2) — the compact shell identity, rendered to an element tree in the
 * node env and walked. Asserts: the trigger carries the right accessible name +
 * `aria-haspopup="menu"` + `aria-expanded`/`aria-controls`; the OPEN panel renders the
 * payer's OWN org / email / role / status; and NO worker PII (name/phone) reaches the DOM.
 *
 * Env is node (no DOM). The component's open/closed state is injected via a mocked
 * `useState` so the panel can be exercised without a click. The other hooks are inert
 * stand-ins (`useEffect` records its effects, run by hand where a test needs one).
 */

let openState = false;
// The component calls useState exactly once (the `open` boolean). Seed it so the panel
// is rendered when we want to assert its contents. The other hooks are replaced with
// inert stand-ins so the component can be invoked as a plain function in the node env
// (real React hooks throw "Invalid hook call" outside a render).
// Its setter writes `openState`, so a handler that closes the menu is seen by the next render.
const useState = vi.fn(
  () =>
    [
      openState,
      (v: unknown) => {
        openState =
          typeof v === "function" ? (v as (o: boolean) => boolean)(openState) : Boolean(v);
      },
    ] as [unknown, (v: unknown) => void],
);
// `useTransition` returns [isPending, startTransition]; the stand-in runs the callback
// synchronously so the Sign-out onClick path can be exercised in the node env.
const startTransition = vi.fn((cb: () => void) => cb());
/** The sign-out transition's pending flag (the action, and the redirect it ends in, in flight). */
let signingOut = false;
/** Effects are RECORDED, never run by the mock — a test runs the one it is about by hand. */
type Effect = { run: () => void | (() => void); deps: readonly unknown[] | undefined };
let effects: Effect[] = [];
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return {
    ...actual,
    useState: () => useState(),
    useEffect: (run: Effect["run"], deps?: readonly unknown[]) => {
      effects.push({ run, deps });
    },
    useRef: () => ({ current: null }),
    useId: () => "test-id",
    useCallback: (fn: unknown) => fn,
    useTransition: () => [signingOut, startTransition] as [boolean, (cb: () => void) => void],
  };
});
// The server logout action — mocked so the menu's Sign-out click can be asserted without a
// real server round-trip (parity with how layout.test mocks ./logout-button).
const logoutAction = vi.fn();
vi.mock("./logout-action", () => ({ logoutAction: () => logoutAction() }));
// The portal's ToastProvider: a sign-out that got no answer is said through it.
const toastShow = vi.fn();
vi.mock("../../components/ds/toast-provider", () => ({
  useToast: () => ({ show: (t: unknown) => toastShow(t), dismiss: vi.fn() }),
}));
// The posting drafts' sign-out sweep (its storage rules are lib/posting-draft.test.ts's).
const clearAllPostingDrafts = vi.fn();
vi.mock("../../lib/posting-draft", () => ({
  clearAllPostingDrafts: () => clearAllPostingDrafts(),
}));
vi.mock("next/link", () => ({
  default: ({ children, ...rest }: { children: ReactNode; href: string }) => ({
    type: "a",
    props: { ...rest, children },
  }),
  // The Account item is a PortalLink, whose pending cue reads the link's status (idle here).
  useLinkStatus: () => ({ pending: false }),
}));

const { AccountMenu } = await import("./account-menu");
const { NETWORK_ERROR_MESSAGE } = await import("../../lib/api-error-messages");
const { NAV_PENDING_DELAY_MS, resetNavigationForTests, shownNavigation } = await import(
  "../../components/nav-pending-store"
);

interface Props {
  orgName?: string;
  email?: string | null;
  phoneLast4?: string | null;
  role?: "employer" | "agent";
  status?: "pending" | "active" | "suspended";
}

function render(over: Props = {}): ReactElement {
  return AccountMenu({
    orgName: over.orgName ?? "Acme",
    email: "email" in over ? over.email : "ops@acme.example",
    phoneLast4: "phoneLast4" in over ? (over.phoneLast4 ?? null) : null,
    role: over.role ?? "employer",
    status: over.status ?? "active",
  }) as ReactElement;
}

/**
 * Collect every element's props (flattened) + all visible text; `hosts` gets the props of the
 * native elements only (what reaches the DOM — a component's props are not a second element).
 */
function walk(
  node: ReactNode,
  props: Array<Record<string, unknown>>,
  parts: string[],
  hosts: Array<Record<string, unknown>> = [],
): void {
  if (node === null || node === undefined || typeof node === "boolean") return;
  if (typeof node === "string" || typeof node === "number") {
    parts.push(String(node));
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((c) => walk(c, props, parts, hosts));
    return;
  }
  const el = node as ReactElement<Record<string, unknown> & { children?: ReactNode }>;
  props.push(el.props as Record<string, unknown>);
  if (typeof el.type === "function") {
    walk((el.type as (p: unknown) => ReactNode)(el.props), props, parts, hosts);
    return;
  }
  if (typeof el.type === "string") hosts.push(el.props as Record<string, unknown>);
  if (el.props && "children" in el.props) {
    walk(el.props.children as ReactNode, props, parts, hosts);
  }
}

function collect(tree: ReactNode): {
  props: Array<Record<string, unknown>>;
  hosts: Array<Record<string, unknown>>;
  text: string;
} {
  const props: Array<Record<string, unknown>> = [];
  const hosts: Array<Record<string, unknown>> = [];
  const parts: string[] = [];
  walk(tree, props, parts, hosts);
  return { props, hosts, text: parts.join(" ") };
}

beforeEach(() => {
  openState = false;
  signingOut = false;
  effects = [];
  useState.mockClear();
  startTransition.mockClear();
  logoutAction.mockReset();
  toastShow.mockReset();
  clearAllPostingDrafts.mockClear();
  resetNavigationForTests();
});

describe("AccountMenu — collapsed trigger (a11y)", () => {
  it("renders the trigger with the accessible name + menu-button ARIA", () => {
    const { props } = collect(render());
    const trigger = props.find((p) => p["aria-haspopup"] === "menu");
    expect(trigger).toBeDefined();
    expect(trigger!["aria-label"]).toBe("Signed in as Acme, ops@acme.example");
    expect(trigger!["aria-expanded"]).toBe(false);
    expect(typeof trigger!["aria-controls"]).toBe("string");
  });

  it("the accessible name omits the email when none is set", () => {
    const { props } = collect(render({ email: undefined }));
    const trigger = props.find((p) => p["aria-haspopup"] === "menu");
    expect(trigger!["aria-label"]).toBe("Signed in as Acme");
  });

  it("a phone-only account (email: null) renders no email row and never prints 'null' (#2497/#2499)", () => {
    openState = true;
    const { props, text } = collect(render({ email: null }));
    const trigger = props.find((p) => p["aria-haspopup"] === "menu");
    expect(trigger!["aria-label"]).toBe("Signed in as Acme");
    expect(text).toContain("Acme");
    expect(text).not.toContain("null");
    expect(text).not.toContain("ops@acme.example");
  });

  it("collapsed (default), the panel is hidden — but stays mounted, so the Account link outlives the click that closes it", () => {
    // Its navigation's pending cue (components/portal-link.tsx) is the link's own state: an
    // unmounted link would take the shell's bar and "Opening Account…" line with it.
    const panels = collect(render()).hosts.filter((p) => p["role"] === "menu");
    expect(panels).toHaveLength(1);
    expect(panels[0]!["hidden"]).toBe(true);
    openState = true;
    expect(collect(render()).hosts.find((p) => p["role"] === "menu")!["hidden"]).toBe(false);
  });
});

describe("AccountMenu — choosing Account closes the menu, and the link stays mounted (review of #2125)", () => {
  it("the Account item's click hides the panel — the only close, since the link outlives it", () => {
    openState = true;
    const open = collect(render()).hosts;
    expect(open.find((p) => p["role"] === "menu")!["hidden"]).toBe(false);
    const account = open.find((p) => p["href"] === "/account" && p["role"] === "menuitem")!;
    (account["onClick"] as () => void)();
    expect(openState).toBe(false);
    const after = collect(render()).hosts;
    expect(after.find((p) => p["role"] === "menu")!["hidden"]).toBe(true);
    // Still in the tree: its navigation's pending cue (bar + status line) keeps running.
    expect(after.some((p) => p["href"] === "/account")).toBe(true);
  });
});

describe("AccountMenu — open panel shows the payer's OWN identity", () => {
  it("renders org name, email (mono), role + status, and the settings link", () => {
    openState = true;
    const { props, text } = collect(render({ role: "agent", status: "pending" }));

    // panel is present
    expect(props.some((p) => p["role"] === "menu")).toBe(true);
    // org + email visible; email in mono
    expect(text).toContain("Acme");
    expect(text).toContain("ops@acme.example");
    expect(
      props.some(
        (p) =>
          typeof p["className"] === "string" &&
          (p["className"] as string).split(/\s+/).includes("bb-mono"),
      ),
    ).toBe(true);
    // role + status labels
    expect(text).toContain("Agency");
    expect(text).toContain("Pending");
    // settings link
    const link = props.find((p) => p["href"] === "/account");
    expect(link).toBeDefined();
    expect(String(link!["role"])).toBe("menuitem");
  });

  it("names the settings page by its own H1 ('Account') and the company persona 'Company'", () => {
    openState = true;
    const { props, text } = collect(render({ role: "employer" }));
    const link = props.find((p) => p["href"] === "/account")!;
    const linkText: string[] = [];
    walk(link["children"] as ReactNode, [], linkText);
    expect(linkText.join(" ").trim()).toBe("Account");
    // "Company" is the persona the signup tab and the rail badge use — never "Employer".
    expect(text).toContain("Company");
    expect(text).not.toMatch(/\bEmployer\b/);
  });
});

describe("AccountMenu — Sign out menu item", () => {
  /** All menuitems in the open panel (the settings link + the Sign-out button), as rendered. */
  function menuitems(over: Props = {}) {
    openState = true;
    const { hosts } = collect(render(over));
    return hosts.filter((p) => p["role"] === "menuitem");
  }

  /** The Sign-out menuitem = the role="menuitem" that is NOT the /account Link. */
  function signOutItem(items: Array<Record<string, unknown>>) {
    return items.find((p) => p["href"] === undefined && typeof p["onClick"] === "function");
  }

  it("adds a SECOND menuitem labelled 'Sign out' below 'Account'", () => {
    const items = menuitems();
    // Two menuitems now: the settings Link (href=/account) then the Sign-out button.
    expect(items.length).toBe(2);
    const settingsIdx = items.findIndex((p) => p["href"] === "/account");
    const signOut = signOutItem(items);
    expect(settingsIdx).toBe(0);
    expect(signOut).toBeDefined();
    // It carries the danger accent class and an onClick handler.
    expect(String(signOut!["className"])).toContain("account-menu__link--danger");
  });

  it("renders the accessible 'Sign out' label text", () => {
    openState = true;
    const { text } = collect(render());
    expect(text).toContain("Sign out");
  });

  it("invokes logoutAction when the Sign-out menuitem is clicked", () => {
    const signOut = signOutItem(menuitems());
    (signOut!["onClick"] as () => void)();
    expect(startTransition).toHaveBeenCalledTimes(1);
    expect(logoutAction).toHaveBeenCalledTimes(1);
  });

  it("drops every posting draft on this device BEFORE the logout action (a shared browser)", () => {
    const signOut = signOutItem(menuitems());
    (signOut!["onClick"] as () => void)();
    expect(clearAllPostingDrafts).toHaveBeenCalledTimes(1);
    expect(clearAllPostingDrafts.mock.invocationCallOrder[0]!).toBeLessThan(
      logoutAction.mock.invocationCallOrder[0]!,
    );
  });

  it("a sign-out that gets no answer (offline / deploy mid-session) stays here and says so", async () => {
    logoutAction.mockRejectedValue(new TypeError("Failed to fetch"));
    (signOutItem(menuitems())!["onClick"] as () => void)();
    // The transition settles (the item is enabled again) instead of throwing to the error boundary.
    await expect(startTransition.mock.results[0]!.value).resolves.toBeUndefined();
    expect(toastShow).toHaveBeenCalledTimes(1);
    expect(toastShow).toHaveBeenCalledWith({
      tone: "danger",
      title: "Couldn’t sign out",
      message: NETWORK_ERROR_MESSAGE,
    });
  });

  it("the action's own redirect('/login') still goes through (never caught as a failure)", async () => {
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), {
      digest: "NEXT_REDIRECT;replace;/login;307;",
    });
    logoutAction.mockRejectedValue(redirect);
    (signOutItem(menuitems())!["onClick"] as () => void)();
    await expect(startTransition.mock.results[0]!.value).rejects.toBe(redirect);
    expect(toastShow).not.toHaveBeenCalled();
  });

  it("while signing out — the action ends in redirect('/login') — the shell says 'Opening Sign in…'", () => {
    // The menu closes as sign-out starts, so its own "Signing out…" is out of sight: the shell's
    // bar and status line carry it, from the action's transition, until /login has rendered.
    vi.useFakeTimers();
    try {
      signingOut = true;
      render();
      const cue = effects.find((e) => e.deps?.[1] === "Sign in");
      expect(cue?.deps).toEqual([true, "Sign in"]);
      const cleanup = cue!.run();
      vi.advanceTimersByTime(NAV_PENDING_DELAY_MS);
      expect(shownNavigation()).toBe("Sign in");
      (cleanup as () => void)(); // the redirect landed (or the menu unmounted)
      expect(shownNavigation()).toBeNull();

      // Idle: nothing is announced.
      signingOut = false;
      effects = [];
      render();
      expect(effects.find((e) => e.deps?.[1] === "Sign in")!.run()).toBeUndefined();
      vi.advanceTimersByTime(NAV_PENDING_DELAY_MS * 10);
      expect(shownNavigation()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("AccountMenu — no worker PII", () => {
  it("renders ONLY the payer's own data; no phone-like run, no worker identity", () => {
    openState = true;
    const { text } = collect(render({ phoneLast4: "1234" }));
    // phoneLast4 is NOT rendered in the compact menu, and nothing leaks a full phone
    expect(text).not.toMatch(/\b\d{10}\b/);
    expect(text).not.toMatch(/\+91/);
    expect(text).not.toContain("worker");
  });
});
