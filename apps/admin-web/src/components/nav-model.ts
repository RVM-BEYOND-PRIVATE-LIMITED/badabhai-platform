import type { CanonicalIconName } from "@badabhai/icons";
import type { AdminCapability } from "../lib/auth/capabilities";

/**
 * The navigation model — plain data, in its OWN module with no `"use client"`.
 *
 * This split is load-bearing, not tidiness. When a Server Component imports a
 * non-component value from a client module, React hands back a client *reference*
 * rather than the value, and `NAV.map` throws `is not a function` at render time. The
 * portal layout filters this list on the server, so the data has to live somewhere the
 * server can actually read it.
 *
 * Each item names the capability it NEEDS. The shell filters against the server-resolved
 * list from `GET /admin/me`, so an operator never sees a door that will not open. That is
 * a UX decision — every route still enforces its own guard.
 */
export interface NavItem {
  href: string;
  label: string;
  /**
   * The item's glyph — the product-wide mapping (one concept, one icon, both portals): a
   * Phosphor FILL name from @badabhai/icons, typed, so a misspelling fails typecheck rather than
   * rendering an empty box. Canonical names only; a retired glyph cannot be chosen.
   */
  icon: CanonicalIconName;
  /** Omit for items every authenticated admin may see. */
  capability?: AdminCapability;
  /**
   * #3242 / ADR-0075 — the scoped data class this screen reads. Omitted means global-only: an
   * `assigned` Campus Job Admin never sees this item (the server also denies the route).
   */
  scope?: "company" | "job" | "finance" | "applications";
  /** Sections landing in ADMIN-6..8 render disabled, so the IA is honest about scope. */
  upcoming?: boolean;
  /**
   * A live count beside the label (#3050's Campus narrow queue). Attached by the portal layout
   * from the server read it already makes — never written into this static model, because a
   * count is data, not navigation. Zero and undefined draw nothing.
   */
  count?: number;
  /** What the count counts, for the badge's tooltip and screen readers. */
  countLabel?: string;
}

export interface NavSection {
  title: string;
  items: NavItem[];
}

/**
 * THE SIDEBAR (A6, #2576) — five groups, at most 21 items. Up to 20 the whole nav fit a 1080p
 * screen with no scrolling (it was 18, which pushed Account and Sign out below the fold; those
 * two now live in the topbar's avatar menu). Workers is Candidates; Companies holds Agencies
 * (a Kind filter); Agency match skills is a tab on the agency posting, under Postings. Routes, API paths
 * and capability keys did not move with the labels — the old addresses redirect
 * (next.config.mjs) — and every item's capability is still its page's own gate
 * (`nav-model.test.ts` reads each page's source to hold that). Numbers (#2884) sits under
 * Finance, where the commercial figures live. Hire records (#2753) is the nineteenth and sits
 * under Directory; its pay-on-joining view is linked from that page's header rather than given
 * a second sidebar row. Trades (#3023) is the twentieth, in Quality & AI. App versions (#3058)
 * is the twenty-first, in Audit & Admin beside System; with every group open that is past a
 * 1080p screen's height (see `nav-model.test.ts`).
 */
