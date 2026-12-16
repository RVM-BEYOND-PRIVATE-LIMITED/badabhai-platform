import { ACTION_ICON, Icon } from "@badabhai/icons";
import { requirePayer } from "../../../lib/auth";
import { agencyFlags } from "../../../lib/config";
import {
  getAgencyKyc,
  getCompanyLogo,
  getCompanyProfile,
  getPhoneProofStatus,
} from "../../../lib/payer-api";
import { isPayerForbiddenError, isPayerStatus } from "../../../lib/payer-errors";
import { maskLast4 } from "../../../lib/masking";
import type { AgencyKyc, CompanyProfile } from "../../../lib/contracts";
import type { PayerSession } from "../../../lib/auth/types";
import { Avatar, Badge, Card } from "../../../components/ds";
import { PageHeader } from "../../../components/page-header";
import { PortalLink } from "../../../components/portal-link";
import { RetryButton } from "../../../components/retry-button";
import { AccountForm } from "./account-form";
import { CompanyProfilePanel } from "./company-profile-panel";
import { CompanyLogoPanel } from "./company-logo-panel";
import { COMPANY_PROFILE_DESCRIPTION } from "./company-profile-messages";
import { EMAIL_SUPPORT_HELPER } from "./messages";
import { rethrowNavigation } from "../../../lib/navigation-signal";
import { ACCOUNT_PASSWORD_PANEL_SUB } from "../../set-password/messages";

export const dynamic = "force-dynamic";

/**
 * Account (PROF-2 read shell + PROF-4 edit) — the payer's OWN account.
 *
 * Reads the SERVER-HELD session ({@link requirePayer}, which already resolves GET /payer/me
 * server-side and redirects to /login if there is no session). Renders the {@link AccountForm}
 * which EDITS org name + contact phone FIRST, then the read-only "Signed in as" facts (org
 * display label + avatar, the login email, role, status). All the payer's OWN data, shown back
 * to them only — NEVER worker PII; nothing here is logged or eventized (invariant #2).
 *
 * WHAT YOU CAN EDIT LEADS (F22): "Save changes", the page's one primary, sat at y=1,046 on an
 * 800px screen (y=1,288 at 375) — a read-only identity panel led the page and the form carried a
 * read-only block between its fields and Save. The read-only facts now follow the form, once
 * (the login email used to be shown twice).
 *
 * If the session lacks its account fields (a verify-step session before /payer/me resolves),
 * a neutral retry state renders instead of a blank page — mirroring the dashboard's resilience.
 *
 * UI-1: composed from the shared page spine (page-back / page-head / panel / kv / alert /
 * state). The identity block has no bespoke card of its own any more — it is a `panel` whose
 * head carries the avatar and whose body is the `kv` description list.
 *
 * The account menu's item and this page's H1 are both "Account" (a top-level page reached from
 * that menu, so its header has no back link).
 *
 * AGENCY KYC (agent role only): the Payout details (KYC) card reads the caller's OWN masked
 * status via {@link getAgencyKyc}. `null` (supply payouts not switched on → 404, or a
 * transient read failure) HIDES the card entirely rather than showing a fake "Pending". A real
 * status drives
 * the tone/label and shows only the masked PAN / bank last-4 the API returns — the agency's
 * OWN data, never a raw document, never worker PII. The card's actions open Referrals, where
 * KYC is managed — an agency page behind the agency-portal flag — so with that flag off the
 * card is not shown (and not read): its buttons would lead to a 404.
 *
 * OWNER-ONLY (#2178, ADR-0053 O-5): once the payouts flag is on, a recruiter's KYC read is
 * refused with 403. That renders a neutral "Only your organization's owner can see payouts"
 * band — no retry, no error styling — via the `forbidden` KYC status. The server stays the
 * authority (the 403); an explicit recruiter `orgRole` skips the doomed read.
 */
