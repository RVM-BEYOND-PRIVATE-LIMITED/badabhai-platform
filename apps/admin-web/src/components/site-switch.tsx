import { Icon } from "@badabhai/icons";

/**
 * #3241 / ADR-0074 — "Campus admin | BadaBhai admin" at the top of the portal. The owner's
 * decision (15 Dec 2026): one switch between the two admin sites with no second sign-in. This side
 * is the current one; the Campus half is a plain link, and Campus signs the admin in there.
 */
export function SiteSwitch({ campusAdminUrl }: { campusAdminUrl: string }) {
  return (
    <nav className="site-switch" aria-label="Admin sites">
      <a className="site-switch__item" href={campusAdminUrl} rel="noopener">
        <Icon name="buildings" />
        Campus admin
      </a>
      <span className="site-switch__item" aria-current="true">
        <Icon name="shield-check" />
        BadaBhai admin
      </span>
    </nav>
  );
}
