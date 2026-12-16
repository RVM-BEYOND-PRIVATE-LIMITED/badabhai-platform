import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { NETWORK_ERROR_MESSAGE } from "../../../../lib/api-error-messages";

/**
 * AGENCY-BATCH-INVITE-PANEL tests — the FORM IS THE BOUNDARY.
 *
 * The batch mint is safe because its input is a CARDINALITY (a count + one shared non-PII
 * tag) and never a list of people. These tests pin that at the UI layer:
 *  - the count is validated INLINE to a whole number in [1,50]; 0 / 51 / 1.5 / text / blank
 *    never reach the Server Action;
 *  - a phone-like / email-like campaign tag is rejected INLINE (the tag is emitted into the
 *    event spine server-side, so a name/phone there is a §2 leak);
 *  - the panel has NO worker-identity field of any kind (no phone/name/email/CSV) — the only
 *    two fields are the count and the shared campaign tag;
 *  - the error region is `aria-live="polite"`.
 *
 * It also pins the four properties that make an ALREADY-MINTED batch survivable, because a
 * minted code is permanent, capped and has no readback endpoint — whatever this component
 * drops is gone for good:
 *  - a FAILED attempt never clears the links a SUCCESSFUL one put on screen;
 *  - invalid input is EXPLAINED (the submit is not silently disabled with no reason);
 *  - the live region announces the OUTCOME (the result list renders outside it, focus never
 *    moves, so an unannounced success is silence to a screen reader);
 *  - each link is a focusable anchor with the full url, and a failed clipboard write is said
 *    out loud and writes every link out untruncated.
 *
 * Env is node (no DOM); React state is injected via a mocked `useState` (source order:
 * count, countError, campaign, campaignError, invites, copied, error, copyError).
 * `useTransition` → [false, run-immediately].
 */

const createInviteBatchAction = vi.fn();
vi.mock("./batch-invite-actions", () => ({
  createInviteBatchAction: (i: unknown) => createInviteBatchAction(i),
}));

let stateQueue: unknown[] = [];
let stateCursor = 0;
/** Setters in source order, so a test can assert what the component did NOT touch. */
const setters: Array<ReturnType<typeof vi.fn>> = [];
const useState = vi.fn((initial: unknown) => {
  const i = stateCursor++;
  const seeded = i < stateQueue.length ? stateQueue[i] : initial;
  const set = vi.fn();
  setters.push(set);
  return [seeded, set] as [unknown, (v: unknown) => void];
});
const useTransition = vi.fn((): [boolean, (cb: () => void) => void] => [false, (cb) => cb()]);
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return {
    ...actual,
    useState: (initial: unknown) => useState(initial),
    useTransition: () => useTransition(),
  };
});

const { AgencyBatchInvitePanel, revealFragmentTarget } = await import("./batch-invite-panel");

interface Collected {
  forms: Array<{ onSubmit?: (e: { preventDefault: () => void }) => void }>;
  ariaLiveCount: number;
  /** Every element's props, so field labels/types can be inspected (DS fields are components). */
  props: Array<Record<string, unknown>>;
  types: string[];
  text: string[];
}

function walk(node: ReactNode, acc: Collected): void {
  if (node === null || node === undefined || typeof node === "boolean") return;
  if (typeof node === "string" || typeof node === "number") {
    acc.text.push(String(node));
    return;
  }
  if (Array.isArray(node)) {
    for (const c of node) walk(c, acc);
    return;
  }
  const el = node as ReactElement<Record<string, unknown> & { children?: ReactNode }>;
  if (typeof el.type === "string") acc.types.push(el.type);
  if (el.type === "form") {
    acc.forms.push({
      onSubmit: el.props.onSubmit as ((e: { preventDefault: () => void }) => void) | undefined,
    });
  }
  if (el.props) {
    acc.props.push(el.props);
    if (el.props["aria-live"] === "polite") acc.ariaLiveCount++;
    if ("children" in el.props) walk(el.props.children, acc);
  }
}

function collect(tree: ReactNode): Collected {
  const acc: Collected = { forms: [], ariaLiveCount: 0, props: [], types: [], text: [] };
  walk(tree, acc);
  return acc;
}

/** Depth-first search for the announced region, so its CONTENT can be asserted. */
function findLiveRegion(node: ReactNode): ReactElement | null {
  if (node === null || node === undefined || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const c of node) {
      const hit = findLiveRegion(c);
      if (hit) return hit;
    }
    return null;
  }
  const el = node as ReactElement<Record<string, unknown> & { children?: ReactNode }>;
  if (!el.props) return null;
  if (el.props["aria-live"] === "polite") return el;
  return "children" in el.props ? findLiveRegion(el.props.children) : null;
}