export default async function AccountPage() {
  const session = await requirePayer();

  // The core identity field (email) is rollout-optional on the session. `undefined` means the
  // /payer/me read hasn't populated this session yet — show a neutral retry, never a blank page.
  // `null` is NOT a failure: it is a phone-only account (#2497/#2499), rendered below without
  // an email row.
  if (session.email === undefined) {
    return (
      <div className="account-page">
        <PageHeader title="Account" description={ACCOUNT_DESCRIPTION} />
        <Card>
          <div className="state state--error">
            <span className="state__icon">
              <Icon name="warning-circle" />
            </span>
            {/* Neutral, account-state-independent copy: it never says WHY the read failed. */}
            <h2 className="state__title">Service unavailable</h2>
            <p className="state__body">
              We couldn&rsquo;t load your account details right now. Nothing has changed &mdash;
              please retry shortly.
            </p>
            <div className="state__actions">
              <RetryButton />
            </div>
          </div>
        </Card>
      </div>
    );
  }

  // Phone proof (#2754 item 3): `null` on a 404 (SMS sign-in switched off) or any read failure, so
  // the account page renders exactly as it does today. `{ proven }` shows the confirm affordance
  // beside the contact phone — proven `true` renders it as confirmed, `false` offers confirmation.
  const phoneProof = await getPhoneProofStatus();

  // Self-serve company profile (#3098): `null` on any read failure so the account page still
  // renders; the company panel then offers a neutral retry instead of faking a blank profile.
  const companyProfile: CompanyProfile | null = await getCompanyProfile().catch((err: unknown) => {
    rethrowNavigation(err);
    return null;
  });
  // #3116 — the logo is dormant while COMPANY_LOGOS_BUCKET is unset (the API answers 503), so a
  // failed read hides the panel rather than breaking the account page.
  const companyLogo = await getCompanyLogo().catch((err: unknown) => {
    rethrowNavigation(err);
    return null;
  });

  // Agency-only: read the caller's OWN masked KYC status. `null` = not enabled (404) or a
  // transient failure → the KYC card is HIDDEN, never faked. A 403 = recruiter on the
  // owner-only route (#2178) → the neutral owner-only band, never a retry. Isolated so a
  // KYC read failure can never blank the account page. An explicit recruiter orgRole skips
  // the doomed read (the server's 403 stays the authority for anything stale).
  let agencyKyc: AgencyKyc | null = null;
  if (session.role === "agent" && agencyFlags().agencyPortalEnabled) {
    if (session.orgRole === "recruiter") {
      agencyKyc = OWNER_ONLY_KYC;
    } else {
      try {
        agencyKyc = await getAgencyKyc();
      } catch (e) {
        rethrowNavigation(e);
        if (isPayerForbiddenError(e) || isPayerStatus(e, 403)) agencyKyc = OWNER_ONLY_KYC;
        else agencyKyc = null;
      }
    }
  }

  const companyProfileHeadText = (
    <div className="panel__text">
      <h2 className="panel__title">Company profile</h2>
      <p className="panel__sub">{COMPANY_PROFILE_DESCRIPTION}</p>
    </div>
  );
  const logo = companyLogo ? (
    <section className="company-logo-block" aria-labelledby="company-logo-heading">
      <h3 className="panel__title" id="company-logo-heading">
        Company logo
      </h3>
      <CompanyLogoPanel initialLogo={companyLogo} name={session.displayLabel} />
    </section>
  ) : null;

  // `.account-page` only NAMESPACES this screen's layout rules (the "W3-B" block in
  // globals.css) — it carries no styling of its own.
  return (
    <div className="account-page">
      <PageHeader title="Account" description={ACCOUNT_DESCRIPTION} />

      <section className="panel">
        <div className="panel__head">
          <div className="panel__text">
            <h2 className="panel__title">Your details</h2>
            <p className="panel__sub">
              Change your organisation name or contact number. Your login email stays as it is.
            </p>
          </div>
        </div>
        <div className="panel__body">
          <AccountForm
            orgName={session.displayLabel}
            phoneLast4={session.phoneLast4 ?? null}
            phoneProof={phoneProof}
          />
        </div>
      </section>

      <section className="panel">
        <div className="panel__head">
          <div className="panel__text">
            <h2 className="panel__title">Password</h2>
            <p className="panel__sub">
              {session.hasPassword === true
                ? ACCOUNT_PASSWORD_PANEL_SUB.change
                : ACCOUNT_PASSWORD_PANEL_SUB.set}
            </p>
          </div>
          <div className="panel__actions">
            {/* #3110 — same endpoint either way; the label follows `has_password`. A company that
                registered on web before the step shipped reads false and can set one here. */}
            <PortalLink
              className="bb-btn bb-btn--secondary"
              href="/set-password?from=account"
              pendingLabel="Password"
            >
              <Icon name="lock-key" />
              <span>{session.hasPassword === true ? "Change password" : "Set a password"}</span>
            </PortalLink>
          </div>
        </div>
      </section>

      {/* The panel draws its own head (the page's words + "Edit details") and body, so the edit
          sits beside the title; a failed read keeps the same head with a neutral retry. */}
      <section className="panel anchor-target" id="company-profile">
        {companyProfile ? (
          <CompanyProfilePanel profile={companyProfile} logo={logo}>
            {companyProfileHeadText}
          </CompanyProfilePanel>
        ) : (
          <>
            <div className="panel__head">{companyProfileHeadText}</div>
            <div className="panel__body">
              {logo}
              <div className="state state--error">
                <span className="state__icon">
                  <Icon name="warning-circle" />
                </span>
                <h2 className="state__title">Company profile unavailable</h2>
                <p className="state__body">
                  We couldn&rsquo;t load your company profile right now. Nothing has changed &mdash;
                  please retry shortly.
                </p>
                <div className="state__actions">
                  <RetryButton />
                </div>
              </div>
            </div>
          </>
        )}
      </section>

      <section className="panel">
        <div className="panel__head">
          <h2 className="panel__title">Signed in as</h2>
          <div className="panel__actions">
            <Avatar name={session.displayLabel} size={52} brand />
          </div>
        </div>
        <div className="panel__body">
          {/* Read-only display only. Role/status are shown back to the payer; they are NEVER an
              authorization decision (the server gates every write). */}
          <dl className="kv">
            <dt className="kv__k">Organisation</dt>
            <dd className="kv__v">{session.displayLabel}</dd>
            {session.email ? (
              <>
                <dt className="kv__k">Account email</dt>
                <dd className="kv__v bb-mono">{session.email}</dd>
              </>
            ) : session.phoneLast4 ? (
              <>
                <dt className="kv__k">Phone</dt>
                <dd className="kv__v bb-mono">{maskLast4(session.phoneLast4)}</dd>
              </>
            ) : null}
            <dt className="kv__k">Role</dt>
            <dd className="kv__v">
              <Badge tone="brand" upper>
                {ROLE_LABEL[session.role]}
              </Badge>
            </dd>
            <dt className="kv__k">Status</dt>
            <dd className="kv__v">
              <Badge tone={STATUS_TONE[session.status]} upper>
                {STATUS_LABEL[session.status]}
              </Badge>
            </dd>
          </dl>
          <p className="form__hint">{EMAIL_SUPPORT_HELPER}</p>
        </div>
      </section>

      {session.role === "agent" && agencyKyc ? <AgencyKycCard kyc={agencyKyc} /> : null}
    </div>
  );
}

