import type { Metadata } from "next";
import { SiteHeader } from "../../components/site-header";
import { SiteFooter } from "../../components/site-footer";
import { SITE } from "../../site-config";

export const metadata: Metadata = {
  title: "Privacy Policy — BadaBhai",
  description: `How ${SITE.legalName} collects, uses and protects the personal data of companies and workers on BadaBhai.`,
};

export default function PrivacyPage() {
  return (
    <>
      <SiteHeader />
      <main id="main-content">
        <div className="mkt-container mkt-legal">
          <div className="mkt-legal__inner">
            <p className="mkt-eyebrow">Privacy Policy</p>
            <h1>How we handle your data</h1>
            <p className="mkt-legal__updated">Last updated: {SITE.lastUpdated}</p>
            <p>
              BadaBhai ({SITE.domain}) is a product of {SITE.legalName}, which decides how your
              personal data is used. We follow India&rsquo;s Digital Personal Data Protection Act,
              2023: we ask for consent, use data only for the reasons below, and remove it when you
              ask.
            </p>

            <h2>1. What we collect, and why</h2>
            <p>
              <strong>From workers</strong>
            </p>
            <ul>
              <li>Name and phone number: to create your account, sign you in by OTP, and let a company you are matched with call you.</li>
              <li>Work details (trade, skills, machines, experience, past jobs, pay expected, city): to build your profile and résumé and match you to jobs.</li>
              <li>Voice and chat answers you give while building your profile: to turn them into your profile. AI service providers process them for us only to do this.</li>
              <li>Your consent records: to prove what you agreed to and when.</li>
            </ul>
            <p>
              <strong>From companies</strong>
            </p>
            <ul>
              <li>Company name, contact person, phone number and email: to create the account, sign in, and contact you about it.</li>
              <li>Jobs you post and your decisions on applicants: to show your jobs to the right workers.</li>
              <li>Billing details (billing name, address, GSTIN) and payment records: to take payment and issue invoices or payment receipts.</li>
            </ul>
            <p>
              <strong>From everyone</strong>: device and session details and logs, to keep you signed
              in, keep the service secure and prevent fraud.
            </p>

            <h2>2. Who can see a worker&rsquo;s phone number</h2>
            <p>
              A worker&rsquo;s phone number is hidden from companies. A company sees it only after it
              opens that worker&rsquo;s contact with credits (or, under Managed Hiring, after the
              worker has told our team they want to hear about that company&rsquo;s job). Inside{" "}
              {SITE.legalName}, only the staff who need it to support workers can see it. Names and
              phone numbers are stored encrypted.
            </p>

            <h2>3. Who else receives data</h2>
            <ul>
              <li><strong>Razorpay</strong> processes payments. It handles card and bank details directly; we never store full card numbers.</li>
              <li>Service providers that host the service, send SMS and OTP messages and email, and run the AI that builds profiles. They process data only to provide their service to us, under contract.</li>
              <li>Government authorities, when the law requires it.</li>
            </ul>
            <p>
              <strong>We do not sell personal data</strong>, to anyone, for any purpose.
            </p>

            <h2>4. How long we keep data</h2>
            <p>
              We keep your data while your account is open. After you ask us to remove it, we delete
              it, except records the law requires us to keep, such as payment and tax records.
            </p>

            <h2>5. Your rights, and how to remove your data</h2>
            <p>
              You can ask to see, correct or remove your personal data, or withdraw your consent, at
              any time. You can also delete your account directly from the{" "}
              <a href="/delete-account">account deletion page</a>, or email{" "}
              <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a> from the
              email you use on BadaBhai, or call{" "}
              <a href={SITE.supportPhoneHref}>{SITE.supportPhoneDisplay}</a> from the phone number on
              your account and say what you want us to do. We confirm who you are, act on the request
              within 30 days, and tell you when it is done.
            </p>

            <h2>6. Privacy complaints</h2>
            <p>For any complaint about how your personal data is handled, contact:</p>
            <div className="mkt-contact-card">
              <p>
                <strong>{SITE.grievanceOfficer.name}</strong>, {SITE.grievanceOfficer.title}
                <br />
                {SITE.legalName}
                <br />
                Email: <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a>
                <br />
                Phone: <a href={SITE.supportPhoneHref}>{SITE.supportPhoneDisplay}</a>
              </p>
            </div>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
