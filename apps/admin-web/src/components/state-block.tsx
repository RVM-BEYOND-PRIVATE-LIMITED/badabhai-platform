import type { ReactNode } from "react";
import { Icon, type IconName } from "@badabhai/icons";

export interface StateBlockProps {
  /** `empty` (the default) for "nothing here yet", `error` for a read that failed. */
  tone?: "empty" | "error";
  /** `block` (the default) stacks icon, title, body and actions; `row` puts them on one line. */
  layout?: "block" | "row";
  /** A glyph in the round badge beside or above the title. Decorative: the title says it. */
  icon?: IconName;
  /** What happened, in a few words. Omitted on a one-line row, whose body carries it. */
  title?: ReactNode;
  /** The heading level the title takes in its page; `p` when it is not a heading. */
  titleAs?: "h2" | "h3" | "h4" | "p";
  /** An id on the title, for a region that is labelled by it. */
  titleId?: string;
  /** What it means and what to do next. */
  children?: ReactNode;
  /** The way out: a retry, a link, a create button. */
  actions?: ReactNode;
  /**
   * `status` for a state that appears in place of content (a polite announcement), `alert` for a
   * failure that stops the task. Left out, the block is plain content.
   */
  role?: "status" | "alert";
}

/**
 * STATE BLOCK (UI revamp P1b) — the console's one empty / error state, drawn by `.state`
 * (globals.css). 179 screens write the same markup by hand: a `.state` box, an optional
 * `.state__icon`, a `.state__title`, a `.state__body` and `.state__actions`. This writes it once,
 * so a new screen gets the same state and the revamp can move the old ones to it as it reaches
 * them. Presentational only: no state of its own, safe in a server component.
 */
export function StateBlock({
  tone = "empty",
  layout = "block",
  icon,
  title,
  titleAs: Title = "h3",
  titleId,
  children,
  actions,
  role,
}: StateBlockProps) {
  const className = [
    "state",
    tone === "error" ? "state--error" : "",
    layout === "row" ? "state--row" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={className} role={role}>
      {icon ? (
        <span className="state__icon" aria-hidden="true">
          <Icon name={icon} />
        </span>
      ) : null}
      {title ? (
        <Title className="state__title" id={titleId}>
          {title}
        </Title>
      ) : null}
      {children ? <p className="state__body">{children}</p> : null}
      {actions ? <div className="state__actions">{actions}</div> : null}
    </div>
  );
}
