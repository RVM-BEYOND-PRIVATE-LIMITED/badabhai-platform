import { describe, expect, it } from "vitest";
import { decl, globalsCss, rules } from "../../test/css-rules";

/**
 * UI revamp P3a — a detail page's header keeps its actions in ONE row (company detail stacked Edit
 * over More and drew "View event timeline" 80px tall beside them), the company waiver is a slim
 * band, and a disclosure shows one caret, not the browser's triangle beside the brand's.
 */
const ALL = rules(globalsCss());
const top = (selector: string) => {
  const r = ALL.find((x) => x.selector === selector);
  expect(r, selector).toBeDefined();
  return r!.body;
};

describe("header actions in one row", () => {
  it("no action stretches to its neighbour's height", () => {
    expect(decl(top(".page__actions"), "align-items")).toBe("center");
  });

  it("a cluster handed in as `.row-actions` lays out in the row; its banner takes a line", () => {
    const cluster = top(".page__actions > .row-actions");
    expect(decl(cluster, "flex-direction")).toBe("row");
    expect(decl(cluster, "flex-wrap")).toBe("wrap");
    expect(decl(cluster, "min-width")).toBe("0");
    expect(decl(top(".page__actions > .row-actions > .alert"), "flex-basis")).toBe("100%");
  });

  it("a table cell's `.row-actions` still stacks (the base rule is untouched)", () => {
    expect(decl(top(".row-actions"), "flex-direction")).toBe("column");
  });
});

describe("the waiver as a slim band", () => {
  it("is one wrapping row: what it is, then its state and button", () => {
    const band = top(".waiver-switch");
    expect(decl(band, "display")).toBe("flex");
    expect(decl(band, "justify-content")).toBe("space-between");
    expect(decl(top(".waiver-switch > .panel__head"), "margin-bottom")).toBe("0");
    expect(decl(top(".waiver-switch > .panel__body > .field__help"), "flex-basis")).toBe("100%");
  });
});

describe("one caret per disclosure", () => {
  it("drops the browser's triangle wherever the brand caret leads the summary", () => {
    expect(decl(top("summary:has(> .disclosure__caret)"), "list-style")).toBe("none");
    expect(decl(top("summary:has(> .disclosure__caret)::-webkit-details-marker"), "display")).toBe(
      "none",
    );
  });
});
