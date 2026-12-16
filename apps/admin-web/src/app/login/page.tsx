import { redirect } from "next/navigation";
import { Icon } from "@badabhai/icons";
import { BrandLockup } from "../../components/brand-lockup";
import { currentSession } from "../../lib/auth";
import { readCampusSsoStatus } from "../../lib/campus-sso";
import { LoginForm, type LoginMethod } from "./login-form";

/** #3241 — the one line shown when Campus sent the admin back here. Never says why. */
const CAMPUS_NOTES: Record<string, string> = {
  refused: "Campus sign-in didn't finish. Try again, or use your BadaBhai sign-in below.",
  unavailable: "Campus sign-in is unavailable right now. Use your BadaBhai sign-in, or try again shortly.",
};

// Always server-rendered: the session check must run per request, never at build time.
export const dynamic = "force-dynamic";

export const metadata = {
  // The root layout's template appends " · BadaBhai Admin"; carrying it here as well printed
  // the suffix twice in the tab ("Sign in · BadaBhai Admin · BadaBhai Admin").
  title: "Sign in",
  // The portal must never be indexed even if it is ever reachable from the internet.
  robots: { index: false, follow: false },
};

/**
 * Admin sign-in — email + password by default (ADR-0060), with the emailed-code door kept at
 * `?method=code` for admins who have no password yet.
 *
 * The method is in the URL rather than in component state so each door is a real link (the
 * "Sign in with an email code instead" control is an anchor, the back button returns to the
 * password form) and a reload keeps the operator where they were. Anything other than `code`
 * is the password door.
 *
 * Deliberately austere compared with the payer portal's marketing-flavoured login: this is
 * an internal control surface, and a value-proposition panel on it would be noise for the
 * only people who ever see it. The restraint IS the enterprise signal.
 *
 * Nothing on this page hints at whether an address is a real admin — see `messages.ts`.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ method?: string | string[]; campus?: string | string[] }>;
}) {
  // An already-signed-in operator hitting /login should land in the portal, not be asked
  // to authenticate a second time.
  if (await currentSession()) redirect("/");

  const { method: raw, campus: campusRaw } = await searchParams;
  const method: LoginMethod = (Array.isArray(raw) ? raw[0] : raw) === "code" ? "code" : "password";
  // #3241 / ADR-0074 — Campus sign-in, drawn only while the API says it is on.
  const campus = await readCampusSsoStatus();
  const campusNote = CAMPUS_NOTES[(Array.isArray(campusRaw) ? campusRaw[0] : campusRaw) ?? ""];

  return (
    <main className="auth-wrap" id="main">
      <div className="auth-shell">
        <header className="auth-brand">
          <BrandLockup />
        </header>

        {/* Keyed by method: switching doors starts a fresh form, never a half-filled one. */}
        {campusNote ? (
          <p className="auth-campus-note" role="status">
            {campusNote}
          </p>
        ) : null}

        <LoginForm key={method} method={method} />

        {campus.enabled ? (
          <div className="auth-alt">
            <span className="auth-alt__or">or</span>
            {/* A plain link (a GET navigation), not a form: the start route redirects to Campus. */}
            <a className="btn btn--ghost btn--block" href="/auth/campus/start">
              <Icon name="buildings" />
              Sign in with Campus
            </a>
          </div>
        ) : null}

        <footer className="auth-foot">
          <p>
            Access is logged. Every privileged action is recorded against your admin
            identity.
          </p>
        </footer>
      </div>
    </main>
  );
}
