import { Icon, type IconName } from "@badabhai/icons";

const TRADES: readonly { label: string; icon: IconName }[] = [
  { label: "CNC operators", icon: "gear" },
  { label: "CNC/CAM programmers", icon: "monitor" },
  { label: "Sheet metal workers", icon: "stack" },
  { label: "3D CAD designers", icon: "compass" },
  { label: "Welders", icon: "lightning" },
  { label: "Electricians", icon: "gauge" },
  { label: "Fitters", icon: "wrench" },
];

/**
 * Trade strip — the trades already named in the hero paragraph, as a static
 * wrapped row of chips with solid rounded icons. Not a marquee (no motion).
 */
export function TradeStrip() {
  return (
    <section className="mkt-trades" aria-labelledby="trades-title">
      <div className="mkt-container mkt-trades__inner">
        <h2 className="mkt-trades__title" id="trades-title">
          Built for the people who build India
        </h2>
        <ul className="mkt-trades__list">
          {TRADES.map((trade) => (
            <li key={trade.label} className="mkt-trade">
              <span className="mkt-trade__icon">
                <Icon name={trade.icon} size="sm" />
              </span>
              <span>{trade.label}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