export const NAV: NavSection[] = [
  {
    title: "Home",
    items: [{ href: "/", label: "Dashboard", icon: "squares-four" }],
  },
  {
    // Who and what the platform holds: the people, their logins, the customers, the postings.
    title: "Directory",
    items: [
      // Was "Workers" (the route was /workers): the same roster, under the name the owner plan
      // gives it (#2553). A7 (#2577) rebuilds the page on the candidate data bank.
      {
        href: "/candidates",
        label: "Candidates",
        icon: "users-three",
        capability: "read_candidates",
      },
      // USER ACCOUNTS (#2578) — the payer logins an admin can create, recover or disable.
      // `manage_payer_credentials` mirrors `AdminPayerLoginsController`'s own guard (#2563);
      // the route came with its page and its capability, as this comment always said it would.
      {
        href: "/accounts",
        label: "User accounts",
        icon: "identification-card",
        capability: "manage_payer_credentials",
      },
      //
      // Companies AND Agencies: one list with a Kind filter since A6 — one table, one API.
      {
        href: "/companies",
        label: "Companies",
        icon: "buildings",
        capability: "read_entities",
        scope: "company",
      },
      // The route stays /jobs (owner ruling 2026-10-01: labels change, routes do not); /postings
      // redirects here. Agency postings and their match skills are a view of this section.
      {
        href: "/jobs",
        label: "Postings",
        icon: "briefcase",
        capability: "read_entities",
        scope: "job",
      },
      // #2753 item 9 — the read-only hire records list. `manage_companies` mirrors
      // `GET /admin/hires`, the same capability the company record and the pay-on-joining
      // pilot use. The pilot's own page is a related view from this page's header, not a
      // second sidebar item (nav budget).
      {
        href: "/hires",
        label: "Hire records",
        icon: "handshake",
        capability: "manage_companies",
      },
    ],
  },
  {
    title: "Finance",
    items: [
      // `read_entities`, NOT `grant_credits`. Seeing the credit position and changing it are
      // different privileges — an analyst investigating a billing complaint should be able to
      // read the ledger without gaining the ability to alter a balance.
      {
        href: "/credits",
        label: "Credits",
        icon: "wallet",
        capability: "read_entities",
        scope: "finance",
      },
      {
        href: "/transactions",
        label: "Payment orders",
        icon: "receipt",
        capability: "read_entities",
        scope: "finance",
      },
      // #2878 — the brief's credit numbers as settings. `manage_credit_rules` mirrors both
      // `/admin/credit-rules` routes: super_admin only, because one edit changes every
      // company's price at once.
      {
        href: "/credit-rules",
        label: "Credit rules",
        icon: "gear",
        capability: "manage_credit_rules",
      },
      // #2750 part C — RVM placement-team waivers of the contact cost.
      {
        href: "/waivers",
        label: "Waivers",
        icon: "seal-check",
        capability: "manage_waivers",
      },
      // #2755 / #2884 — the weekly business numbers and the two pre-launch test records.
      // `read_business_numbers` mirrors every route under `/admin/numbers` and
      // `/admin/launch-tests`.
      {
        href: "/numbers",
        label: "Numbers",
        icon: "chart-donut",
        capability: "read_business_numbers",
      },
    ],
  },
  {
    // What workers told us, what the AI did for them, and the vocabulary and engine that match
    // them — the quality half of the console.
    title: "Quality & AI",
    items: [
      // Every row here is a worker speaking, and its Worker column links straight back into
      // Candidates. `read_identity` mirrors the route's own guard exactly (owner ruling #2926:
      // analysts do not read worker feedback) — the nav hides a door it cannot open, it does
      // not decide who may go through it.
      {
        href: "/feedback",
        label: "Feedback",
        icon: "chat-centered-text",
        capability: "read_identity",
      },
      // Beside Feedback, and for the mirror reason: Feedback is what a worker chose to tell us,
      // this is every AI call the platform made on their behalf.
      //
      // `read_ai_traces`, NOT `read_entities`, AND IT MIRRORS THE ROUTE. The API gates BOTH
      // legs of `/admin/ai-traces` on `read_ai_traces` (super_admin only) behind a default-off
      // flag, per the owner ruling — the list included, because walked end to end it is an index
      // of which worker spoke, in which interview, when, and how much.
      //
      // They must keep agreeing: the nav's job is to hide a door the session cannot open, so a
      // nav entry looser than its route puts three of four roles one click from a 403, and a nav
      // entry tighter than its route hides a screen they are entitled to. If the owner reopens
      // the list to ops, this line moves back in the SAME change as the decorator.
      { href: "/ai-calls", label: "AI calls", icon: "robot", capability: "read_ai_traces" },
      // `read_entities`, mirroring the three READS on `AdminSkillDiscoveryController` — the
      // queue, the detail read and the metrics tiles all sit on the read floor. The write
      // (`review_skill_candidates`) is a separate, narrower grant the detail screen checks
      // for itself before offering the five decision buttons; the nav entry stays on the
      // floor so an admin who can only READ the queue is not routed to a 403.
      {
        href: "/skills/discovery",
        label: "Skill discovery",
        icon: "list-magnifying-glass",
        capability: "read_entities",
      },
      // The live Matching V1 view (owner-approved investor demo): what one worker's feed holds,
      // and why. `read_entities`, mirroring all three reads on `AdminMatchEngineController`.
      {
        href: "/matching/engine",
        label: "Engine view",
        icon: "path",
        capability: "read_entities",
      },
      // #3023 — the 60-trade catalogue, its two release switches and the held Campus roles.
      // `read_entities` mirrors the page's own read floor; its switches additionally require
      // `manage_postings`, which the page checks before offering them.
      {
        href: "/trades",
        label: "Trades",
        icon: "wrench",
        capability: "read_entities",
      },
    ],
  },
  {
    title: "Audit & Admin",
    items: [
      {
        href: "/events",
        label: "Events",
        icon: "clock-counter-clockwise",
        capability: "read_events",
      },
      { href: "/admins", label: "Admin users", icon: "user-gear", capability: "manage_admins" },
      // No capability: the authorization model describes the reader's OWN limits, and
      // hiding it would only make the portal opaque to the people working inside it. The page
      // keeps its full name ("Roles and capabilities"); the sidebar row says it short.
      { href: "/roles", label: "Roles", icon: "shield-check" },
      // No capability either: dependency health is not a secret. The page itself hides the
      // switch table from anyone without `toggle_kill_switch`, rather than 403-ing the lot.
      { href: "/system", label: "System", icon: "gauge" },
      // #3058 — the minimum supported app build per app and platform, a platform setting
      // beside System. `manage_app_release_policy` mirrors both `/admin/app-release-policy`
      // routes: super_admin only, because one raised number stops every older install writing.
      {
        href: "/app-versions",
        label: "App versions",
        icon: "rocket-launch",
        capability: "manage_app_release_policy",
      },
    ],
  },
];

/**
 * The most items the sidebar may list (A6 acceptance: it fits 1920×1080 with no scrolling).
 * Raised from 18 to 19 when Hire records (#2753) landed, then to 20 for Trades (#3023), then to
 * 21 for App versions (#3058) — deliberately; see the docs and the height budget in
 * `nav-model.test.ts`. 21 rows no longer fit a 1080p screen with every group open.
 */
export const NAV_ITEM_LIMIT = 21;

/**
 * Does `pathname` sit at or below `href`? Exact for the dashboard, prefix elsewhere — but on a
 * segment boundary, so `/candidates/123` is inside Candidates and `/jobsx` is not inside Postings.
 */
export function navItemMatches(href: string, pathname: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * The item `pathname` belongs to — the most specific match when two entries both claim it — or
 * null off the nav (`/account`, an unknown path). One answer, shared by the sidebar's active row
 * and the topbar crumb, so the two can never point at different sections.
 */
export function activeNavItem(
  sections: readonly NavSection[],
  pathname: string,
): { section: NavSection; item: NavItem } | null {
  let found: { section: NavSection; item: NavItem } | null = null;
  for (const section of sections) {
    for (const item of section.items) {
      if (!navItemMatches(item.href, pathname)) continue;
      if (!found || item.href.length > found.item.href.length) found = { section, item };
    }
  }
  return found;
}
