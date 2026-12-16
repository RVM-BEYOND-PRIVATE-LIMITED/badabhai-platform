import { BrandLockup } from "../../../../components/brand-lockup";
import { CampusFinish } from "./campus-finish";

// Per request, never prerendered: it only ever finishes the visitor's own sign-in.
export const dynamic = "force-dynamic";

export const metadata = {
  title: "Signing in with Campus",
  robots: { index: false, follow: false },
};

/**
 * /auth/campus/finish — #3241 / ADR-0074. The holding page Campus's callback lands on. It renders
 * no secret: the client component asks a same-origin Server Action to finish, and that action
 * reads the httpOnly cookies the callback set.
 */
export default function CampusFinishPage() {
  return (
    <main className="auth-wrap" id="main">
      <div className="auth-shell">
        <header className="auth-brand">
          <BrandLockup />
        </header>
        <CampusFinish />
        <footer className="auth-foot">
          <p>Access is logged. Every privileged action is recorded against your admin identity.</p>
        </footer>
      </div>
    </main>
  );
}
