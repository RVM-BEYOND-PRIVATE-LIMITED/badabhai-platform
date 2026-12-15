"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@badabhai/icons";
import { PRIMARY_NAV_LINKS } from "./nav-links";

const MENU_ID = "mkt-mobile-menu";
// 60rem = 960px, the breakpoint where the desktop `.mkt-nav` takes over in globals.css.
const DESKTOP_QUERY = "(min-width: 60rem)";

/**
 * Mobile navigation sheet — the one client island in the site header.
 *
 * Shown below 960px (where the desktop `.mkt-nav` is hidden). The sheet stays
 * in the DOM (hidden when closed) so `aria-controls` always resolves. Opens
 * with a click, closes on link click, Escape (returning focus to the toggle),
 * route/hash change, or when the viewport grows to desktop width.
 */
export function MobileNav() {
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) toggleRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close(true);
      }
    };
    document.addEventListener("keydown", onKeyDown);

    // Keep the page behind the sheet still while it is open.
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    // Move focus into the sheet so keyboard and screen-reader users land on the links.
    const firstLink = sheetRef.current?.querySelector<HTMLElement>("a");
    firstLink?.focus();

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, close]);

  useEffect(() => {
    if (!open) return;

    const onHashChange = () => setOpen(false);
    window.addEventListener("hashchange", onHashChange);
    window.addEventListener("popstate", onHashChange);

    const desktop = window.matchMedia(DESKTOP_QUERY);
    const onBreakpoint = (event: MediaQueryListEvent) => {
      if (event.matches) setOpen(false);
    };
    desktop.addEventListener("change", onBreakpoint);

    return () => {
      window.removeEventListener("hashchange", onHashChange);
      window.removeEventListener("popstate", onHashChange);
      desktop.removeEventListener("change", onBreakpoint);
    };
  }, [open]);

  return (
    <div className="mkt-mobilenav">
      <button
        ref={toggleRef}
        type="button"
        className="mkt-mobilenav__toggle"
        aria-expanded={open}
        aria-controls={MENU_ID}
        aria-label={open ? "Close menu" : "Open menu"}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name={open ? "x" : "list-bullets"} size="md" />
      </button>

      <div ref={sheetRef} id={MENU_ID} className="mkt-mobilenav__sheet" hidden={!open}>
        <nav aria-label="Mobile primary">
          <ul className="mkt-mobilenav__list">
            {PRIMARY_NAV_LINKS.map((link) => (
              <li key={link.href}>
                <a href={link.href} onClick={() => close(false)}>
                  <span>{link.label}</span>
                  <Icon name="arrow-right" size="sm" />
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  );
}