const ACCOUNT_DESCRIPTION = "Your organisation’s details on BadaBhai.";

/**
 * Synthetic KYC for a recruiter refused by the owner-only gate (#2178): the `forbidden`
 * status renders the neutral owner-only band — no retry, no error styling. The server's
 * 403 stays the authority; this object only carries the refusal to the card.
 */
const OWNER_ONLY_KYC: AgencyKyc = {
  status: "forbidden",
  panLast4: null,
  bankLast4: null,
  rejectReason: null,
  updatedAt: null,
};

type Role = PayerSession["role"];
type Status = PayerSession["status"];

const ROLE_LABEL: Record<Role, string> = { employer: "Company", agent: "Agency" };

const STATUS_TONE: Record<Status, "success" | "warning" | "danger"> = {
  active: "success",
  pending: "warning",
  suspended: "danger",
  archived: "danger",
};
const STATUS_LABEL: Record<Status, string> = {
  active: "Active",
  pending: "Pending",
  suspended: "Suspended",
  archived: "Archived",
};

/**
 * Per-status presentation for the KYC/PAN row: the alert tone modifier + the status Badge
 * tone + its short label. Kept as a closed map (never a computed class) so every status has a
 * deliberate, reviewed appearance. `not_submitted` is a neutral prompt, `pending` a warning,
 * `verified` green, `rejected` a danger band, `forbidden` a neutral owner-only band
 * (#2178 — a recruiter on the owner-only money surface, never a retry).
 */
