/**
 * BadaBhai Design System — STATE primitives (UI revamp P1b): the empty / error state block and the
 * loading placeholders.
 *
 * SHARED (no "use client"): presentational, no hooks. The state block draws the portal's existing
 * `.state` language (app/globals.css, UI-1), which ~60 screens write by hand: a centred block with
 * an optional round glyph, a heading, a sentence and the way out. The skeletons are `.bb-skeleton`
 * bars (styles/ds-components.css) swept by one sheen per --duration-shimmer; under reduced motion
 * they hold still. Style via `.bb-*` / `.state*` + tokens only.
 */
import type { ReactNode } from "react";
import { Icon, type IconName } from "@badabhai/icons";

/* ---------- State block ---------- */
export interface StateBlockProps {
  /** `empty` (the default) for "nothing here yet", `error` for a read that failed. */
  tone?: "empty" | "error";
  /** A glyph in the round badge above the title. Decorative: the title says it. */
  icon?: IconName;
  /** What happened, in a few words. */
  title: ReactNode;
  /** The heading level the title takes in its page. @default 'h3' */
  titleAs?: "h2" | "h3" | "h4";
  /** What it means and what to do next. */
  children?: ReactNode;
  /** The way out: a retry, a link, a create button. */
  actions?: ReactNode;
  /** `status` for a polite announcement in place of content, `alert` for a failure that stops the task. */
  role?: "status" | "alert";
}

export function StateBlock({
  tone = "empty",
  icon,
  title,
  titleAs: Title = "h3",
  children,
  actions,
  role,
}: StateBlockProps) {
  return (
    <div className={tone === "error" ? "state state--error" : "state"} role={role}>
      {icon ? (
        <span className="state__icon" aria-hidden="true">
          <Icon name={icon} />
        </span>
      ) : null}
      <Title className="state__title">{title}</Title>
      {children ? <p className="state__body">{children}</p> : null}
      {actions ? <div className="state__actions">{actions}</div> : null}
    </div>
  );
}

/* ---------- Skeleton ---------- */
export interface SkeletonProps {
  /** `line` (the default) is a text bar; `title` a heading bar; `block` a card-sized panel. */
  shape?: "line" | "title" | "block";
}

/** One placeholder, hidden from assistive tech: the region around it says what is loading. */
export function Skeleton({ shape = "line" }: SkeletonProps) {
  return <span className={`bb-skeleton bb-skeleton--${shape}`} aria-hidden="true" />;
}

export interface SkeletonListProps {
  /** @default 4 */
  rows?: number;
  /** What a screen reader hears while it loads, e.g. "Loading your postings". @default 'Loading' */
  label?: string;
}

/**
 * A list that is loading: `rows` rows, each a title bar over a shorter line. ONE status region that
 * names what loads; the bars are hidden from assistive tech.
 */
export function SkeletonList({ rows = 4, label = "Loading" }: SkeletonListProps) {
  return (
    <div className="bb-skeleton-list" role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, row) => (
        <div className="bb-skeleton-list__row" key={row} aria-hidden="true">
          <Skeleton shape="title" />
          <Skeleton />
        </div>
      ))}
    </div>
  );
}
