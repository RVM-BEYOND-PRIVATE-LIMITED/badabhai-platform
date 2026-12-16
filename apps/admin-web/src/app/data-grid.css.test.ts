import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decl, rules, stripComments, type Rule } from "../../test/css-rules";

/**
 * The data grid's stylesheet (A4, #2574) — the A4 block appended to globals.css. The node env has
 * no layout engine, so this pins the DECLARED rules the grid's behaviour rests on: one vertical
 * scroller per list page, a sticky header, widths by kind, two densities, the pending state, and
 * motion that only ever animates opacity and transform on the shared tokens.
 */
const RAW = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "globals.css"), "utf8");
const MARKER = "══ A4 (#2574) — DATA GRID";

/** The A4 block: from its marker to the next lane's "══" marker, or the end of the file. */
const BLOCK = (() => {
  const at = RAW.indexOf(MARKER);
  const next = RAW.indexOf("/* ══", at + MARKER.length);
  return stripComments(RAW.slice(RAW.lastIndexOf("/*", at), next < 0 ? undefined : next));
})();
const ALL = rules(BLOCK, true);
const FILL = "@media (min-width: 1024px) and (min-height: 860px)";
const TOUCH = "@media (max-width: 600px), (pointer: coarse)";
const REDUCED = "@media (prefers-reduced-motion: reduce)";

const top = (selector: string): Rule => {
  const r = ALL.find((x) => x.selector === selector && x.atRules.length === 0);
  expect(r, selector).toBeDefined();
  return r!;
};
const inMedia = (media: string, test: (selector: string) => boolean): Rule[] =>
  ALL.filter((r) => r.atRules.join() === media && test(r.selector));

describe("the A4 block is ONE clearly marked block, and every grid rule is in it", () => {
  it("is marked, and comes after every older rule of the file", () => {
    expect(RAW.indexOf(MARKER)).toBeGreaterThan(0);
    expect(RAW.indexOf(MARKER)).toBeGreaterThan(RAW.indexOf("A2 (#2572)"));
  });

  it("no grid, chooser or numbered-pager selector appears before it", () => {
    const before = rules(stripComments(RAW.slice(0, RAW.indexOf(MARKER))), true);
    const stray = before.filter((r) => /\.(grid|grid-menu|pager__|pager--numbered)\b/.test(r.selector));
    expect(stray.map((r) => r.selector)).toEqual([]);
  });
});

describe("ONE vertical scroller per list page", () => {
  it("FLOW (the default): the grid never scrolls vertically and never caps its height — the page is the scroller", () => {
    const scroll = top(".grid__scroll");
    expect(decl(scroll.body, "overflow-y")).toBe("hidden");
    expect(decl(scroll.body, "overflow-x")).toBe("auto");
    const caps = ALL.filter(
      (r) =>
        r.selector.includes(".grid__scroll") &&
        ["max-block-size", "max-height", "height", "block-size"].some((p) => decl(r.body, p) !== null),
    );
    expect(caps.map((r) => r.selector)).toEqual([]);
  });

  it("FILL (a list page on a tall desktop): the shell is at least the window's height, and the grid's body is the one scroller", () => {
    const shell = inMedia(FILL, (s) => s.endsWith(":not(:has(.about[open]))"));
    expect(shell).toHaveLength(1);
    expect(shell[0]!.selector).toBe(".shell__main:has(> .content > .page--list):not(:has(.about[open]))");
    expect(decl(shell[0]!.body, "min-block-size")).toBe("100dvh");
    const scroll = inMedia(FILL, (s) => s.endsWith(".grid__scroll"));
    expect(scroll).toHaveLength(1);
    expect(decl(scroll[0]!.body, "overflow")).toBe("auto");
    expect(decl(scroll[0]!.body, "flex")).toBe("1 1 0");
  });

  it("FILL never squeezes the rows to nothing: the body keeps six rows' height (header + five) and the page scrolls to it", () => {
    // Measured before the floor: the Companies list's six summary cards and three-row filter panel
    // left its body 0px on a 1440×900 window (106px on 1920×1080), and the page would not scroll.
    const shell = inMedia(FILL, (s) => s.endsWith(":not(:has(.about[open]))"));
    // A MINIMUM, never a fixed height: the column must be able to grow past the window.
    expect(decl(shell[0]!.body, "block-size")).toBeNull();
    const [scroll] = inMedia(FILL, (s) => s.endsWith(".grid__scroll"));
    expect(decl(scroll!.body, "min-block-size")).toBe("calc(var(--grid-row-h) * 6)");
    // Its full table must not count toward the minimums above it, or FILL would never fill.
    expect(decl(scroll!.body, "contain")).toBe("size");
    // So every link of the chain keeps its AUTOMATIC minimum — none may be forced to 0 again.
    const zeroed = inMedia(FILL, () => true).filter((r) => decl(r.body, "min-block-size") === "0");
    expect(zeroed.map((r) => r.selector)).toEqual([]);
  });

  it("FILL applies only to a grid the page holds directly; a list in a wrapper of its own stays in FLOW", () => {
    const [scroll] = inMedia(FILL, (s) => s.endsWith(".grid__scroll"));
    expect(scroll!.selector).toContain(".page--list > .panel > .grid > .grid__scroll");
    const [grid] = inMedia(FILL, (s) => s.endsWith(".panel > .grid"));
    expect(grid!.selector).toContain(".page--list > .panel > .grid");
  });

  it("FILL hands the page back to FLOW while its About section is open — small print never adds a second scroller", () => {
    for (const r of inMedia(FILL, () => true)) {
      expect(r.selector, r.selector).toContain(":not(:has(.about[open]))");
    }
  });
});

