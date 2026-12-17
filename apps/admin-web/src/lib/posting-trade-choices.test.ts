import { describe, expect, it } from "vitest";
import { LIVE_POSTING_TRADE_KINDS, TRADES_V2_POSTING_KINDS } from "@badabhai/taxonomy";
import { postingTradeChoices } from "./posting-trade-choices";

const values = (choices: { value: string }[]) => choices.map((c) => c.value);

/** #3274 — which trades a staff draft may name, with and without the release switches. */
describe("postingTradeChoices", () => {
  it("offers the 16 live trades, and the newer ones apart, when the switches can't be read", () => {
    const choices = postingTradeChoices(null);
    expect(values(choices.open)).toEqual([...LIVE_POSTING_TRADE_KINDS]);
    expect(values(choices.ifSwitchedOn)).toEqual([...TRADES_V2_POSTING_KINDS]);
  });

  it("offers only the newer trades that are switched on when the switches were read", () => {
    const choices = postingTradeChoices(new Set(["robot_operator_programmer"]));
    expect(values(choices.open)).toEqual([
      ...LIVE_POSTING_TRADE_KINDS,
      "robot_operator_programmer",
    ]);
    expect(choices.ifSwitchedOn).toEqual([]);
  });

  it("keeps the 16 even when the switch table does not list them", () => {
    expect(values(postingTradeChoices(new Set()).open)).toEqual([...LIVE_POSTING_TRADE_KINDS]);
  });

  it("labels every trade for a person, never with its key", () => {
    const { open, ifSwitchedOn } = postingTradeChoices(null);
    for (const trade of [...open, ...ifSwitchedOn]) expect(trade.label).not.toContain("_");
    expect(open.find((t) => t.value === "cnc_turner")?.label).toBe("CNC Turner");
  });
});