/** The text a screen reader would actually be handed, whitespace-normalised. */
function liveText(tree: ReactNode): string {
  const region = findLiveRegion(tree);
  expect(region).not.toBeNull();
  return collect(region).text.join(" ").replace(/\s+/g, " ").trim();
}

/** Render with the full state vector (source order) — for the states a submit cannot reach. */
function renderState(state: unknown[]) {
  stateQueue = state;
  stateCursor = 0;
  setters.length = 0;
  return AgencyBatchInvitePanel() as ReactElement;
}

function render(count: string, campaign = "") {
  // useState order: count, countError, campaign, campaignError, invites, copied, error, copyError.
  return renderState([count, null, campaign, null, null, false, null, null]);
}

/** A batch that is ALREADY MINTED: permanent, capped, and readable nowhere else. */
const MINTED = [
  { code: "aaaaaaaaaaaa", link: "/i/aaaaaaaaaaaa" },
  { code: "bbbbbbbbbbbb", link: "/i/bbbbbbbbbbbb" },
];

/** Flush the awaited Server Action inside the (immediately-run) transition callback. */
async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function submit(tree: ReactElement) {
  const { forms } = collect(tree);
  expect(forms[0]?.onSubmit).toBeDefined();
  forms[0]!.onSubmit!({ preventDefault: () => {} });
}

beforeEach(() => {
  createInviteBatchAction.mockReset().mockResolvedValue({
    ok: true,
    invites: [{ code: "abc123def456", link: "/i/abc123def456" }],
  });
  useState.mockClear();
  useTransition.mockClear();
});

describe("AgencyBatchInvitePanel — the count is validated inline before the action", () => {
  for (const bad of ["0", "51", "1.5", "abc", "", "  ", "-3", "1e3"]) {
    it(`rejects "${bad}" inline; the action is NEVER called`, () => {
      submit(render(bad));
      expect(createInviteBatchAction).not.toHaveBeenCalled();
    });
  }

  it("accepts a valid count and forwards it as a NUMBER", () => {
    submit(render("12"));
    expect(createInviteBatchAction).toHaveBeenCalledWith({ count: 12, campaign: undefined });
  });

  it("accepts the bounds 1 and 50", () => {
    submit(render("1"));
    expect(createInviteBatchAction).toHaveBeenLastCalledWith({ count: 1, campaign: undefined });
    submit(render("50"));
    expect(createInviteBatchAction).toHaveBeenLastCalledWith({ count: 50, campaign: undefined });
  });
});

describe("AgencyBatchInvitePanel — INLINE PII screen rejects a phone/email tag", () => {
  it("a phone-like campaign tag is rejected inline; the action is NEVER called", () => {
    submit(render("10", "call +91 98123 45678"));
    expect(createInviteBatchAction).not.toHaveBeenCalled();
  });

  it("an email-like campaign tag is rejected inline; the action is NEVER called", () => {
    submit(render("10", "ping ramesh@example.com"));
    expect(createInviteBatchAction).not.toHaveBeenCalled();
  });

  it("a clean (non-PII) tag proceeds as ONE batch-wide scalar", () => {
    submit(render("10", "pune-gate-2"));
    expect(createInviteBatchAction).toHaveBeenCalledWith({ count: 10, campaign: "pune-gate-2" });
  });
});

describe("AgencyBatchInvitePanel — no worker-identity input exists (not bulk upload)", () => {
  it("has exactly the allowed labelled fields — all batch-wide, none per worker", () => {
    const labels = collect(render("10"))
      .props.map((p) => p.label)
      .filter((l): l is string => typeof l === "string");
    // A CLOSED list. Every entry describes the BATCH or the JOB, never a recipient: how
    // many links, one grouping tag, the channel they travel on, and the role/city they
    // advertise. This assertion is the tripwire for a "worker name"/"phone" field being
    // added to a faceless surface — widening it is the moment that gets reviewed.
    expect(labels).toEqual([
      "How many links",
      "Campaign tag",
      "Link type",
      "Role slug",
      "City slug",
    ]);
  });

  it("has NO tel/email/file input and no per-invite list control", () => {
    const { props, types } = collect(render("10"));
    const inputTypes = props.map((p) => p.type).filter((t): t is string => typeof t === "string");
    for (const forbidden of ["tel", "email", "file"]) {
      expect(inputTypes).not.toContain(forbidden);
    }
    expect(types).not.toContain("textarea");
    // No field placeholder invites a name/phone/number list.
    const placeholders = props
      .map((p) => p.placeholder)
      .filter((p): p is string => typeof p === "string");
    for (const p of placeholders) {
      expect(p).not.toMatch(/phone|mobile|name|email|csv|number/i);
    }
  });
});

