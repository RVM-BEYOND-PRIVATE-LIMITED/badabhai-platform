import type { Metadata } from "next";
import { playStoreBrowseUrl } from "../../../lib/invite-landing";
import { isWellFormedJobId, jobIntentUrl } from "../../../lib/job-landing";

/**
 * PUBLIC job landing page — `https://payer.badabhai.ai/j/<posting id>` (#3196).
 *
 * WHY IT EXISTS. Campus sends a student to this URL. Without this route the link
 * 404'd on a phone that does not have the worker app yet — the exact audience a
 * landing page exists for. With the app installed, Android intercepts the
 * verified App Link (`/.well-known/assetlinks.json`) and never shows this page.
 *
 * WHAT IT DOES. "Open in BadaBhai" is an Android `intent://` URL: it opens the
 * app at `/jobs/detail/<id>` when installed, and falls back to the Play Store
 * when it is not. A plain Play Store button is also shown, so the page is never
 * a dead end.
 *
 * DELIBERATELY OUTSIDE the `(portal)` route group: it inherits no payer auth, no
 * session read and no portal chrome. It is worker-facing, not payer-facing.
 *
 * BUILT FOR A ₹7k PHONE ON 3G: a Server Component with zero client JavaScript,
 * zero data fetching, no images and no extra fonts. Plain markup and anchors.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "BadaBhai — yeh naukri dekhein",
  description: "BadaBhai app me is naukri ki poori detail dekhein aur apply karein.",
  // A job link is shared person-to-person; it has no business in a search index.
  robots: { index: false, follow: false },
  openGraph: {
    type: "website",
    siteName: "BadaBhai",
    title: "BadaBhai — yeh naukri dekhein",
    description:
      "CNC, VMC aur factory ke kaam ke liye. App me poori detail dekhein aur apply karein.",
    locale: "hi_IN",
  },
  twitter: {
    card: "summary",
    title: "BadaBhai — yeh naukri dekhein",
    description:
      "CNC, VMC aur factory ke kaam ke liye. App me poori detail dekhein aur apply karein.",
  },
};

/**
 * Worker-facing copy — Hinglish, aap-form. No `bhai/bhaiya/beta/behen/yaar`, no
 * `tu/tum`, no exclamation marks, no emoji (the persona rules).
 */
export default async function JobLandingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  // A malformed id cannot become a working deep link: the app validates the
  // UUID before opening the job. Send those visitors to the app instead of
  // offering a dead `badabhai://j/not-a-job`.
  const valid = isWellFormedJobId(id);
  const openUrl = valid ? jobIntentUrl(id) : playStoreBrowseUrl();
  const installUrl = playStoreBrowseUrl();

  return (
    <main className="invite-landing">
      <div className="invite-landing__card">
        <p className="invite-landing__eyebrow">Aapke liye ek naukri</p>
        <h1 className="invite-landing__title">BadaBhai par yeh naukri dekhein</h1>
        <p className="invite-landing__sub">
          App me naukri ki poori detail, salary aur apply karne ka option dekhein.
        </p>

        <a
          className="bb-btn bb-btn--primary bb-btn--lg bb-btn--block invite-landing__cta"
          href={openUrl}
          rel="noopener"
        >
          <span>BadaBhai me kholein</span>
        </a>

        <a
          className="bb-btn bb-btn--secondary bb-btn--lg bb-btn--block invite-landing__cta"
          href={installUrl}
          rel="noopener"
        >
          <span>Play Store se app install kijiye</span>
        </a>

        <p className="invite-landing__note">
          App pehle se install hai, to yeh link seedhe app me khul jayega. Install nahi hai, to
          pehle Play Store se app install kijiye.
        </p>
        <p className="invite-landing__note invite-landing__note--muted">
          Aapki jaankari aapke control me rehti hai. Aapki permission ke bina aapka number kisi
          company ko nahi diya jata.
        </p>
      </div>
    </main>
  );
}