describe("the sticky header", () => {
  it("sticks at --grid-head-top: under the topbar while the page scrolls a grid that fits, at the grid's own top otherwise", () => {
    expect(decl(top(".grid__table thead th").body, "top")).toBe("var(--grid-head-top)");
    expect(decl(top(".grid").body, "--grid-head-top")).toBe("0px");
    expect(decl(top('.grid[data-fit="true"]').body, "--grid-head-top")).toBe("var(--shell-header-h)");
    const fill = inMedia(FILL, (s) => s.endsWith(".panel > .grid"));
    expect(decl(fill[0]!.body, "--grid-head-top")).toBe("0px");
  });

  it("a grid that fits clips instead of scrolling — no scroll container stands between its header and the window", () => {
    const fit = top('.grid[data-fit="true"] .grid__scroll');
    expect(decl(fit.body, "overflow")).toBe("clip");
  });

  it("…on BOTH axes: WebKit draws a row's stretch down to the table's foot, and it must not leave the box", () => {
    // Measured in WebKitGTK 2.52: with the block axis open (`overflow-y: visible`), a click below
    // the grid — on whatever follows it — landed on the LAST row's link.
    const fit = top('.grid[data-fit="true"] .grid__scroll');
    expect(decl(fit.body, "overflow-x")).toBeNull();
    expect(decl(fit.body, "overflow-y")).toBeNull();
    expect(decl(top(".grid__scroll").body, "overflow-y")).toBe("hidden");
  });
});