describe("AgencyBatchInvitePanel — A11Y-OF-FAILURE + honest results", () => {
  it("wraps the error in an aria-live='polite' region", () => {
    expect(collect(render("10")).ariaLiveCount).toBeGreaterThanOrEqual(1);
  });

  it("renders NO result list before a successful mint", () => {
    const { props } = collect(render("10"));
    expect(props.some((p) => p.className === "agency-batch__list")).toBe(false);
  });

  it("renders exactly the links that came back — the count asked for is never claimed", () => {
    // Seeded state: asked for 50, the backend returned 2 (a partial batch).
    stateQueue = [
      "50",
      null,
      "",
      null,
      [
        { code: "aaaaaaaaaaaa", link: "/i/aaaaaaaaaaaa" },
        { code: "bbbbbbbbbbbb", link: "/i/bbbbbbbbbbbb" },
      ],
      false,
      null,
    ];
    stateCursor = 0;
    const { props, text } = collect(AgencyBatchInvitePanel() as ReactElement);
    const items = props.filter((p) => p.className === "agency-batch__item");
    expect(items).toHaveLength(2);
    expect(text).toContain("aaaaaaaaaaaa");
    expect(text).toContain("bbbbbbbbbbbb");
    // The requested 50 is never presented as created — only the 2 that came back.
    expect(text.join(" ").replace(/\s+/g, " ")).toContain("2 links created");
  });
});

describe("AgencyBatchInvitePanel — a FAILED attempt never destroys an EARLIER batch", () => {
  it("leaves the already-minted links untouched when the next mint fails", async () => {
    // Mint 50, hit the hourly cap on the second attempt: those codes are already written and
    // already charged, and NO endpoint can read them back. Clearing them loses them for good.
    createInviteBatchAction.mockReset().mockResolvedValue({
      ok: false,
      error: "Could not create invite links right now. Please try again shortly.",
    });
    const tree = renderState(["10", null, "", null, MINTED, false, null, null]);
    submit(tree);
    await flush();
    // setters (source order): 4 = setInvites, 6 = setError.
    expect(setters[4]).not.toHaveBeenCalled();
    expect(setters[6]).toHaveBeenLastCalledWith(
      "Could not create invite links right now. Please try again shortly.",
    );
  });

  it("still renders the earlier links alongside the failure, and says they are unaffected", () => {
    const tree = renderState(["10", null, "", null, MINTED, false, "Could not create.", null]);
    const { props, text } = collect(tree);
    expect(props.filter((p) => p.className === "agency-batch__item")).toHaveLength(2);
    expect(text).toContain("aaaaaaaaaaaa");
    expect(liveText(tree)).toContain("still listed below");
  });
});

describe("AgencyBatchInvitePanel — invalid input is EXPLAINED, not silently blocked", () => {
  it("keeps the submit reachable so the reason is produced (a disabled button also kills Enter)", () => {
    const { props } = collect(render("0"));
    const submitBtn = props.find((p) => p.type === "submit");
    expect(submitBtn).toBeDefined();
    // Disabled-while-invalid meant handleCreate never ran, so countError was never set and the
    // message below the field was unreachable dead code.
    expect(submitBtn!.disabled).toBeFalsy();
  });

  it("announces the inline validation message instead of only greying the button out", () => {
    const tree = renderState([
      "0",
      "Choose between 1 and 50 links at a time.",
      "",
      null,
      null,
      false,
      null,
      null,
    ]);
    expect(liveText(tree)).toContain("Choose between 1 and 50 links at a time.");
  });
});

describe("AgencyBatchInvitePanel — the mint OUTCOME is announced, not just the failure", () => {
  it("announces the created count in the live region (the list renders outside it)", () => {
    // Success payload = 50 rows rendered outside the aria-live region with no focus move; if
    // it is not announced here, a screen-reader user hears nothing at all.
    expect(liveText(renderState(["10", null, "", null, MINTED, false, null, null]))).toContain(
      "2 links created",
    );
  });
});

