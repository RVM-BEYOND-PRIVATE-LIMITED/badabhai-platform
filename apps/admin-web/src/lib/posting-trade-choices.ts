import { LIVE_POSTING_TRADE_KINDS, TRADES_V2_POSTING_KINDS } from "@badabhai/taxonomy";
import { jobRoleLabel } from "@badabhai/types";

/**
 * #3274 — the trades a staff draft may name. A job goes live only when it names a trade companies
 * can post now (the API's `posting_trade_required`), and nobody can add a trade to a staff draft
 * from this console later, so the create form asks for it.
 *
 * The 16 live trades are always postable. The newer ones are postable once their switch is on, and
 * only a super admin may read the switches (`manage_trade_release`). So the newer trades are
 * either known (the switches were read: only those switched on are offered, with the 16) or
 * offered apart, marked as depending on the switch. Nothing is hidden and nothing is promised.
 */
export interface TradeChoice {
  value: string;
  label: string;
}

export interface PostingTradeChoices {
  /** Postable now. */
  open: TradeChoice[];
  /** Newer trades whose switch this session cannot read. Empty when the switches were read. */
  ifSwitchedOn: TradeChoice[];
}

const choice = (roleKind: string): TradeChoice => ({
  value: roleKind,
  label: jobRoleLabel(roleKind) ?? roleKind,
});

/** @param switchedOn the trades whose posting switch is on, or null when it could not be read. */
export function postingTradeChoices(switchedOn: ReadonlySet<string> | null): PostingTradeChoices {
  const live = LIVE_POSTING_TRADE_KINDS.map(choice);
  if (switchedOn === null) {
    return { open: live, ifSwitchedOn: TRADES_V2_POSTING_KINDS.map(choice) };
  }
  return {
    open: [...live, ...TRADES_V2_POSTING_KINDS.filter((kind) => switchedOn.has(kind)).map(choice)],
    ifSwitchedOn: [],
  };
}