const KYC_PRESENTATION: Record<
  AgencyKyc["status"],
  { alert: string; tone: "neutral" | "warning" | "success" | "danger"; label: string }
> = {
  not_submitted: { alert: "alert", tone: "neutral", label: "Not submitted" },
  pending: { alert: "alert alert--warning", tone: "warning", label: "Pending" },
  verified: { alert: "alert alert--success", tone: "success", label: "Verified" },
  rejected: { alert: "alert alert--danger", tone: "danger", label: "Rejected" },
  forbidden: {
    alert: "alert alert--neutral",
    tone: "neutral",
    label: "Owner only",
  },
};

/**
 * The agency Payout details (KYC) card, driven by the REAL masked status. A plain (non-async)
 * function component — the caller has already resolved (and non-null-guarded) the KYC read, so
 * this only maps status → appearance. Shows only the masked PAN / bank last-4 the API returns
 * (`••••234F`); the reject reason surfaces verbatim when rejected. Both rows keep their
 * Manage/Add link to the full KYC surface (/agency/referrals) — and SAY so ("Manage in
 * Referrals"): two buttons labelled "Manage" side by side did not tell a payer where either went.
 */
function AgencyKycCard({ kyc }: { kyc: AgencyKyc }) {
  const view = KYC_PRESENTATION[kyc.status];
  const bankAdded = (kyc.bankLast4 ?? "").trim().length > 0;

  const kycBody =
    kyc.status === "verified"
      ? `PAN ${maskLast4(kyc.panLast4)}`
      : kyc.status === "pending"
        ? "Your documents are being reviewed."
        : kyc.status === "rejected"
          ? (kyc.rejectReason ?? "Your details couldn't be verified. Please resubmit.")
          : kyc.status === "forbidden"
            ? "Only your organization's owner can see payouts."
            : "Submit your KYC documents.";

  return (
    <section className="section">
      <div className="section__head">
        <div className="section__text">
          <h2 className="section__title">Payout details (KYC)</h2>
          <p className="section__sub">
            Identity verification and payout banking information for your agency.
          </p>
        </div>
      </div>

      {/* Both rows keep a visible, named action (not an invisible stretched link) to the full
          KYC surface. The status Badge + masked last-4 come straight from the API. */}
      <div className={view.alert}>
        <Icon name="identification-card" className="alert__icon" />
        <div className="alert__text">
          <p className="alert__title">
            KYC &mdash; PAN &amp; Identity{" "}
            <Badge tone={view.tone} upper>
              {view.label}
            </Badge>
          </p>
          <p className="alert__body">{kycBody}</p>
        </div>
        <div className="alert__actions">
          <PortalLink
            className="bb-btn bb-btn--secondary bb-btn--sm"
            href="/agency/referrals"
            pendingLabel="Referrals"
            aria-label="Manage in Referrals — KYC details"
          >
            <Icon name={ACTION_ICON.edit} />
            <span>Manage in Referrals</span>
          </PortalLink>
        </div>
      </div>

      <div className={bankAdded ? "alert alert--success" : "alert"}>
        <Icon name="bank" className="alert__icon" />
        <div className="alert__text">
          <p className="alert__title">
            Bank account{" "}
            {bankAdded ? (
              <Badge tone="success" upper>
                Added
              </Badge>
            ) : (
              <Badge tone="neutral" upper>
                Not set
              </Badge>
            )}
          </p>
          <p className="alert__body">
            {bankAdded ? (
              <span className="bb-mono">{maskLast4(kyc.bankLast4)}</span>
            ) : (
              "Add payout bank details."
            )}
          </p>
        </div>
        <div className="alert__actions">
          <PortalLink
            className="bb-btn bb-btn--secondary bb-btn--sm"
            href="/agency/referrals"
            pendingLabel="Referrals"
            aria-label={
              bankAdded ? "Manage in Referrals — bank details" : "Add in Referrals — bank details"
            }
          >
            <Icon name={bankAdded ? ACTION_ICON.edit : ACTION_ICON.add} />
            <span>{bankAdded ? "Manage in Referrals" : "Add in Referrals"}</span>
          </PortalLink>
        </div>
      </div>
    </section>
  );
}
