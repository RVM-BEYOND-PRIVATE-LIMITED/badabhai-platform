import { displayThemeToPreference } from "@badabhai/theme-web";
import { requireSession } from "../../lib/auth";
import { ROLE_LABELS, can } from "../../lib/auth/capabilities";
import { isAssignedScope } from "../../lib/auth/scope";
import { getApiEnvironment } from "../../lib/environment";
import { getDisplayPrefsCached } from "../../lib/display-prefs";
import { saveAdminTheme } from "./display-prefs-actions";
import { getAiAlertsStatus } from "../../lib/ai-alerts";
import { countNarrowQueue } from "../../lib/campus-narrow";
import { NAV } from "../../components/nav-model";
import { allowedJumpKinds } from "../../components/quick-jump-model";
import { Shell } from "../../components/shell";
import { SignOutButton } from "../../components/sign-out-button";
import { SiteSwitch } from "../../components/site-switch";
import { readCampusSsoStatus } from "../../lib/campus-sso";
import { ToastProvider } from "../../components/toast";
import { OfflineBanner } from "../../components/offline-banner";
import { AiAlertBanner } from "../../components/ai-alert-banner";

// Per-request. A cached admin shell could show one operator another's navigation.
export const dynamic = "force-dynamic";

/**
 * The authenticated portal.
 *
 * `requireSession()` runs on EVERY render of every page in this group, and it asks the
 * server rather than reading the cookie's claims — so a revoked or expired session is
 * caught on the next navigation, not whenever the JWT happens to expire.
 *
 * The nav — and the quick jump's record kinds — are filtered by the server-supplied capability
 * list. That is presentation only; each route enforces `@RequireAdminRole` for itself, so a
 * hand-typed URL gains nothing.
 *
 * The environment badge reads the API's public health probe beside the session read, never
 * after it (`lib/environment.ts` caches it, and never throws: a failed probe is "unknown").
 */
export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const [session, environment, campus] = await Promise.all([
    requireSession(),
    getApiEnvironment(),
    // #3241 — Campus sign-in on? A failed read is "off": the switch is simply not drawn.
    readCampusSsoStatus(),
  ]);
  // #2821: the server-saved choice decides whether the theme control exists at all. A failed or
  // closed read is `theme_open: false` → the shell renders no toggle and stays Light.
  const displayPrefs = await getDisplayPrefsCached();
  const themeOpen = displayPrefs?.theme_open === true;
  const themePreference = themeOpen ? displayThemeToPreference(displayPrefs.theme) : undefined;
  // The AI banner read (A10, #2580): one `GET /admin/ai-alerts` beside the session
  // read, degraded to nothing when the operator lacks `read_entities` or the read fails —
  // a banner that cannot load is absent, never an error state on every page. A second
  // read per navigation is what "on every page" costs; it is the same `no-store` shape as
  // every other admin read.
  const mayReadEntities = can(session.capabilities, "read_entities");
  const mayManagePostings = can(session.capabilities, "manage_postings");
  // #3242 / ADR-0075 — a scoped Job Admin sees only the row-scoped sections; global surfaces
  // (dashboard, metrics, candidates, events, admin/system) are hidden and denied server-side.
  const assigned = isAssignedScope(session);
  // The Campus narrow queue's count (#3050), read beside the AI alert: a failed count hides the
  // badge and never takes a page down, and an operator without `manage_postings` never asks.
  const [alerts, narrowCount] = await Promise.all([
    !assigned && mayReadEntities ? getAiAlertsStatus().catch(() => null) : null,
    !assigned && mayManagePostings ? countNarrowQueue().catch(() => null) : null,
  ]);

  const may = (capability: Parameters<typeof can>[1]) => can(session.capabilities, capability);
  const withCount = (item: (typeof NAV)[number]["items"][number]) =>
    item.href === "/jobs" && narrowCount !== null && narrowCount > 0
      ? { ...item, count: narrowCount, countLabel: "Campus jobs waiting for a trade" }
      : item;

  const sections = NAV.map((section) => ({
    ...section,
    items: section.items
      .filter((i) => (!i.capability || may(i.capability)) && (!assigned || i.scope !== undefined))
      .map(withCount),
    // A section whose every item was filtered out is dropped below, rather than rendering
    // an empty heading that reads like a broken menu.
  })).filter((section) => section.items.length > 0);

  // The toast stack (A5, #2575) wraps the whole shell, so any page's action can raise a toast
  // (a T1 Undo) and it outlives a navigation inside the portal.
  return (
    <ToastProvider>
      <OfflineBanner />
      <Shell
        sections={sections}
        roleLabel={ROLE_LABELS[session.role]}
        adminId={session.adminId}
        environment={environment}
        jumpKinds={allowedJumpKinds(may, assigned)}
        onSignOut={
          <SignOutButton campusLogoutUrl={campus.enabled ? campus.campus_logout_url : undefined} />
        }
        siteSwitch={
          campus.enabled ? <SiteSwitch campusAdminUrl={campus.campus_admin_url} /> : undefined
        }
        theme={{
          open: themeOpen,
          initialPreference: themePreference,
          onPersist: themeOpen ? saveAdminTheme : undefined,
        }}
      >
        {/* The AI banner (A10, #2580) rides inside the shell's content, above every page: the
            shell persists across navigations, so its mount-once slide-down runs when the alert
            starts, never again while it stays. */}
        <AiAlertBanner status={alerts} />
        {children}
      </Shell>
    </ToastProvider>
  );
}
