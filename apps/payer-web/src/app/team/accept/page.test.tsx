import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type { PayerSession } from "../../../lib/auth/types";

/**
 * #3178 — the team-invite landing lives OUTSIDE the `(portal)` group, so an invitee reaches the
 * accept button whatever compulsory step their own account still has (company onboarding,
 * password). Signed out it explains how to join the EXISTING team and links to sign-in with a way
 * back here; it never redirects anywhere by itself.
 *
 * Env is node: the async Server Component is awaited to an element tree and walked without
 * expanding child components; the client children are stubbed (their own behaviour is the
 * moved, unchanged accept affordance).
 */

const MEMBER: PayerSession = {
  payerId: "22222222-2222-4222-8222-222222222222",
  displayLabel: "New recruiter",
  role: "employer",
  status: "active",
  email: "new.recruiter@example.test",
  phoneLast4: null,
  // A fresh invitee: no company of their own and no password yet. Neither holds them here.
  registrationComplete: false,
  hasPassword: false,
};

const currentSession = vi.fn<() => Promise<PayerSession | null>>();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});

vi.mock("../../../lib/auth", () => ({
  payerAuth: () => ({ currentSession: () => currentSession() }),
  requirePayer: () => {
    throw new Error("the landing must not require a session");
  },
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));
vi.mock("./accept-invite", () => ({
  AcceptInvite: function AcceptInvite() {
    return null;
  },
  MissingInviteCode: function MissingInviteCode() {
    return null;
  },
}));
vi.mock("../../set-password/set-password-signout", () => ({
  SetPasswordSignOut: function SetPasswordSignOut() {
    return null;
  },
}));

const page = await import("./page");
const { AcceptInvite, MissingInviteCode } = await import("./accept-invite");
const { SetPasswordSignOut } = await import("../../set-password/set-password-signout");
const { PortalLink } = await import("../../../components/portal-link");
const { ACCEPT_INVITE_COPY } = await import("./messages");

const TOKEN = "0f6c2d1e-aaaa-4bbb-8ccc-1234567890ab9a8b7c6d-eeee-4fff-8000-abcdefabcdef";
const render = async (token?: string) =>
  (await page.default({
    searchParams: Promise.resolve(token === undefined ? {} : { token }),
  })) as ReactElement;

/** Every element (depth-first, props.children only) matching `pred`. */
function find(node: ReactNode, pred: (el: ReactElement) => boolean, acc: ReactElement[] = []) {
  if (node === null || node === undefined || typeof node !== "object") return acc;
  if (Array.isArray(node)) {
    for (const c of node) find(c, pred, acc);
    return acc;
  }
  const el = node as ReactElement<{ children?: ReactNode }>;
  if (pred(el)) acc.push(el);
  if (el.props && "children" in el.props) find(el.props.children, pred, acc);
  return acc;
}
const ofType = (tree: ReactNode, type: unknown) => find(tree, (el) => el.type === type);
const byClass = (tree: ReactNode, cls: string) =>
  find(tree, (el) => {
    const cn = (el.props as { className?: unknown } | undefined)?.className;
    return typeof cn === "string" && cn.split(/\s+/).includes(cls);
  });
function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  const el = node as ReactElement<{ children?: ReactNode }>;
  return el.props && "children" in el.props ? textOf(el.props.children) : "";
}
const props = (el: ReactElement) => el.props as Record<string, unknown>;

beforeEach(() => {
  currentSession.mockReset().mockResolvedValue(null);
  redirect.mockClear();
});

describe("/team/accept — outside the portal (#3178)", () => {
  it("stays force-dynamic and keeps its namespacing wrapper (the W3-B rules)", async () => {
    expect(page.dynamic).toBe("force-dynamic");
    const tree = await render(TOKEN);
    expect(byClass(tree, "team-accept-page")).toHaveLength(1);
    expect(byClass(tree, "login-wrap")).toHaveLength(1);
  });

  it("SIGNED OUT: explains how to join the existing team and links to sign-in with a way back", async () => {
    const tree = await render(TOKEN);
    expect(redirect).not.toHaveBeenCalled();
    expect(ofType(tree, AcceptInvite)).toHaveLength(0);
    const links = ofType(tree, PortalLink);
    expect(links).toHaveLength(1);
    const href = String(props(links[0]!).href);
    expect(href.startsWith("/login?next=")).toBe(true);
    const next = decodeURIComponent(href.slice("/login?next=".length));
    expect(next).toBe(`/team/accept?token=${encodeURIComponent(TOKEN)}`);
    expect(props(links[0]!).pendingLabel).toBeTruthy();
    const text = textOf(tree);
    for (const step of ACCEPT_INVITE_COPY.signedOut.steps) expect(text).toContain(step);
  });

  it("SIGNED IN with unfinished own steps: the accept button shows — no onboarding detour", async () => {
    currentSession.mockResolvedValue(MEMBER);
    const tree = await render(TOKEN);
    expect(redirect).not.toHaveBeenCalled();
    const accept = ofType(tree, AcceptInvite);
    expect(accept).toHaveLength(1);
    expect(props(accept[0]!).token).toBe(TOKEN);
    // A way to switch account, and no sign-in link (they are signed in).
    expect(ofType(tree, SetPasswordSignOut)).toHaveLength(1);
    expect(ofType(tree, PortalLink)).toHaveLength(0);
  });

  it("SIGNED IN: shows the viewer's OWN email, with the 'invited email only' hint", async () => {
    currentSession.mockResolvedValue(MEMBER);
    const text = textOf(await render(TOKEN));
    expect(text).toContain(MEMBER.email!);
    expect(text).toContain(ACCEPT_INVITE_COPY.signedIn.hint);
    currentSession.mockResolvedValue({ ...MEMBER, email: null });
    expect(textOf(await render(TOKEN))).not.toContain(ACCEPT_INVITE_COPY.signedIn.as);
  });

  it("a link with no code shows the missing-code state, signed in or out", async () => {
    for (const s of [null, MEMBER]) {
      currentSession.mockResolvedValue(s);
      for (const t of [undefined, "", "   "]) {
        const tree = await render(t);
        expect(ofType(tree, MissingInviteCode)).toHaveLength(1);
        expect(ofType(tree, AcceptInvite)).toHaveLength(0);
        expect(ofType(tree, PortalLink)).toHaveLength(0);
      }
    }
  });

  it("the code is never rendered as text", async () => {
    expect(textOf(await render(TOKEN))).not.toContain(TOKEN);
    currentSession.mockResolvedValue(MEMBER);
    expect(textOf(await render(TOKEN))).not.toContain(TOKEN);
  });

  it("the copy names no organisation, no address and no account state (no enumeration)", () => {
    const all = JSON.stringify(ACCEPT_INVITE_COPY);
    expect(all).not.toContain("@");
    expect(all).not.toMatch(/already (have|has) an account|no account (found|exists)/i);
    // The invitee joins the existing company: the copy never asks them to register their own.
    expect(all).not.toMatch(/register your (own )?company/i);
  });
});
