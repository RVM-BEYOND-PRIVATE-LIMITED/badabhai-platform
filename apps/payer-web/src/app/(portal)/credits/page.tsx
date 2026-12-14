import { ACTION_ICON, Icon } from "@badabhai/icons";
import { getCompanyProfile, getCreditTopUps, getDashboard } from "../../../lib/payer-api";
import { requirePayer } from "../../../lib/auth";
import { lowBalanceThreshold, offeredCreditPacks } from "../../../lib/pricing-config";
import {
  buildTransactionHistory,
  creditLotSchedule,
  nextCreditExpiry,
} from "../../../lib/credit-history";
import { getLiveCatalog } from "../../../lib/live-catalog";
import { payerServerConfig } from "../../../lib/server-config";
import { formatInr } from "../../../lib/format";
import { opaqueId } from "../../../lib/masking";
import { istDay } from "../../../lib/ist-date";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "../../../lib/support";
import { checkoutModeFor } from "../../../lib/checkout-mode";
import type { CreditTopUp, Dashboard, UnlockHistoryItem } from "../../../lib/contracts";
import { Badge, Card } from "../../../components/ds";
import { PageHeader } from "../../../components/page-header";
import { RetryButton } from "../../../components/retry-button";
import { CreditsPanel } from "./credits-panel";
import { BillingDetailsForm } from "./billing-details-form";
import { BILLING_DETAILS_ANCHOR, BILLING_DETAILS_COPY } from "./billing-details-messages";
import { billingPrefillFrom, type BillingPrefill } from "./billing-details-rules";
import { InvoicesList } from "./invoices-list";
import { getBillingDetails, listDocuments, type BillingDetails, type PayerDocuments } from "../../../lib/invoices";
import { rethrowNavigation } from "../../../lib/navigation-signal";

export const dynamic = "force-dynamic";

/** The Buy Credits section's id — what the out-of-credits notice links to (#2744). */
const PACKS_ANCHOR = "packs";

/** ISO → the IST yyyy-mm-dd for display (PL-K20, P-48); echoes the input on a parse failure. */
const day = istDay;

/**
 * Credit top-up + history (ADR-0019 Phase 1 — MOCK ledger, no real money / XT5) — composed
 * onto the UI-1 page spine (`page-head` / `stat-row` / `section` / `panel--table` / `alert` /
 * `state`). PRESENTATION ONLY: data + config + RBAC + copy semantics are unchanged.
 *
 * Packs are read from the LIVE catalog (D-6: `getLiveCatalog` → GET /payer/pricing/catalog via
 * pricing-config), never hardcoded — an ops price edit shows here without a rebuild. No
 * per-unlock price shows anywhere on the page: not in the description, the balance hero or a
 * tile (#2744). Pack tiles come from the catalogue API ONLY (#2744): on a catalog fetch failure
 * the page renders no packs — an error state with a retry — and never the compile-time default
 * packs. That reverses D-6's fail-open (defaults + a cached-pricing note) for this page only; the
 * balance and the history still render.
 * All ₹ / counts render in mono tabular.
 *
 * MOCK vs REAL vs CLOSED is decided SERVER-SIDE: the API's `checkout` answer (PL-K20, P-16), or
 * `payerServerConfig().paymentsEnableReal` when an older API sends none, passed down as one boolean. The client cannot choose its own mode, and the browser only
 * ever learns the PUBLIC `rzp_*` key id — which arrives on the order response, not from
 * this page and not from any `NEXT_PUBLIC_*` value. Only REAL mode adds copy (the Razorpay
 * lines). There is no "mock" / "staging preview" copy in either mode (owner ruling 2026-10-07,
 * F35: "mock wording is not needing on plans and credit") and no replacement disclaimer.
 *
 * PII-free (ids/amounts only — never a worker name/phone). OPEN TO EVERY PAYER MEMBER (owner
 * ruling 2026-10-07): an Owner AND a Recruiter can view the wallet and buy credits, so the gate is
 * `requirePayer()` (signed in, any org role) — not the org-role gate, which now guards Team only.
 * The API's own owner check on the purchase routes is being lifted to match; until it deploys a
 * Recruiter's purchase may 403, which the actions answer with one neutral line (actions.ts).
 */