describe("AgencyBatchInvitePanel — the links survive a dead clipboard", () => {
  it("renders every link as a focusable anchor carrying the FULL url", () => {
    const { types, props } = collect(
      renderState(["10", null, "", null, MINTED, false, null, null]),
    );
    expect(types).toContain("a"); // was a non-focusable <span>, unreachable by keyboard
    const hrefs = props.map((p) => p.href).filter((h): h is string => typeof h === "string");
    // No window and no NEXT_PUBLIC_SITE_URL in this env, so no origin can be established
    // and each row falls back to the raw mint link rather than rendering nothing.
    const inviteHrefs = hrefs.filter((h) => !h.startsWith("https://wa.me/"));
    expect(inviteHrefs).toEqual(["/i/aaaaaaaaaaaa", "/i/bbbbbbbbbbbb"]);
  });

  it("gives every row its own WhatsApp share carrying THAT row's link", () => {
    const { props } = collect(renderState(["10", null, "", null, MINTED, false, null, null]));
    const shares = props
      .map((p) => p.href)
      .filter((h): h is string => typeof h === "string" && h.startsWith("https://wa.me/"));
    // One per invite — a batch exists so each link can go to a DIFFERENT worker, so the
    // useful action is "send this one", not one message carrying every link.
    expect(shares).toHaveLength(MINTED.length);
    for (const [i, share] of shares.entries()) {
      const text = new URL(share).searchParams.get("text") ?? "";
      expect(text).toContain(MINTED[i]!.link);
    }
    // The contact-picker form: a number in the path would open a chat with THAT number
    // instead of letting the agent choose who to invite.
    for (const share of shares) expect(new URL(share).pathname).toBe("/");
  });

  it("every row's WhatsApp share opens safely in a new tab", () => {
    const { props } = collect(renderState(["10", null, "", null, MINTED, false, null, null]));
    const shareProps = props.filter(
      (p) => typeof p.href === "string" && p.href.startsWith("https://wa.me/"),
    );
    expect(shareProps).toHaveLength(MINTED.length);
    for (const p of shareProps) {
      expect(p.target).toBe("_blank");
      // Without this, wa.me receives a live `window.opener` handle to the portal tab.
      expect(String(p.rel)).toContain("noopener");
      expect(String(p.rel)).toContain("noreferrer");
      // 50 near-identical "WhatsApp" links need distinguishable accessible names.
      expect(String(p["aria-label"])).toMatch(/^Send invite \w+ on WhatsApp$/);
    }
  });

  it("SAYS so when the copy fails (node has no clipboard — the same as a non-secure context)", async () => {
    const { props } = collect(renderState(["10", null, "", null, MINTED, false, null, null]));
    const copyBtn = props.find(
      (p) => typeof p.onClick === "function" && p.children === "Copy all links",
    );
    expect(copyBtn).toBeDefined();
    await (copyBtn!.onClick as () => Promise<void>)();
    // setters (source order): 7 = setCopyError. Previously the catch block set nothing at all.
    expect(setters[7]).toHaveBeenLastCalledWith(expect.stringContaining("Could not copy"));
  });

  it("writes every link out in full once copying failed (nothing is only-truncated)", () => {
    const { props, text } = collect(
      renderState(["10", null, "", null, MINTED, false, null, "Could not copy the links."]),
    );
    // The single-mint fallback shape: `.agency-invite__dl dd` wraps instead of ellipsising.
    expect(props.some((p) => p.className === "agency-invite__dl")).toBe(true);
    expect(text.filter((t) => t === "/i/bbbbbbbbbbbb").length).toBeGreaterThanOrEqual(2);
  });
});

/* ── F19 (final sweep): batch links are the page's SECONDARY tool ── */

/** Every element of the tree in render order (DS fields are not expanded). */
function elementsOf(node: ReactNode, out: ReactElement<Record<string, unknown>>[] = []) {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const c of node) elementsOf(c, out);
    return out;
  }
  const el = node as ReactElement<Record<string, unknown> & { children?: ReactNode }>;
  out.push(el);
  if (el.props && "children" in el.props) elementsOf(el.props.children, out);
  return out;
}

