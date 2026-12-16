"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ACTION_ICON } from "@badabhai/icons";
import { IconButton } from "./icon-button";

/** Space between the ⋯ button and the panel, and the panel's least distance from the window edge. */
const GAP_PX = 4;
const EDGE_PX = 8;
/** What in the panel takes focus: its actions. */
const FOCUSABLE =
  'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * ROW MENU — one ⋯ button in a list row that opens the row's actions in a small panel.
 *
 * A row that draws its actions in place (Archive, Mark as test, Unmark…) stacks them: on the
 * Companies list every row was 89px tall and the name column was squeezed to four letters. Behind
 * one button the row stays one line, and the actions keep exactly their own markup, dialogs and
 * results: `children` is the same `.row-actions` cluster, only moved into the panel.
 *
 * A DISCLOSURE, like the avatar menu, not an ARIA menu: the button carries `aria-expanded` and
 * `aria-controls`, and the panel holds ordinary buttons reached with Tab. Escape closes it and
 * puts focus back on the button; a click or focus landing outside it, and a scroll outside it,
 * close it too. The panel is drawn at the end of `<body>`, so Tab from the button would never
 * reach it: opening moves focus to its first action, and Tab past its last action (or Shift+Tab
 * before its first) closes it and hands focus back to the button. A dialog one of its actions
 * opens (an `Overlay`, rendered into `<body>`) counts as inside: the panel stays open under it,
 * so focus can return to the action that opened it.
 *
 * Once the page has mounted, the panel is rendered into `<body>` and placed with fixed coordinates
 * under the button (above it when there is no room below), because the grid's scroller clips
 * anything drawn inside it; before that it sits hidden beside the button, as `Overlay` does, so
 * the server's HTML still holds the actions. It STAYS MOUNTED, `hidden` while closed, so an
 * action's pending state, its dialog and its result banner outlive the panel closing. Clicks
 * inside it stop at the panel: they never reach the row, whose cells open the record.
 */
export function RowMenu({
  label,
  children,
}: {
  /** The button's accessible name and tooltip, e.g. "Actions for Acme Fabrication". */
  label: string;
  /** The row's actions: its `.row-actions` cluster. */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const panelId = `${useId()}-row-menu`;
  const rootRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => setHost(document.body), []);

  const trigger = () => rootRef.current?.querySelector("button") ?? null;

  // Under the button, its right edge on the button's; above it when the window has no room below.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const button = trigger();
      const panel = panelRef.current;
      if (!button || !panel) return;
      const at = button.getBoundingClientRect();
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const left = Math.min(
        Math.max(EDGE_PX, at.right - width),
        window.innerWidth - EDGE_PX - width,
      );
      const below = at.bottom + GAP_PX;
      const above = at.top - GAP_PX - height;
      const top = below + height > window.innerHeight - EDGE_PX && above >= EDGE_PX ? above : below;
      panel.style.left = `${Math.round(Math.max(EDGE_PX, left))}px`;
      panel.style.top = `${Math.round(top)}px`;
    };
    place();
    panelRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true });
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, host]);

  useEffect(() => {
    if (!open) return;
    const inside = (target: EventTarget | null) => {
      const node = target as Node | null;
      if (!node) return false;
      if (rootRef.current?.contains(node) || panelRef.current?.contains(node)) return true;
      // A dialog an action opened belongs to the menu while it is up.
      const element =
        typeof (node as Element).closest === "function" ? (node as Element) : node.parentElement;
      return element?.closest(".overlay") != null;
    };
    const onDown = (e: PointerEvent) => {
      if (!inside(e.target)) setOpen(false);
    };
    // Tab past either end lands outside. Focus dropped to nowhere fires no focusin: it stays open.
    const onFocusIn = (e: FocusEvent) => {
      if (!inside(e.target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      // An Escape something else already answered is that thing's — and while a dialog is up,
      // Escape is the dialog's.
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector(".overlay")) return;
      e.preventDefault();
      setOpen(false);
      trigger()?.focus();
    };
    // The panel is placed against the button: once the list or the page scrolls the button away,
    // the panel would float off its row, so it closes instead. Only a scroll that MOVED the button
    // counts: a scroll event can arrive a frame late, after the click that opened the menu.
    const at = trigger()?.getBoundingClientRect();
    const onScroll = (e: Event) => {
      if (inside(e.target)) return;
      const now = trigger()?.getBoundingClientRect();
      if (!at || !now || Math.abs(now.top - at.top) > 1 || Math.abs(now.left - at.left) > 1) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("keydown", onKey);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const panel = (
    <div
      className="row-menu__panel"
      id={panelId}
      ref={panelRef}
      hidden={!open}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key !== "Tab") return;
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE));
        const edge = e.shiftKey ? items[0] : items[items.length - 1];
        if (edge === undefined || document.activeElement !== edge) return;
        e.preventDefault();
        setOpen(false);
        trigger()?.focus();
      }}
    >
      {children}
    </div>
  );

  return (
    <span className="row-menu" ref={rootRef}>
      <IconButton
        icon={ACTION_ICON.more}
        label={label}
        size="sm"
        tooltipPlacement="top-end"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      />
      {host ? createPortal(panel, host) : panel}
    </span>
  );
}
