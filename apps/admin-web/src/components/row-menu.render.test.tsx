import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * THE ROW MENU: one ⋯ button in a list row that opens the row's actions. On the Companies list the
 * actions were drawn in place, stacked, which made every row 89px tall and cut the company name to
 * four letters.
 *
 * A disclosure, like the avatar menu: the button says whether it is open and which panel it
 * controls; the panel stays mounted and is `hidden` while closed. The node env cannot click, so
 * `useState` is a recorder here: a test chooses the open state, and reads what the handlers set.
 */
const state = vi.hoisted(() => ({
  open: false,
  setOpen: vi.fn(),
  effects: [] as Array<() => void | (() => void)>,
  /** Every ref the menu takes: the root, whose `contains` says what is inside, and the panel. */
  ref: { current: null as unknown },
  trigger: {
    focus: (() => {}) as () => void,
    getBoundingClientRect: (() => ({ top: 100, left: 900 })) as () => { top: number; left: number },
  },
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof ReactModule>();
  return {
    ...actual,
    // `open` starts false; the portal host starts null and stays null in node.
    useState: (initial: unknown) =>
      initial === false ? [state.open, state.setOpen] : [null, vi.fn()],
    useId: () => ":r0:",
    useRef: () => state.ref,
    useEffect: (run: () => void | (() => void)) => {
      state.effects.push(run);
    },
    useLayoutEffect: (run: () => void | (() => void)) => {
      state.effects.push(run);
    },
  };
});

const { RowMenu } = await import("./row-menu");

const ACTIONS = (
  <div className="row-actions">
    <button type="button">Archive</button>
  </div>
);
const render = () =>
  renderToStaticMarkup(<RowMenu label="Actions for Acme Fabrication">{ACTIONS}</RowMenu>);
const trigger = (out: string) =>
  /<button[^>]*class="iconbtn iconbtn--sm"[^>]*>/.exec(out)?.[0] ?? "";
const panel = (out: string) => out.slice(out.indexOf('<div class="row-menu__panel"'));

beforeEach(() => {
  state.open = false;
  state.setOpen.mockReset();
  state.effects = [];
  state.ref.current = null;
});

describe("the button", () => {
  it("is a disclosure named for its row, with the ⋯ glyph", () => {
    const tag = trigger(render());
    expect(tag).toContain('type="button"');
    expect(tag).toContain('aria-expanded="false"');
    expect(tag).toContain('aria-controls=":r0:-row-menu"');
    expect(tag).toContain('aria-label="Actions for Acme Fabrication"');
    expect(tag).not.toContain("aria-haspopup");
    expect(render()).toContain("ph-dots-three-vertical");
  });

  it("controls the panel it names, and says when it is open", () => {
    expect(render()).toContain('id=":r0:-row-menu"');
    state.open = true;
    expect(trigger(render())).toContain('aria-expanded="true"');
  });
});

describe("the panel", () => {
  it("holds the row's own actions, and stays mounted while closed — hidden", () => {
    const closed = panel(render());
    expect(closed).toMatch(/^<div class="row-menu__panel" id=":r0:-row-menu" hidden="">/);
    expect(closed).toContain(
      '<div class="row-actions"><button type="button">Archive</button></div>',
    );
    state.open = true;
    expect(panel(render())).not.toMatch(/^<div[^>]* hidden/);
  });
});

/**
 * Closing is heard on the DOCUMENT while the menu is open, so `document` is a recorder of the
 * listeners the open menu's effect adds. The one ref stand-in is both the root and the panel.
 */
describe("closing", () => {
  const INSIDE = { node: "an action inside the panel" };
  const OUTSIDE = { node: "the page", parentElement: { closest: () => null } };
  const IN_DIALOG = {
    node: "a dialog an action opened",
    closest: (s: string) => (s === ".overlay" ? {} : null),
  };

  function listen({ dialogOpen = false } = {}) {
    const added = new Map<string, (e: unknown) => void>();
    const removed: string[] = [];
    vi.stubGlobal("document", {
      addEventListener: (type: string, fn: (e: unknown) => void) => added.set(type, fn),
      removeEventListener: (type: string) => removed.push(type),
      querySelector: (s: string) => (s === ".overlay" && dialogOpen ? {} : null),
    });
    state.open = true;
    state.effects = [];
    RowMenu({ label: "Actions for Acme Fabrication", children: ACTIONS });
    // The host effect, the placing effect, then the listening one.
    const stop = state.effects[2]!() as () => void;
    return { on: (type: string) => added.get(type)!, stop, removed };
  }
  const escape = (over: Record<string, unknown> = {}) => ({
    key: "Escape",
    defaultPrevented: false,
    preventDefault: vi.fn(),
    ...over,
  });

  beforeEach(() => {
    state.trigger = { focus: vi.fn(), getBoundingClientRect: () => ({ top: 100, left: 900 }) };
    state.ref.current = {
      contains: (n: unknown) => n === INSIDE,
      querySelector: (s: string) => (s === "button" ? state.trigger : null),
    };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("Escape closes it and hands focus back to the ⋯ button", () => {
    const e = escape();
    listen().on("keydown")(e);
    expect(state.setOpen).toHaveBeenCalledWith(false);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(state.trigger.focus).toHaveBeenCalledTimes(1);
  });

  it("an Escape something else answered, or one while a dialog is up, is left alone", () => {
    listen().on("keydown")(escape({ defaultPrevented: true }));
    listen({ dialogOpen: true }).on("keydown")(escape());
    listen().on("keydown")(escape({ key: "Enter" }));
    expect(state.setOpen).not.toHaveBeenCalled();
    expect(state.trigger.focus).not.toHaveBeenCalled();
  });

  it("a click outside closes it; a click inside it, or in a dialog one of its actions opened, does not", () => {
    const { on } = listen();
    on("pointerdown")({ target: INSIDE });
    on("pointerdown")({ target: IN_DIALOG });
    expect(state.setOpen).not.toHaveBeenCalled();
    on("pointerdown")({ target: OUTSIDE });
    expect(state.setOpen).toHaveBeenCalledWith(false);
  });

  it("focus landing outside closes it; focus inside it or in its dialog does not", () => {
    const { on } = listen();
    on("focusin")({ target: INSIDE });
    on("focusin")({ target: IN_DIALOG });
    expect(state.setOpen).not.toHaveBeenCalled();
    on("focusin")({ target: OUTSIDE });
    expect(state.setOpen).toHaveBeenCalledWith(false);
  });

  it("a scroll that moves the button away closes it — the panel would float off its row", () => {
    const { on } = listen();
    on("scroll")({ target: INSIDE });
    expect(state.setOpen).not.toHaveBeenCalled();
    state.trigger.getBoundingClientRect = () => ({ top: 40, left: 900 });
    on("scroll")({ target: OUTSIDE });
    expect(state.setOpen).toHaveBeenCalledWith(false);
  });

  it("a late scroll event that moved nothing leaves it open (it can land after the opening click)", () => {
    const { on } = listen();
    on("scroll")({ target: OUTSIDE });
    expect(state.setOpen).not.toHaveBeenCalled();
  });

  it("stops listening when it closes", () => {
    const { stop, removed } = listen();
    stop();
    expect(removed.sort()).toEqual(["focusin", "keydown", "pointerdown", "scroll"]);
  });
});

/**
 * The panel is drawn at the end of <body>, so Tab from the ⋯ button never reaches it: opening moves
 * focus in, and Tab past either end hands it back to the button.
 */
describe("keyboard", () => {
  const FIRST = { name: "Archive" };
  const LAST = { name: "Unmark" };
  /** The panel element, from the function form (the portal host is null in node). */
  const panelProps = () => {
    state.open = true;
    const root = RowMenu({
      label: "Actions for Acme Fabrication",
      children: ACTIONS,
    }) as ReactElement<{
      children: ReactElement<{ onKeyDown: (e: unknown) => void }>[];
    }>;
    return root.props.children[1]!.props;
  };
  const tab = (shiftKey: boolean) => ({
    key: "Tab",
    shiftKey,
    preventDefault: vi.fn(),
    currentTarget: { querySelectorAll: () => [FIRST, LAST] },
  });

  beforeEach(() => {
    state.trigger = { focus: vi.fn(), getBoundingClientRect: () => ({ top: 100, left: 900 }) };
    state.ref.current = { querySelector: () => state.trigger };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("Tab on the last action, or Shift+Tab on the first, closes it and returns to the button", () => {
    vi.stubGlobal("document", { activeElement: LAST });
    const forward = tab(false);
    panelProps().onKeyDown(forward);
    expect(forward.preventDefault).toHaveBeenCalled();
    expect(state.setOpen).toHaveBeenCalledWith(false);
    expect(state.trigger.focus).toHaveBeenCalledTimes(1);

    state.setOpen.mockReset();
    vi.stubGlobal("document", { activeElement: FIRST });
    panelProps().onKeyDown(tab(true));
    expect(state.setOpen).toHaveBeenCalledWith(false);
  });

  it("Tab between its actions stays the browser's", () => {
    vi.stubGlobal("document", { activeElement: FIRST });
    const e = tab(false);
    panelProps().onKeyDown(e);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(state.setOpen).not.toHaveBeenCalled();
  });
});