describe("AgencyBatchInvitePanel — F19: a secondary disclosure on Referrals", () => {
  it("is a disclosure, CLOSED by default, whose summary is the panel's title", () => {
    const details = elementsOf(render("10")).find((e) => e.type === "details")!;
    expect(details).toBeDefined();
    expect(details.props.open).toBeFalsy();
    const summary = elementsOf(details).find((e) => e.type === "summary")!;
    expect(collect(summary).text.join(" ")).toContain("Create several invite links at once");
    // No heading INSIDE the summary (some screen readers drop a heading nested in its button
    // role) — the parked-modules pattern: the title is a styled span.
    expect(collect(summary).types.filter((t) => /^h[1-6]$/.test(t))).toEqual([]);
    // The form waits inside it.
    expect(elementsOf(details).some((e) => e.type === "form")).toBe(true);
  });

  it("'Create links' is a SECONDARY button — the page's one primary is 'Create invite link'", () => {
    const btn = collect(render("10")).props.find((p) => p.type === "submit")!;
    expect(btn.variant).toBe("secondary");
  });

  it("#batch-invites sits INSIDE the disclosure, so a link to it opens the panel (and clears the header)", () => {
    const details = elementsOf(render("10")).find((e) => e.type === "details")!;
    const target = elementsOf(details).find((e) => e.props.id === "batch-invites")!;
    expect(target).toBeDefined();
    expect(target).not.toBe(details);
    expect(String(target.props.className)).toMatch(/\banchor-target\b/);
  });
});

describe("revealFragmentTarget — a client-side link to #batch-invites opens the panel", () => {
  // A full page load reveals a closed <details> holding the fragment target natively; a Next
  // `Link` navigation does not (measured: the panel stayed closed). The ref opens it.
  function fake(hash: string, inside: boolean) {
    const target = { id: "batch-invites" };
    const details = { open: false, contains: (n: unknown) => inside && n === target };
    vi.stubGlobal("window", { location: { hash } });
    vi.stubGlobal("document", {
      getElementById: (id: string) => (id === "batch-invites" ? target : null),
    });
    return details;
  }
  // Every test stubs the globals; a failing assertion must not leak them into the next test.
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens when the fragment names an element inside it", () => {
    const d = fake("#batch-invites", true);
    revealFragmentTarget(d as unknown as HTMLDetailsElement);
    expect(d.open).toBe(true);
  });

  it("stays closed with no fragment, another fragment, or a target outside it", () => {
    const cases = [
      ["", true],
      ["#hiring-capacity", true],
      ["#batch-invites", false],
    ] as const;
    for (const [hash, inside] of cases) {
      const d = fake(hash, inside);
      revealFragmentTarget(d as unknown as HTMLDetailsElement);
      expect(d.open, `${hash} ${inside}`).toBe(false);
    }
  });

  it("review L1: a malformed fragment (`#%`, `#%E0%A4`) is ignored — it never throws", () => {
    // `decodeURIComponent("%")` throws URIError; thrown from a ref it took /agency/referrals into
    // the error boundary.
    for (const hash of ["#%", "#%E0%A4", "#batch-invites%"]) {
      const d = fake(hash, true);
      expect(() => revealFragmentTarget(d as unknown as HTMLDetailsElement), hash).not.toThrow();
      expect(d.open, hash).toBe(false);
    }
  });

  it("is the panel's details ref", () => {
    const details = elementsOf(render("10")).find((e) => e.type === "details")! as ReactElement<{ ref?: unknown }>;
    expect(details.props.ref ?? (details as unknown as { ref?: unknown }).ref).toBe(revealFragmentTarget);
  });
});

describe("AgencyBatchInvitePanel — a dropped connection (the action's promise rejects)", () => {
  it("says so inline, ends the transition (no spinner), and keeps the typed values and earlier links", async () => {
    createInviteBatchAction.mockReset().mockRejectedValue(new TypeError("Failed to fetch"));
    let transition: unknown;
    useTransition.mockImplementationOnce(() => [
      false,
      (cb) => {
        transition = cb();
      },
    ]);
    const tree = renderState(["10", null, "pune-gate-2", null, MINTED, false, null, null]);
    submit(tree);
    // The transition settles (so `pending` clears) instead of throwing to the error boundary.
    await expect(transition).resolves.toBeUndefined();
    // setters (source order): 0 = setCount, 2 = setCampaign, 4 = setInvites, 6 = setError.
    expect(setters[6]).toHaveBeenLastCalledWith(NETWORK_ERROR_MESSAGE);
    expect(setters[4]).not.toHaveBeenCalled();
    expect(setters[0]).not.toHaveBeenCalled();
    expect(setters[2]).not.toHaveBeenCalled();
  });
});