export default async function CreditsPage() {
  await requirePayer(); // Signed-in payer, any org role — unauthenticated ⇒ /login.

  // The website's own payment setting. Fail-closed: anything but an explicit "true" is MOCK. Only a
  // fallback now: the API's checkout answer, read with the balance below, decides the mode.
  const websiteReal = payerServerConfig().paymentsEnableReal;
  // Priced at what each pack is charged (#2085 — the catalog's `prices[]`). Only a LIVE read
  // yields packs (#2744): a failed one (`live:false`) is null, never the compile-time defaults.
  const catalog = await getLiveCatalog();
  const packs = catalog.live ? offeredCreditPacks(catalog) : null;
  const threshold = lowBalanceThreshold();

  let dashboard: Dashboard | null = null;
  let error: string | null = null;
  try {
    // The balance + the unlock half of the ledger; this page shows no postings, so it never
    // asks for the company postings list.
    dashboard = await getDashboard({ withPostings: false });
  } catch (e) {
    rethrowNavigation(e);
    error = e instanceof Error ? e.message : String(e);
  }

  // #2749 part 4 — billing details + invoices, each their own read so a tax-service hiccup never
  // blanks the balance or packs. #3178 (P-19): a failed billing read is SAID (with a retry), never
  // a missing panel — a real checkout cannot start without saved billing details.
  let billingDetails: BillingDetails | null = null;
  try {
    billingDetails = await getBillingDetails();
  } catch (err) {
    rethrowNavigation(err);
    billingDetails = null;
  }
  // Nothing saved yet: start the form from the company profile (never ask twice for the GSTIN
  // given at registration). Best effort — a failed read just means an empty form.
  let billingPrefill: BillingPrefill | null = null;
  if (billingDetails && !billingDetails.saved) {
    billingPrefill = billingPrefillFrom(
      await getCompanyProfile().catch((err: unknown) => {
        rethrowNavigation(err);
        return null;
      }),
    );
  }
  let documents: PayerDocuments = { invoices: [], receipts: [] };
  try {
    documents = await listDocuments();
  } catch (err) {
    rethrowNavigation(err);
    documents = { invoices: [], receipts: [] };
  }

  // The mock-ledger top-ups are a SEPARATE concern from the live balance — fetched in their
  // own try/catch so a ledger hiccup never blanks the balance/packs (C2 decoupling).
  let topUps: CreditTopUp[] = [];
  try {
    topUps = await getCreditTopUps();
  } catch (err) {
    rethrowNavigation(err);
    topUps = [];
  }

  // The wallet's REAL open lots (#2749): every expiry below is the server's, never a
  // purchase + 12 months computed here (#2939).
  const lots = dashboard?.credits.lots ?? [];
  const expiry = creditLotSchedule(lots);
  const nextExpiry = nextCreditExpiry(lots);
  const nextExpiryLabel = nextExpiry
    ? `${nextExpiry.credits} credit${nextExpiry.credits === 1 ? "" : "s"} expire on ${new Date(
        nextExpiry.expiresAt,
      ).toLocaleDateString("en-US", {
        month: "short",
        day: "2-digit",
        year: "numeric",
        timeZone: "Asia/Kolkata",
      })}`
    : "No expiry";
  const unlocks: UnlockHistoryItem[] = dashboard?.unlocks ?? [];
  const history = buildTransactionHistory({ unlocks, topUps });
  const balance = dashboard?.credits.balance ?? null;
  const mode = checkoutModeFor(dashboard?.credits.checkout, websiteReal);
  const realPayments = mode === "real";
  // #3223 — while BadaBhai is not GST-registered every pack ships at 0% (`gstRateBps: 0`) and the
  // price is the total. The GST wording drops out; registered mode reads exactly as before.
  const gstOn = !(packs !== null && packs.length > 0 && packs.every((p) => p.gstRateBps === 0));
  // Out of credits outranks "running low" (the dashboard's rule too): one notice, never both. An
  // unread balance (null) is neither.
  const outOfCredits = balance !== null && balance <= 0;
  const lowBalance = balance !== null && balance < threshold;

  // #3178 (P-19) — the billing details sit where the company pays: just above the packs (a
  // one-line summary with Edit once saved). A failed read is an honest error with a retry.
  const billingPanel = billingDetails ? (
    <BillingDetailsForm initial={billingDetails} prefill={billingPrefill} gstCharged={gstOn} />
  ) : (
    <section className="cred-panel anchor-target" id={BILLING_DETAILS_ANCHOR}>
      <div className="cred-panel__head">
        <div>
          <h2 className="cred-panel__title">Billing details</h2>
        </div>
      </div>
      <div className="cred-panel__body">
        <div className="state state--error">
          <span className="state__icon">
            <Icon name="warning-circle" />
          </span>
          <h3 className="state__title">{BILLING_DETAILS_COPY.readFailedTitle}</h3>
          <p className="state__body">{BILLING_DETAILS_COPY.readFailedBody}</p>
          <div className="state__actions">
            <RetryButton />
          </div>
        </div>
      </div>
    </section>
  );

  return (
    <>
      <PageHeader
        title="Credits"
        description={`Your credit balance, the packs on sale, and your recent credit purchases and spends${realPayments ? " — pay securely via Razorpay; credits are added as soon as the payment is confirmed." : "."}`}
        actionsSlot={
          mode === "none" ? undefined : (
            <span className="cred-info">
              <Icon name="info" />
              <span>
                {realPayments
                  ? "Credits are added once the payment is confirmed"
                  : "Credits are added straight away"}
              </span>
            </span>
          )
        }
      />

      {outOfCredits ? (
        <div className="alert alert--danger">
          <Icon name="warning-octagon" className="alert__icon" />
          <div className="alert__text">
            <p className="alert__title">You are out of unlock credits</p>
            <p className="alert__body">
              Applicants stay masked until you buy credits. Existing unlocks are unaffected.
            </p>
          </div>
          <div className="alert__actions">
            {/* Same-page link to the packs below (#2744 item 6). */}
            <a className="bb-btn bb-btn--secondary bb-btn--sm" href={`#${PACKS_ANCHOR}`}>
              <Icon name={ACTION_ICON.credits} />
              <span>Buy credits</span>
            </a>
          </div>
        </div>
      ) : lowBalance ? (
        <div className="alert alert--warning">
          <Icon name="warning" className="alert__icon" />
          <div className="alert__text">
            <p className="alert__title">Running low</p>
            <p className="alert__body">
              You&rsquo;re running low — <span className="bb-mono">{balance}</span> credit
              {balance === 1 ? "" : "s"} left. Buy credits below to keep unlocking applicants. We
              nudge below {threshold} credits — this is your own balance, never a signal about any
              applicant.
            </p>
          </div>
        </div>
      ) : null}

      {error ? (
        <Card>
          <div className="state state--error">
            <span className="state__icon">
              <Icon name="warning-circle" />
            </span>
            <h2 className="state__title">Service unavailable</h2>
            <p className="state__body">
              We couldn&rsquo;t load your balance right now. Nothing has changed — please retry.
            </p>
            <div className="state__actions">
              <RetryButton />
            </div>
          </div>
        </Card>
      ) : dashboard ? (
        <>
          <section className="cred-hero">
            <span className="cred-hero__icon">
              <Icon name={ACTION_ICON.credits} />
            </span>
            <div className="cred-hero__body">
              <p className="cred-hero__label">
                CURRENT CREDIT BALANCE <span className="cred-dot" aria-hidden="true" />
              </p>
              <p className="cred-hero__value">
                <span className="cred-hero__num bb-mono">{dashboard.credits.balance}</span>
                <span className="cred-hero__unit">available unlocks</span>
              </p>
            </div>
            {/* The balance only. No per-unlock value or rate (#2744). The expiry is the
                wallet's real earliest `expires_at` (#2939), never a computed term. */}
            <div className="cred-hero__stats">
              <div>
                <span>NEXT EXPIRY</span>
                <strong>{nextExpiryLabel}</strong>
              </div>
            </div>
          </section>

          {billingPanel}

          {/* `anchor-target`: the notice's link lands this below the sticky header. */}
          <section className="cred-buy anchor-target" id={PACKS_ANCHOR}>
            <div className="cred-buy__head">
              <div>
                <h2 className="cred-section__title">Buy Credits</h2>
                <p className="cred-section__sub">
                  {realPayments
                    ? gstOn
                      ? "Pick a pack. Prices are before GST; you pay the total shown with GST. The credits are added to the balance above once the payment is confirmed, and can be spent on any contact unlock."
                      : "Pick a pack. The price shown is the total you pay. The credits are added to the balance above once the payment is confirmed, and can be spent on any contact unlock."
                    : "Pick a pack — the credits are added to the balance above and can be spent on any contact unlock."}
                </p>
              </div>
            </div>
            {mode === "none" ? (
              <div className="state">
                <span className="state__icon">
                  <Icon name={ACTION_ICON.credits} />
                </span>
                <h3 className="state__title">Buying credits isn&rsquo;t open for your company yet</h3>
                <p className="state__body">
                  Your balance and your unlocks are unaffected. If you need credits now, write to{" "}
                  <a className="cred-link" href={SUPPORT_MAILTO}>
                    {SUPPORT_EMAIL}
                  </a>
                  .
                </p>
              </div>
            ) : packs !== null ? (
              <CreditsPanel packs={packs} real={realPayments} balance={dashboard.credits.balance} />
            ) : (
              <div className="state state--error">
                <span className="state__icon">
                  <Icon name="warning-circle" />
                </span>
                <h3 className="state__title">Packs unavailable</h3>
                <p className="state__body">
                  We couldn&rsquo;t load the packs on sale right now. Your balance is unaffected —
                  please retry.
                </p>
                <div className="state__actions">
                  <RetryButton />
                </div>
              </div>
            )}
          </section>
        </>
      ) : null}

      {/* With no balance there are no packs: the billing details still show, after the error. */}
      {dashboard ? null : billingPanel}
      <InvoicesList invoices={documents.invoices} receipts={documents.receipts} />

      <section className="cred-panel">
        <div className="cred-panel__head">
          <div>
            <h2 className="cred-panel__title">Credit Movement &amp; History</h2>
            <p className="cred-panel__sub">Your purchases and candidate unlock spends</p>
          </div>
        </div>
        <div className="cred-panel__body">
          {history.length > 0 ? (
            <div className="tablewrap" tabIndex={0} role="region" aria-label="Credit history">
              <table className="table table--nowrap">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Type</th>
                    <th className="num">Credits</th>
                    <th className="num">Amount</th>
                    <th>Ref</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((t) => (
                    <tr key={t.id}>
                      <td className="mono">{day(t.at)}</td>
                      <td>
                        {t.kind === "topup" ? (
                          <Badge tone="success">Purchase</Badge>
                        ) : (
                          <Badge tone="neutral">Unlock</Badge>
                        )}
                      </td>
                      <td className="num">{t.credits > 0 ? `+${t.credits}` : t.credits}</td>
                      <td className="num">
                        {t.kind === "topup" && t.priceInr !== undefined
                          ? formatInr(t.priceInr)
                          : "—"}
                      </td>
                      <td className="mono">{opaqueId(t.id)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : error ? (
            <div className="state state--error">
              <span className="state__icon">
                <Icon name="warning-circle" />
              </span>
              <h3 className="state__title">History unavailable</h3>
              <p className="state__body">
                We couldn&rsquo;t load your credit movements right now. Nothing has changed —
                please retry.
              </p>
              <div className="state__actions">
                <RetryButton />
              </div>
            </div>
          ) : (
            <div className="cred-empty">
              <span className="cred-empty__icon">
                <Icon name="receipt" />
              </span>
              <h3 className="cred-empty__title">No recent credit movements</h3>
              <p className="cred-empty__body">
                Credit purchases and unlocked applicant contact details will be logged securely
                here.
              </p>
            </div>
          )}
        </div>
        <div className="cred-panel__foot">
          <span>All candidate identities protected</span>
          <span className="cred-panel__footend">
            <Icon name={ACTION_ICON.calendar} /> Dates in India time
          </span>
        </div>
      </section>

      <section className="cred-panel">
        <div className="cred-panel__head">
          <div>
            <h2 className="cred-panel__title">Credit Expiry &amp; Policy</h2>
            <p className="cred-panel__sub">
              Each credit lot keeps its own expiry, oldest credits used first
            </p>
          </div>
          <span className="cred-pill">
            <Icon name="hourglass" /> Oldest credits used first
          </span>
        </div>
        <div className="cred-panel__body">
          {expiry.length > 0 ? (
            <div className="tablewrap" tabIndex={0} role="region" aria-label="Credit expiry">
              <table className="table table--nowrap">
                <thead>
                  <tr>
                    <th className="num">Credits</th>
                    <th>Source</th>
                    <th>Expires</th>
                  </tr>
                </thead>
                <tbody>
                  {expiry.map((e) => (
                    <tr key={e.key}>
                      <td className="num">{e.credits}</td>
                      <td>{e.sourceLabel}</td>
                      <td className="mono">{e.expiresAt ? day(e.expiresAt) : "No expiry"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="cred-empty">
              <span className="cred-empty__icon cred-empty__icon--green">
                <Icon name="hourglass" />
              </span>
              <h3 className="cred-empty__title">No credits expiring</h3>
              <p className="cred-empty__body">
                No open credit lot has an expiry date. Every expiry shown here comes from your
                wallet — we never invent one.
              </p>
            </div>
          )}
        </div>
        <div className="cred-panel__foot">
          <span>Expiry set per credit lot</span>
          <span className="cred-panel__footend">
            <Icon name="hourglass" /> Unused credits expire on these dates
          </span>
        </div>
      </section>

      {realPayments ? (
        <div className="alert alert--info">
          <Icon name="shield-check" className="alert__icon" />
          <div className="alert__text">
            <p className="alert__title">Payments by Razorpay.</p>
            <p className="alert__body">
              Card and UPI details are entered on Razorpay&rsquo;s secure form — BadaBhai never sees
              or stores them. Credits are added once the payment is confirmed.
            </p>
          </div>
        </div>
      ) : null}
    </>
  );

}
