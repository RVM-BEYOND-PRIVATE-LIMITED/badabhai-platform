import type { Metadata } from "next";
import { SiteHeader } from "../../components/site-header";
import { SiteFooter } from "../../components/site-footer";
import { SITE } from "../../site-config";

export const metadata: Metadata = {
  title: "Delete your BadaBhai account - BadaBhai",
  description:
    "How workers and companies can delete their BadaBhai account and personal data, inside the app or on this web page.",
};

/**
 * #3180 (P-09) - the public account-deletion address the app stores list in Play Console.
 * A static public page (no auth, no backend call): explains the in-app/self-serve deletion
 * path, the 7-day grace window and how to ask us if the app cannot be reached.
 */
export default function DeleteAccountPage() {
  return (
    <>
      <SiteHeader />
      <main id="main-content">
        <div className="mkt-container mkt-legal">
          <div className="mkt-legal__inner">
            <p className="mkt-eyebrow">Account &amp; data deletion</p>
            <h1>Delete your BadaBhai account</h1>
            <p>
              You can delete your BadaBhai account and the personal data linked to it from inside
              the BadaBhai app: open your profile, choose the account/delete option, and confirm.
              Your account is scheduled for deletion after a 7-day grace window. During those 7 days
              you can sign in and cancel the deletion from the same screen. After the grace window
              ends, the account and its personal data are permanently erased, except records the
              law requires us to keep, such as payment and tax records.
            </p>

            <h2>Workers</h2>
            <p>
              In the BadaBhai worker app, open <strong>Profile → Delete account</strong> (or the
              equivalent account option), confirm with the one-time code sent to your phone, and the
              deletion is scheduled with the 7-day grace period. You can cancel at any time during
              those 7 days from the app.
            </p>

            <h2>Companies and agencies</h2>
            <p>
              In the BadaBhai payer app, open <strong>Account → Delete account</strong> and confirm
              the request. The account is scheduled for deletion after the 7-day grace window and
              can be cancelled during that window. A company that owns a shared team organisation
              should remove or transfer the other members first; team-owned records are handled as
              described in the Privacy Policy.
            </p>

            <h2>If you cannot open the app</h2>
            <p>
              Email <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a> from the email
              address on the account, or call{" "}
              <a href={SITE.supportPhoneHref}>{SITE.supportPhoneDisplay}</a> from the phone number on
              the account. We will verify who you are, schedule the deletion with the same grace
              window, and tell you when it is done. You can also read the{" "}
              <a href="/privacy">Privacy Policy</a> for how we handle personal data and your rights.
            </p>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