describe("widths by kind — ID 10ch, status 10ch, date 12ch", () => {
  it("a fixed-layout table, never narrower than its columns' minimum", () => {
    const table = top(".grid__table");
    expect(decl(table.body, "table-layout")).toBe("fixed");
    expect(decl(table.body, "min-inline-size")).toBe("var(--grid-min, 0)");
  });

  /** A column's declared width on one line (a long `max(…)` is wrapped across several). */
  const width = (selector: string) =>
    decl(top(selector).body, "width")!.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")");

  it("each kind's width starts from the brief's characters", () => {
    expect(width(".grid__col--id")).toMatch(/^max\(calc\(10ch \+/);
    expect(width(".grid__col--status")).toMatch(/^max\(calc\(10ch \+/);
    expect(width(".grid__col--date")).toMatch(/^max\(calc\(12ch \+/);
  });

  it("…and no fixed kind is ever drawn narrower than its header (DataGridView's --col-head)", () => {
    expect(decl(top(".grid__col").body, "--col-head-w")).toBe(
      "calc(var(--col-head, 0rem) + 2 * var(--grid-pad-inline))",
    );
    const kinds = ["id", "customer", "typed-id", "status", "date", "actions"];
    for (const kind of kinds) {
      expect(width(`.grid__col--${kind}`), kind).toMatch(/^max\(.*, var\(--col-head-w\)\)$/);
    }
    // A tag (a short code or label) is drawn at the number column's width (UI revamp P2a).
    expect(width(".grid__col--number, .grid__col--tag")).toMatch(/^max\(calc\(8ch \+.*, var\(--col-head-w\)\)$/);
    expect(width(".grid__col--money, .grid__col--short")).toMatch(/^max\(calc\(14ch \+.*, var\(--col-head-w\)\)$/);
    // A text column has no width of its own: it shares what the fixed kinds leave.
    expect(ALL.some((r) => r.selector.includes(".grid__col--fill"))).toBe(false);
  });

  it("a header's label wraps onto two lines before it is cut — two lines of header type fit a 36px row", () => {
    const label = top(".grid__head");
    expect(decl(label.body, "-webkit-line-clamp")).toBe("2");
    expect(decl(label.body, "white-space")).toBe("normal");
    expect(decl(label.body, "overflow")).toBe("hidden");
    // The cell itself no longer cuts its text on one line.
    expect(decl(top(".grid__table thead th").body, "text-overflow")).toBeNull();
  });

  it("a text column cuts with an ellipsis", () => {
    const cut = top(".grid__cell--truncate");
    expect(decl(cut.body, "text-overflow")).toBe("ellipsis");
    expect(decl(cut.body, "overflow")).toBe("hidden");
  });

  it("a wrapping column WRAPS — out-ranking `.table td`'s nowrap, yielding to the prose message's pre-wrap", () => {
    // A bare `.grid__cell--wrap` (0,1,0) lost to `.table td { white-space: nowrap }` (0,1,1): AI
    // calls' failure reason ran on one line into the next column (seen in Chrome). `td.…` ties
    // it and wins on order (this block comes later); it must still lose to `.table--prose
    // .cell--message` (0,2,0), whose pre-wrap keeps the line breaks a worker typed.
    const wrap = top("td.grid__cell--wrap, th.grid__cell--wrap");
    expect(decl(wrap.body, "white-space")).toBe("normal");
    const whole = stripComments(RAW);
    const at = (selector: string) => whole.indexOf(`\n${selector} {`);
    expect(at(".table th,\n.table td")).toBeGreaterThan(0);
    expect(at("td.grid__cell--wrap,\nth.grid__cell--wrap")).toBeGreaterThan(at(".table th,\n.table td"));
    const message = rules(whole).find((r) => r.selector === ".table--prose .cell--message");
    expect(decl(message!.body, "white-space")).toBe("pre-wrap");
  });
});

describe("figures line up at the column's end (UI revamp P2a)", () => {
  // (0,2,1): it beats `.table th, .table td` (0,1,1), which sets every cell's text-align: left.
  it("a figure cell and its header sit at the end, in tabular figures", () => {
    const num = top(".grid__table :is(th, td).grid__cell--num");
    expect(decl(num.body, "text-align")).toBe("end");
    expect(decl(num.body, "font-variant-numeric")).toBe("tabular-nums");
  });
});

describe("density — 44px or 36px rows", () => {
  it("rows take the token layer's two row rails", () => {
    expect(decl(top(".grid").body, "--grid-row-h")).toBe("var(--row-h)");
    expect(decl(top('.grid[data-density="compact"]').body, "--grid-row-h")).toBe("var(--row-h-compact)");
    expect(decl(top(".grid__table th, .grid__table td").body, "height")).toBe("var(--grid-row-h)");
  });

  it("on touch a row stays 44px whatever the density, so the toggle is not drawn there", () => {
    const compact = inMedia(TOUCH, (s) => s === '.grid[data-density="compact"]');
    expect(decl(compact[0]!.body, "--grid-row-h")).toBe("var(--row-h)");
    const toggle = inMedia(TOUCH, (s) => s === ".grid__density");
    expect(decl(toggle[0]!.body, "display")).toBe("none");
  });
});

describe("the row as one link", () => {
  it("its link stretches over the whole row, the row its containing block in every engine", () => {
    const after = top(".grid__link::after");
    expect(decl(after.body, "position")).toBe("absolute");
    expect(decl(after.body, "inset")).toBe("0");
    const row = top(".grid__table tbody tr");
    expect(decl(row.body, "position")).toBe("relative");
    // NOT droppable: WebKit takes no relative table row as a containing block (WebKitGTK 2.52 —
    // without it every row's stretch covered the whole grid, and every click opened the last row).
    expect(decl(row.body, "transform")).toBe("scale(1)");
  });

  it("every other control in the row sits above the stretch", () => {
    const lifted = top(".grid__table tbody :is(a, button, input, select, textarea, summary):not(.grid__link)");
    expect(decl(lifted.body, "position")).toBe("relative");
    expect(Number(decl(lifted.body, "z-index"))).toBeGreaterThan(
      Number(decl(top(".grid__link::after").body, "z-index")),
    );
  });

  it("so does a cell's title-bearing text — under the stretch no title could ever show on hover", () => {
    // Measured in Chrome before this rule: hovering Postings' Created, Published as and Location
    // hit the row's link, so the exact instant and the cut names never showed.
    const lifted = top(".grid__table tbody :is(.grid__cell-text, [title])");
    expect(decl(lifted.body, "position")).toBe("relative");
    expect(Number(decl(lifted.body, "z-index"))).toBeGreaterThan(
      Number(decl(top(".grid__link::after").body, "z-index")),
    );
    // A plain click on it still opens the row (DataGridView), so a linked row keeps its pointer.
    expect(decl(top(".grid__table tbody tr:has(.grid__link) :is(.grid__cell-text, [title])").body, "cursor")).toBe(
      "pointer",
    );
  });

  it("a row showing an overlay of its own rises above the rows and the header, its stretch out of the hit test", () => {
    const showing = ".grid__table tbody tr:has(.copy-id__toast--on, .iconbtn:is(:hover, :focus-visible), [aria-expanded=\"true\"])";
    // Above `.table th`'s z-index 1 (the sticky header) — the first row's toast showed under it.
    expect(Number(decl(top(showing).body, "z-index"))).toBeGreaterThan(1);
    // …and no stacking context while it is: WebKit ignores a table row's z-index, so dropping the
    // transform is what lets the overlay out there (WebKitGTK 2.52: the toast stayed under the
    // header with the z-index alone).
    expect(decl(top(showing).body, "transform")).toBe("none");
    // WebKit draws a row's stretch down over the rows below: raised, it would take their clicks.
    expect(decl(top(`${showing} .grid__link::after`).body, "pointer-events")).toBe("none");
    // …and the sticky footer bar still covers a raised row (same z, later in the page).
    expect(Number(decl(top(".grid__footer").body, "z-index"))).toBeGreaterThanOrEqual(
      Number(decl(top(showing).body, "z-index")),
    );
  });

  it("focus rings the whole row with an OUTLINE (it survives forced colours)", () => {
    expect(decl(top(".grid__link:focus-visible::after").body, "outline")).toBe(
      "var(--border-bold) solid var(--focus-ring)",
    );
  });
});

describe("the pending state", () => {
  it("rows dim to the 60% step over --duration-fast; the clicked row stays bright", () => {
    expect(decl(top('.grid__table[aria-busy="true"] tbody tr').body, "opacity")).toBe("0.6");
    expect(decl(top('.grid__table[aria-busy="true"] tbody tr:has(.nav-pending--on)').body, "opacity")).toBe("1");
    expect(decl(top(".grid__table tbody tr").body, "transition")).toContain(
      "opacity var(--duration-fast) var(--ease-out)",
    );
  });

  it("a 2px shimmer runs under the header — the one looping motion, a progress indicator", () => {
    const cell = top(".grid__table .grid__progress-row > .grid__progress-cell");
    expect(decl(cell.body, "height")).toBe("var(--border-bold)");
    expect(decl(cell.body, "padding")).toBe("0");
    expect(decl(cell.body, "position")).toBe("sticky");
    expect(decl(cell.body, "top")).toBe("calc(var(--grid-head-top) + var(--grid-row-h))");
    expect(decl(top('.grid__table[aria-busy="true"] .grid__progress').body, "animation")).toBe(
      "grid-shimmer var(--duration-shimmer) var(--ease-in-out) infinite",
    );
  });

  it("no body-cell rhythm reaches the 2px track: the prose padding is the body rows' only", () => {
    // It was `.grid--prose .grid__table td` (0,2,1), which outranked the track (0,2,0) and drew
    // a 24px band under Feedback's header (measured in Chrome).
    expect(ALL.some((r) => r.selector === ".grid--prose .grid__table td")).toBe(false);
    expect(decl(top(".grid--prose .grid__table tbody td").body, "padding-block")).toBe("var(--space-3)");
    const paddedCells = ALL.filter(
      (r) => /\btd\b/.test(r.selector) && !r.selector.includes("tbody") && decl(r.body, "padding-block") !== null,
    );
    // Only the compact density, which zeroes it — the track keeps no padding either way.
    expect(paddedCells.map((r) => r.selector)).toEqual([
      '.grid[data-density="compact"] .grid__table th, .grid[data-density="compact"] .grid__table td',
    ]);
  });

  it("under reduced motion the shimmer holds still as a solid bar", () => {
    const still = inMedia(REDUCED, (s) => s === '.grid__table[aria-busy="true"] .grid__progress');
    expect(decl(still[0]!.body, "animation")).toBe("none");
    expect(decl(still[0]!.body, "background")).toBe("var(--text-heading)");
  });
});

describe("motion: subtle, tokened, opacity and transform only", () => {
  it("new rows fade in on --duration-fast, staggered for the first eight only", () => {
    const row = top(".grid__table tbody tr");
    expect(decl(row.body, "animation")).toBe("grid-row-in var(--duration-fast) var(--ease-enter) backwards");
    for (let n = 2; n <= 7; n++) {
      const delay = decl(top(`.grid__table tbody tr:nth-child(${n})`).body, "animation-delay");
      expect(delay, `row ${n}`).toBe(n === 2 ? "var(--stagger-step)" : `calc(var(--stagger-step) * ${n - 1})`);
    }
    expect(decl(top(".grid__table tbody tr:nth-child(n + 8)").body, "animation-delay")).toBe(
      "calc(var(--stagger-step) * 7)",
    );
  });

  it("a density change replays the rows' fade by swapping to an identical keyframes — never a remount", () => {
    const replay = top('.grid[data-replay="odd"] .grid__table tbody tr');
    expect(decl(replay.body, "animation-name")).toBe("grid-row-in-again");
    // Only the name: the duration, the curve, the stagger and `backwards` stay the fade's own.
    expect(decl(replay.body, "animation")).toBeNull();
    const body = (name: string) =>
      /\{([\s\S]*?\})\s*\}/.exec(BLOCK.slice(BLOCK.indexOf(`@keyframes ${name}`)))![1]!.replace(/\s+/g, "");
    expect(body("grid-row-in-again")).toBe(body("grid-row-in"));
  });

  it("every keyframe of the block animates only opacity and transform", () => {
    const frames = [...BLOCK.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?\})\s*\}/g)];
    expect(frames.map((m) => m[1])).toEqual(["row-menu-in", "grid-row-in", "grid-row-in-again", "grid-shimmer"]);
    for (const [, name, body] of frames) {
      const props = [...body!.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
      expect(props.every((p) => p === "opacity" || p === "transform"), name).toBe(true);
    }
  });

  it("the column chooser fades in over --duration-fast (140ms) and out faster, from 0.98", () => {
    const closed = top(".grid-menu__panel");
    expect(decl(closed.body, "visibility")).toBe("hidden");
    expect(decl(closed.body, "transform")).toBe("scale(var(--motion-enter-scale))");
    expect(decl(top('.grid-menu__panel[data-open="true"]').body, "transition")).toContain(
      "opacity var(--duration-fast) var(--ease-enter)",
    );
  });

  it("the sort arrow turns 180° for ascending", () => {
    expect(decl(top('.grid__sort[data-direction="ascending"] > .grid__sort-icon').body, "transform")).toBe(
      "rotate(180deg)",
    );
    expect(decl(top(".grid__sort-icon").body, "transition")).toBe("transform var(--duration-page) var(--ease-out)");
  });
});

describe("brand only — no new colour", () => {
  it("every colour in the block is a token (or transparent / currentColor)", () => {
    const literal = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\(/i;
    const offenders = ALL.flatMap((r) =>
      r.body
        .split(";")
        .filter((d) => /(^|\s)(color|background|background-color|border|border-color|box-shadow|outline|accent-color)\s*:/.test(d))
        .filter((d) => literal.test(d))
        .map((d) => `${r.selector} { ${d.trim()} }`),
    );
    expect(offenders).toEqual([]);
  });
});
