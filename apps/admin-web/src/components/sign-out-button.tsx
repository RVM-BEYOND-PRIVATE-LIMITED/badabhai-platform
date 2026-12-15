"use client";

import { useTransition } from "react";
import { Icon } from "@badabhai/icons";
import { logoutAction, logoutBothAction } from "../app/logout/actions";

/**
 * Sign out. A form-less button calling the Server Action directly, so the revoke happens
 * server-side and the httpOnly cookie is cleared where it lives.
 *
 * Disabled while pending: a double-click would fire a second revoke against an
 * already-dead session and surface a spurious error on the way out.
 */
export function SignOutButton({ campusLogoutUrl }: { campusLogoutUrl?: string } = {}) {
  const [pending, startTransition] = useTransition();

  const one = (
    <button
      className="btn btn--ghost btn--block"
      type="button"
      disabled={pending}
      onClick={() => startTransition(() => void logoutAction())}
    >
      <Icon name="sign-out" />
      <span>{pending ? "Signing out…" : "Sign out"}</span>
    </button>
  );
  // #3241 — with Campus sign-in on, a second choice ends both sessions (Campus confirms its own).
  if (!campusLogoutUrl) return one;
  return (
    <>
      {one}
      <button
        className="btn btn--ghost btn--block"
        type="button"
        disabled={pending}
        onClick={() => startTransition(() => void logoutBothAction())}
      >
        <Icon name="sign-out" />
        <span>Sign out of both (Campus too)</span>
      </button>
    </>
  );
}
