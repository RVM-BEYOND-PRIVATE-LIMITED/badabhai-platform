"use client";

import { useTransition } from "react";
import { Button } from "../../components/ds";
import { useNavigationCue } from "../../components/nav-pending";
import { rethrowNavigation } from "../../lib/navigation-signal";
import { logoutAction } from "../(portal)/logout-action";

/**
 * #3110 — the set-password step's only legitimate exit.
 *
 * Signing out is a server action ending in `redirect("/login")`, so its own transition feeds the
 * shell's pending cue ({@link useNavigationCue}) — the fence that every caller of a redirecting
 * action does. This route has no portal shell, so the cue has no visible bar here; the action still
 * clears the httpOnly session cookie before the login page renders.
 */
export function SetPasswordSignOut() {
  const [pending, startSignOut] = useTransition();
  useNavigationCue(pending, "Sign in");

  return (
    <form
      className="login-signout"
      onSubmit={(e) => {
        e.preventDefault();
        startSignOut(async () => {
          try {
            await logoutAction();
          } catch (err) {
            rethrowNavigation(err); // the action's redirect("/login") — the normal way out
            // No answer (offline / deploy mid-session): stay on this step, not the error boundary.
            // The transition ends, so the button reads "Sign out" again and can be retried.
          }
        });
      }}
    >
      <Button type="submit" variant="ghost" iconLeft="sign-out" loading={pending} disabled={pending}>
        {pending ? "Signing out…" : "Sign out"}
      </Button>
    </form>
  );
}
