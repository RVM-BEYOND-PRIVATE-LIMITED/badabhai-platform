import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { getRazorpayCredentials, type ServerConfig } from "@badabhai/config";
import {
  isSampleWorkerId,
  UNLOCK_WINDOW_DAYS,
  type Database,
  type ExpiredCreditLot,
  type PackReturnResult,
  type PaymentOrder,
  type UnlockDenyReason,
  type UnlockRouting,
  type RoutingChannel,
} from "@badabhai/db";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { PayloadInputOf } from "@badabhai/event-schema";
import type {
  PayerCheckoutMode,
  PayerCreditOrderStatusResponse,
  PayerCreditsResponse,
  PaymentOrderOrigin,
} from "@badabhai/types";
import {
  normalizeTradeLevelKey,
  priceTierForTradeRows,
} from "@badabhai/taxonomy";
import type { RequestContext } from "../common/request-context";
import { SERVER_CONFIG } from "../config/config.module";
import { EventsService } from "../events/events.service";
import { ConsentRepository } from "../consent/consent.repository";
import { WorkersRepository } from "../workers/workers.repository";
import { PiiCryptoService } from "../common/pii-crypto.service";
import {
  InstituteOpenGate,
  type InstituteOpener,
} from "../campus-link/institute-open-gate.service";
import { MatchConfigService } from "../match/match-config.service";
import { PayersRepository } from "../payers/payers.repository";
import { isBarredPayerStatus } from "../payers/payer-barred-status";
import type { JobRefPolicy } from "../payers/job-ref-policy";
import { PayerTenantScopeService } from "../payers/payer-tenant-scope.service";
import type { PayerTenantScope, TenantKey } from "../payers/payer-tenant-scope";
import {
  PAYER_VISIBLE_STORED_STATUSES,
  toPayerUnlocks,
  type PayerUnlockProjection,
} from "./payer-unlock-view";
import {
  RAZORPAY_PROVIDER,
  UnlocksRepository,
  type Tx,
  type UnlockProjection,
  type CreditLedgerItem,
} from "./unlocks.repository";
import { PaymentGateway, type RealOrderHandoff, type SettleResult } from "./payment-gateway";
import { creditsExpiredEvent } from "./credits-expired-event";
import type { CapturedAmount, CaptureMismatch } from "./capture-amount";
import { verifyCheckoutSignature } from "./razorpay-signature";
import { assertExpectedPrice } from "../pricing/charge-price";
import {
  RAZORPAY_CAPTURE_EVENTS,
  RAZORPAY_FAILURE_EVENTS,
  type RazorpayPaymentEvent,
} from "./razorpay-webhook.dto";
import { REFERRAL_BONUS_QUEUE, type ReferralBonusJobData } from "../queue/queue.constants";
import {
  neutralUnavailable,
  type NeutralUnavailableResponse,
  type UnlockGrantedResponse,
  type ContactRevealedResponse,
  type ContactReadResponse,
  type DailyLimitReachedResponse,
  type InsufficientCreditsResponse,
  type WorkerUnavailableThisWeekResponse,
  type ContactQuotesResponse,
} from "./unlock-response";
import { FeatureRolloutService } from "../feature-rollout/feature-rollout.service";
import {
  isOpenGrant,
  needsOpenForGoodDate,
  OPEN_FOR_GOOD_UNTIL,
  openUntilOf,
} from "./open-grant";
import { contactCost } from "@badabhai/pricing";
import { CreditRulesService } from "../credit-rules/credit-rules.service";
import { contactCostFactsOf } from "./contact-cost-facts";
import { RvmWaiversRepository, type WaiverMatch } from "../rvm-waivers/rvm-waivers.repository";
import { onBriefNotice } from "./brief-notice";
import { InvoiceIssuer } from "../invoices/invoice-issuer.service";
import { InvoiceDocumentsService } from "../invoices/invoice-documents.service";
import { CreditPurchaseReceiptMailer } from "../invoices/credit-purchase-receipt.mailer";
import { isReceiptOrder } from "../pricing/seller-gst";
import { PaymentAlertMailer } from "../payment-reconcile/payment-alert.mailer";
import { ADMIN_ACTION_CODES } from "../admin/admin-action-codes";
import {
  adminSettleRefused,
  alreadyPaidView,
  checkPaymentForSettle,
  type AdminSettleView,
} from "./admin-settle";
import type { FetchedPayment } from "./razorpay.client";
import {
  creditGrantPilotListUnavailable,
  creditGrantRefused,
  creditGrantRefusedRealPaymentsLive,
} from "./credit-grant-refused";
import { appliedToTenantStatement, searchExitRefuses } from "../search-exit/search-exit-gate";
import type { CreditRules } from "@badabhai/pricing";

/** The disclosure consent purpose this gate keys on (DISTINCT from profiling). */
const EMPLOYER_SHARING = "employer_sharing";
/**
 * The ninth consent purpose, minted for messaging (E0 §A ruling, 2026-09-07). The relay's
 * use-time ladder requires BOTH this and `EMPLOYER_SHARING` on the latest consent row —
 * disclosing a routed contact does not authorise messaging over it.
 */
const EMPLOYER_MESSAGING = "employer_messaging";

/** Either the one distinguishable success, or the byte-identical neutral body (F-3). */
type UnlockOutcome =
  | UnlockGrantedResponse
  | NeutralUnavailableResponse
  // #2750 (ADR-0066) — only for a company under the credit rules.
  | InsufficientCreditsResponse
  | WorkerUnavailableThisWeekResponse
  | DailyLimitReachedResponse;
type RevealOutcome = ContactRevealedResponse | NeutralUnavailableResponse;

/**
 * What a successful relay resolution yields: the unlock the handle names and the worker
 * on the other side. NEVER put this on the wire — the payer receives the neutral body or
 * nothing; the ids stay server-side (E0 item 1: "do NOT return a worker_id").
 */
export interface RelayResolution {
  readonly unlockId: string;
  readonly workerId: string;
}

/**
 * A deferred event emission: a zero-arg thunk that closes over already-computed,
 * PII-FREE values (ids/enums/counts only) and calls `this.events.emit(...)`. We
 * collect these INSIDE the locked transaction but FIRE them only AFTER the
 * transaction commits — see {@link UnlockService} class doc (deadlock fix).
 */
type DeferredEmit = () => Promise<void>;

/** India has no daylight saving: IST is UTC+05:30 all year. */
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** #2750 item 6 — the start of `now`'s IST calendar day, as an instant (the agency limit's day). */
export function istDayStart(now: Date): Date {
  return new Date(Math.floor((now.getTime() + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS);
}

/**
 * #2750 — what the open's debit did: the lots it took from, and the balance after. A waived open
 * (#2750 item 5) debits nothing: no takes, and `balanceAfter` null (the balance was not touched,
 * so it can never be the `>0 → 0` transition the conversion signal fires on).
 */
type PricedDebit =
  | {
      ok: true;
      balanceAfter: number | null;
      takes: readonly { lotId: string; credits: number }[];
      expiredLots: readonly ExpiredCreditLot[];
    }
  | { ok: false };

/** #1899 — the job context an unlock may store, or a refusal (the reference is not the payer's). */
/**
 * `jobContext` is the `jobs` id (or null) every row AND event carries. `jobPostingId` (#2033)
 * is the owned company posting, ROW-ONLY — it is never put on an event (event schemas are
 * never mutated). At most one of the two is non-null.
 */
type JobContextResolution =
  | { ok: true; jobContext: string | null; jobPostingId: string | null }
  | { ok: false };

/** What a transaction step returns: the HTTP body + the events to emit post-commit. */
interface TxResult<R> {
  response: R;
  events: DeferredEmit[];
}

/**
 * ADR-0053 §7 — who a tenant business event names. The envelope `actor.actor_id` is the login
 * that ACTED; every payload payer reference (`payer_id`, `viewer_payer_id`) is the TENANT key —
 * the wallet, and the `payer_id` of the row the event describes. In mode `off` the two are the
 * same session payer, so every event is byte-identical to before. No event schema changes: only
 * which id fills which existing field.
 */
interface EventParty {
  /** `actor.actor_id` — the acting login. */
  readonly actorId: string;
  /** Every payload payer reference — the tenant key. */
  readonly payerId: string;
}

/** The party of a request the tenant resolver scoped. */
function partyOf(scope: PayerTenantScope): EventParty {
  return { actorId: scope.actorPayerId, payerId: scope.tenantKey };
}

/**
 * The party when no payer login acted on the tenant's behalf — the ops reveal route and the
 * Razorpay webhook. The row's (or the order's) own `payer_id` is both, exactly as before.
 */
function rowOwnerParty(rowPayerId: string): EventParty {
  return { actorId: rowPayerId, payerId: rowPayerId };
}

/** The daily open limit in force for one company, and the rule that set it (DV-04, #2750 item 6). */
interface DailyOpenLimit {
  readonly max: number;
  readonly rule: "company" | "agency";
}

/** `PAYER_DAILY_OPEN_MAX`'s schema default (packages/config), for a config built without it. */
const DEFAULT_PAYER_DAILY_OPEN_MAX = 40;

/**
 * UnlockService — the SINGLE fail-closed disclosure chokepoint (ADR-0010 §D4; the
 * {@link UnlockGuardService} of the contract). It is the ONLY writer of `unlocks` /
 * `unlock_routing` and the ONLY resolver of routing tokens (structural F-2/F-5/T5-b:
 * no other module imports {@link UnlocksRepository}). The raw phone is read here at
 * EXACTLY ONE step (reveal), transiently, and is NEVER returned, evented, logged, or
 * stored (F-5, CLAUDE.md invariant 2).
 *
 * FAIL-CLOSED ORDERING for POST /unlocks (every gate denies + discloses nothing on
 * failure):
 *   [F-1] credit precondition (worker-state INDEPENDENT) FIRST — a zero-credit payer
 *         gets the SAME neutral body regardless of any worker's state (closes the
 *         payment_required consent oracle, BC-1).
 *   [1]   employer_sharing CONSENT gate (fail closed; no/revoked → neutral). An actively linked
 *         institute student is judged by {@link InstituteOpenGate} instead (#2752): only a company
 *         he applied to, with his RVM consent re-confirmed, passes; the deny is the same neutral.
 *   [1b]  ADR-0031 pending-deletion FREEZE (ruling (b)): a worker inside the deletion
 *         grace window is denied like [1] (same neutral body; re-checked in-tx).
 *   [2]   worker CAPS — atomic check-and-write under an advisory lock on worker_id
 *         (F-2: N concurrent requests can never exceed the cap). caps precede payment.
 *   [3]   PAYMENT/credit debit + [4] GRANT in ONE transaction (F-6: both-or-neither,
 *         idempotent, balance never negative).
 *
 * Every state change emits a validated PII-FREE event (invariant 1). NO LLM anywhere.
 *
 * CONCURRENCY / DEADLOCK FIX (F-2 e2e): the DB state changes run inside
 * {@link UnlocksRepository.withTransaction}, which holds a per-worker
 * `pg_advisory_xact_lock` AND one postgres-js pool connection (pool max=10). Event
 * emission, however, uses the GLOBAL db pool (a SEPARATE connection), not `tx`. If
 * we emitted WHILE the locked transaction were held, N concurrent same-worker
 * requests would each hold a connection + queue on the advisory lock, and the
 * lock-holder would need an (N+1)th connection to emit — exhausting the pool and
 * deadlocking until timeout. So the transaction NEVER emits: it returns a list of
 * deferred, PII-free emit thunks ({@link DeferredEmit}), and we fire them ONLY
 * AFTER the tx commits (connection + advisory lock released). This bounds each
 * request to ONE pool connection while it holds the lock.
 *
 * POST-COMMIT TRADE-OFF: because emission moves after COMMIT, an emit that fails
 * cannot roll back the (already-committed) state. The committed DB state is the
 * source of truth; the event is the audit record. On emit failure we LOG (id +
 * event class, NO PII) and STILL return the committed result. This is the accepted
 * trade-off — the alternative (emit-in-tx) reintroduces the pool-vs-lock deadlock.
 *
 * ONE EXCEPTION (#2749): `payer.credits_expired` is written ON `tx`. `EventsService.emit({ tx })`
 * builds and validates the event in memory and inserts it on the executor it is handed, so it
 * takes no second connection and the pool-vs-lock deadlock above cannot arise; in exchange the
 * event commits or rolls back with the expiry it records, so a committed expiry can never lose it.
 *
 * ORG TENANCY (ADR-0053, PAY-DB-01). Every public entry point that names a payer resolves the
 * tenant ONCE through {@link PayerTenantScopeService} — the payer-session routes and the ops
 * routes alike (§5.2 rules 1 and 4) — and passes the branded `tenantKey` down. Unlocks, the
 * wallet (`payer_credits`), the ledger and payment orders are keyed by it; the acting login
 * stays on every event envelope (§7). In mode `off` the key is the caller itself (identical to
 * before); in `on` it is the acting org's anchor, so a team shares ONE wallet (O-1) — the
 * anchor's existing row, so no money moves — and a member's personal pre-team wallet stays
 * theirs and out of view (O-2). Rate limits and the `Idempotency-Key` seam stay per login.
 */
@Injectable()
export class UnlockService {
  private readonly logger = new Logger(UnlockService.name);

  constructor(
    private readonly repo: UnlocksRepository,
    private readonly consents: ConsentRepository,
    private readonly workers: WorkersRepository,
    private readonly pii: PiiCryptoService,
    private readonly payments: PaymentGateway,
    private readonly events: EventsService,
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    // §X.6 — leg 2 of the activation-bonus rule completes here. Injected as a QUEUE, not as
    // ReferralBonusService, so this module gains no dependency on `referrals`.
    @InjectQueue(REFERRAL_BONUS_QUEUE)
    private readonly referralBonusQueue: Queue<ReferralBonusJobData>,
    // ADR-0036 §7 — the free-tier grant size, for the credits_exhausted signal + the
    // signup grant. MatchModule is @Global, so no new import edge on UnlocksModule.
    private readonly matchConfig: MatchConfigService,
    // ADR-0037 Decision 6 — the lifecycle read behind the suspended-capture alert. Reuses
    // the narrow {role, status} projection the payer guard uses, NOT `findById` (which
    // returns the encrypted-PII row).
    private readonly payers: PayersRepository,
    // ADR-0053 — the ONE tenant resolver (exported by PayersModule, already imported above).
    private readonly tenancy: PayerTenantScopeService,
    // #2752 — the institute rule for a linked student (CampusLinkModule, one-way edge).
    private readonly instituteGate: InstituteOpenGate,
    // #2747 — the `contact_rules` switch (open for good, the contact read). Optional only so the
    // hand-built unit instances keep compiling; absent reads as off. Nest always injects it.
    @Optional() private readonly rollout?: FeatureRolloutService,
    // #2750 — the credit rules' numbers (what a contact costs). Optional for the same reason as
    // `rollout`; absent, no company is under the credit rules. Nest always injects it.
    @Optional() private readonly creditRules?: CreditRulesService,
    // #2750 item 5 — the placement team's waivers (which waiver frees a worker, and its use).
    // Optional for the same reason; absent, no open is waived. Nest always injects it.
    @Optional() private readonly waivers?: RvmWaiversRepository,
    // #2749 part 4 — the GST invoice issued in the settle's transaction, and its PDF rendered after
    // commit. Optional for the same reason as `rollout`; absent, a settle issues no invoice. Nest
    // always injects them.
    @Optional() private readonly invoiceIssuer?: InvoiceIssuer,
    @Optional() private readonly invoiceDocuments?: InvoiceDocumentsService,
    // #3170 — the receipt email after a credit pack is granted. Optional for the same reason as
    // `rollout`; absent, no receipt is sent. Nest always injects it.
    @Optional() private readonly receiptMailer?: CreditPurchaseReceiptMailer,
    // Play launch PL-K21 (P-44) — the email to a person when a capture of the wrong amount holds an
    // order. Optional for the same reason as `rollout`; absent, no email (the event still records
    // the hold). Nest always injects it.
    @Optional() private readonly paymentAlerts?: PaymentAlertMailer,
  ) {}

  /**
   * #2747 — is `contact_rules` on for this company? Off when the rollout service is absent; a
   * pilot-list read error is `unavailable` (the unlock path refuses rather than charge a pilot
   * company again for a contact it holds), and off everywhere else: the old window, never a wider
   * opening.
   */
  private async contactRulesState(tenant: TenantKey): Promise<"on" | "off" | "unavailable"> {
    if (this.rollout === undefined) return "off";
    return this.rollout.stateFor("contact_rules", tenant);
  }

  private async contactRulesOn(tenant: TenantKey): Promise<boolean> {
    return (await this.contactRulesState(tenant)) === "on";
  }

  /**
   * #2750 — is this company under the credit rules (the `credit_rules` switch)? Off when either
   * service is absent. A pilot list that cannot be read is `unavailable`: the open REFUSES (one
   * neutral body, nothing written) rather than guess between one credit and the rules' price.
   */
  private async creditRulesState(tenant: TenantKey): Promise<"on" | "off" | "unavailable"> {
    if (this.rollout === undefined || this.creditRules === undefined) return "off";
    return this.rollout.stateFor("credit_rules", tenant);
  }

  /**
   * #2750 item 2 — what opening this worker costs THIS company under the credit rules: the one
   * cost rule (`contactCost`) on the facts on his card. The same function prices the quote, so the
   * number on the button is the number debited. A NEW grant is priced (`forOpen`): a contact the
   * company already holds is answered free inside the transaction, before any debit.
   *
   * A global-pool read, so it runs BEFORE the advisory-locked transaction (the deadlock rule).
   */
  private async priceOpen(
    tenant: TenantKey,
    workerId: string,
    rules: CreditRules,
  ): Promise<{ credits: number; waiverId: string | null }> {
    const facts = await this.repo.readContactCostFacts(tenant, [workerId]);
    const waiver = (await this.waiversFor(tenant, [workerId])).get(workerId) ?? null;
    const tracked = await this.managedHiringTracked(tenant, [workerId]);
    const row = facts.get(workerId)!;
    const cost = contactCost(
      rules,
      contactCostFactsOf(row, {
        forOpen: true,
        waived: waiver !== null,
        managedHiring: tracked.has(workerId),
      }),
    );
    this.logger.log(
      `unlock price worker=${workerId} credits=${cost.credits} basis=${cost.basis} tenant=${tenant}`,
    );
    // #2750 item 5 — the waiver is recorded as used only when it is what made the open free.
    return { credits: cost.credits, waiverId: cost.basis === "waived" ? waiver!.waiverId : null };
  }

  /**
   * #2751 item 11 — which of these workers are on this company's PAID Managed Hiring trackers (the
   * contact is part of the fee). Read only while the `managed_hiring` switch is on for the company,
   * so nothing names the tables before their migration; off, or a pilot list that cannot be read,
   * is none (he costs what the rule says without the order, never less on a guess).
   */
  private async managedHiringTracked(
    tenant: TenantKey,
    workerIds: readonly string[],
  ): Promise<Set<string>> {
    if (this.rollout === undefined || workerIds.length === 0) return new Set();
    const state = await this.rollout.stateFor("managed_hiring", tenant);
    if (state === "unavailable") {
      this.logger.warn(
        `managed hiring pilot list unreadable; tracker exemption skipped tenant=${tenant}`,
      );
      return new Set();
    }
    if (state !== "on") return new Set();
    return this.repo.findManagedHiringTracked(tenant, workerIds);
  }

  /** #2750 item 5 — which waiver frees each worker for this company (none without the reader). */
  private async waiversFor(
    tenant: TenantKey,
    workerIds: readonly string[],
  ): Promise<Map<string, WaiverMatch>> {
    return this.waivers ? this.waivers.waiversFor(tenant, workerIds) : new Map();
  }

  // ===========================================================================
  // #2749 item 10 — WHICH CREDIT-PURCHASE ROUTE IS OPEN FOR A COMPANY (ADR-0065)
  // ===========================================================================

  /**
   * Do the new money rules (`credit_checkout`) apply to the company `payerId` acts for? LAZY:
   * `off` and `on` answer without resolving the tenant (no membership read, no shadow line), so
   * with the switch `off` every credit route reads exactly what it read before it existed. Only
   * `pilot` resolves the tenant key (the same resolver the purchase then uses) and reads the list.
   * An absent rollout service (a hand-built unit instance) reads as off.
   */
  private creditCheckoutState(payerId: string): Promise<"on" | "off" | "unavailable"> {
    return this.creditCheckoutStateIn(() => this.tenancy.resolve(payerId));
  }

  /** {@link creditCheckoutState} for a caller that already resolved (or will lazily resolve) the scope. */
  private creditCheckoutStateIn(
    resolveScope: () => Promise<Pick<PayerTenantScope, "tenantKey">>,
  ): Promise<"on" | "off" | "unavailable"> {
    if (this.rollout === undefined) return Promise.resolve("off");
    return this.rollout.stateForPayer("credit_checkout", resolveScope);
  }

  /**
   * Play launch PL-K21 (P-07) — may this company BUY credits with real money? Only while the
   * contact rules (`contact_rules`, #2747) apply to it as well: with them off a paid open shows no
   * number to dial or message, so a sale would take money for nothing usable. LAZY like
   * {@link creditCheckoutStateIn}: `off` and `on` answer without resolving the tenant. A pilot list
   * that cannot be read closes the sale (no order, no money). An absent rollout service reads as off.
   * Asked only on the REAL side: the free mock packs and the ops grant move no money.
   */
  private async contactRulesOnForSale(
    resolveScope: () => Promise<Pick<PayerTenantScope, "tenantKey">>,
  ): Promise<boolean> {
    if (this.rollout === undefined) return false;
    return (await this.rollout.stateForPayer("contact_rules", resolveScope)) === "on";
  }

  /**
   * `POST /payer/credits`, the free mock packs (hardening 1): open only while real payments are
   * off AND the new rules do not apply to the company, so a company's free packs stop the moment
   * the rules start for it, not only when the global switch flips. A pilot list that cannot be
   * read closes it too: the company might be a pilot one.
   *
   * PL-K24 (P-01): `FREE_CREDIT_PACKS_OFF` closes them for every company, without reading the
   * rollout (production defaults it on).
   */
  async isMockPackPurchaseOpen(payerId: string): Promise<boolean> {
    if (this.realPaymentsLive || this.freeCreditPacksOff) return false;
    return (await this.creditCheckoutState(payerId)) === "off";
  }

  /** PL-K24 (P-01) — the free credit packs are closed for every company (`FREE_CREDIT_PACKS_OFF`). */
  private get freeCreditPacksOff(): boolean {
    return this.config?.FREE_CREDIT_PACKS_OFF === true;
  }

  /**
   * `POST /payer/credits/order`, a NEW real order: open only while real payments are live AND the
   * new rules apply to the company. A pilot list that cannot be read closes it (no order, no
   * money). Settling an order that exists is not gated here: `/verify` needs only real payments
   * live (the signature and the tenant ownership bind it to its buyer), and the webhook needs the
   * Razorpay webhook secret, which is configured only while real payments are live. So taking a
   * company out of the rollout stops its new orders and still settles the ones it already paid.
   *
   * PL-K21 (P-07): the contact rules must be on for the company too ({@link contactRulesOnForSale}).
   * Both questions share ONE lazy resolution, so two `pilot` switches still resolve the tenant once.
   */
  async isRealCheckoutOpen(payerId: string): Promise<boolean> {
    if (!this.realPaymentsLive) return false;
    let scope: Promise<PayerTenantScope> | undefined;
    const resolveScope = () => (scope ??= this.tenancy.resolve(payerId));
    if ((await this.creditCheckoutStateIn(resolveScope)) !== "on") return false;
    return this.contactRulesOnForSale(resolveScope);
  }

  /**
   * The ops grant `POST /payers/:payerId/credits` (InternalServiceGuard, hardening 2), the same
   * mock pack grant as before only while BOTH hold:
   *  - real payments are off. Once money is real the shared-token route hands out no free pack to
   *    anyone: a 409 `reason: real_payments_live`, without reading the rollout;
   *  - the new rules do not apply to the company. Otherwise a 409 `reason: credit_checkout_rollout`:
   *    its credits come from a real purchase or, from #2750, the capped goodwill path.
   * A pilot list that cannot be read is a 503 and grants nothing.
   */
  async grantPackForOps(
    payerId: string,
    packCode: string,
    ctx: RequestContext,
  ): Promise<{ payer_id: string; balance: number; credits: number; pack_code: string } | null> {
    if (this.realPaymentsLive) throw creditGrantRefusedRealPaymentsLive();
    const state = await this.creditCheckoutState(payerId);
    if (state === "on") throw creditGrantRefused();
    if (state === "unavailable") throw creditGrantPilotListUnavailable();
    return this.purchaseCredits(payerId, packCode, ctx);
  }

  /**
   * How the company can buy credits now (`GET /payer/credits`'s `checkout`), from the SAME gates
   * the purchase routes apply, for a scope the caller already resolved: `real` when the real
   * checkout is open for it, `free` when the mock packs are, `none` otherwise (a company outside
   * the pilot while money is real, a company whose contact rules are off (PL-K21, P-07), or a
   * pilot list that could not be read). PL-K24 (P-01): never `free` while `FREE_CREDIT_PACKS_OFF`
   * is on, the same as {@link isMockPackPurchaseOpen}.
   */
  private async checkoutModeIn(
    scope: Pick<PayerTenantScope, "tenantKey">,
  ): Promise<PayerCheckoutMode> {
    if (!this.realPaymentsLive && this.freeCreditPacksOff) return "none";
    const state = await this.creditCheckoutStateIn(async () => scope);
    if (this.realPaymentsLive) {
      if (state !== "on") return "none";
      return (await this.contactRulesOnForSale(async () => scope)) ? "real" : "none";
    }
    return state === "off" ? "free" : "none";
  }

  // ===========================================================================
  // POST /unlocks  —  request an unlock (F-1 → [4])
  // ===========================================================================
  async requestUnlock(
    input: { payerId: string; workerId: string; jobId: string | null },
    ctx: RequestContext,
    jobRefPolicy: JobRefPolicy = "normalise",
  ): Promise<UnlockOutcome> {
    const { workerId } = input;
    const _r21_start = Date.now();
    try {

    // ADR-0053 — resolve the tenant ONCE, at the entry point, for the payer-session route and
    // the ops route alike (§5.2 rules 1 and 4). `input.payerId` is the ACTING login; every
    // tenant row below — the unlock, the wallet debit, the ledger line — is keyed by `tenant`,
    // and every event names the actor on its envelope and the tenant in its payload (§7). In
    // `off` tenant === actor. In `on` a refusal is the resolver's one neutral 403, raised
    // before anything is read, written or emitted (it depends only on the CALLER's own
    // memberships, never on the worker, so it is no worker-state oracle).
    const scope = await this.tenancy.resolve(input.payerId);
    const tenant = scope.tenantKey;
    const party = partyOf(scope);
    // #2747 (ADR-0064 §3.4) — read ONCE per request. With it on (and the brief's rules applying to
    // this worker, below), a held contact is re-opened free whatever its date and a new grant is
    // stored open for good. A pilot list that cannot be read is "unavailable": the request goes on
    // as if off, EXCEPT that a re-grant over a contact the company already holds is refused (below)
    // — reading a pilot company as "off" there would debit it again. First opens are unaffected.
    const contactRules = await this.contactRulesState(tenant);
    // #2750 — the credit rules, read ONCE per request. `unavailable` (a pilot list that cannot be
    // read) refuses: charging one credit or the rules' price on a guess are both wrong. The
    // refusal depends only on the caller's own pilot place, never on the worker.
    const creditRules = await this.creditRulesState(tenant);
    if (creditRules === "unavailable") {
      this.logger.warn(`unlock refused: credit_rules pilot list unreadable for tenant=${tenant}`);
      return neutralUnavailable();
    }

    // #1903 — normalise the caller's job context ONCE, before anything is written or
    // emitted: every row and event below carries `jobContext`, never the raw input. It is
    // resolved here, BEFORE the advisory lock, because it is a global-pool read (the
    // deadlock rule above the consent read below). See resolveJobContext.
    // #1899 — on the payer-session route a reference the TENANT does not own is REFUSED here
    // with the one neutral body: no event, no deny row, no debit (and still latency-padded).
    const resolved = await this.resolveJobContext(input.jobId, tenant, jobRefPolicy);
    if (!resolved.ok) {
      // Ops visibility only (ids, no PII): repeated hits from one payer are tenant probing.
      this.logger.warn(`unlock refused: job ref not owned by payer=${scope.actorPayerId}`);
      return neutralUnavailable();
    }
    const { jobContext, jobPostingId } = resolved;

    // Audit the attempt at entry (PII-free). We do NOT yet have an unlock_id, so this
    // is keyed on (payer, worker) so a retry is one logical request in the spine. The
    // *granted* row id (if any) is carried by unlock.granted below.
    await this.emitRequested(party, workerId, jobContext, ctx);

    // ---- [F-1] worker-state-INDEPENDENT credit precondition (BC-1) -----------
    // Checked BEFORE consent/caps/worker existence. A zero-balance payer can never
    // distinguish a consented-uncapped worker from a non-consented/unknown one: every
    // branch from here that ends in "no contact" returns the IDENTICAL neutral body.
    // The balance is the TENANT's wallet (the org's in `on`, ADR-0053 W1).
    //
    // #2749 — SPENDABLE credits, not the raw balance: credits in lots past `expires_at` do not
    // count. Read on the raw balance, a wallet whose credits were all past due would pass this
    // gate, reach the debit only for a worker who passed the consent / deletion / cap gates, and
    // (before the review fix) leave an `expired` line only in that case — a worker-state oracle
    // the company could read back from its own ledger. Refused here, before any worker read.
    //
    // #2750 item 2 (ADR-0066) — under the credit rules the price is the cost rule's, from facts on
    // his card only (rungs, experience, the RVM label): never consent, a limit or deletion state.
    // Off, it is one credit, exactly as before.
    //
    // #2750 item 5 — a placement-team waiver can make the price 0 (an RVM student who applied to a
    // waived job or company): no credit is needed, so a company with none still opens him.
    // #2750 — the rules' numbers, read once (cached 30 s); null while the company is off.
    const rules = creditRules === "on" ? await this.creditRules!.get() : null;
    // DAILY OPEN LIMIT, per company and IST calendar day. DV-04: every company opens at most
    // `PAYER_DAILY_OPEN_MAX` new contacts a day. #2750 item 6 (brief 4C.8, B4C-18): an AGENCY under
    // the credit rules keeps `agencyDailyOpenLimit` when that is lower. Decided from the company's
    // own count, before anything about the worker is read (no oracle: it comes before the price,
    // which reads his card under the rules) and re-checked under a per-company lock inside the
    // transaction, so two opens at once cannot both pass the line.
    const dailyLimit = await this.dailyOpenLimitOf(tenant, rules);
    if ((await this.repo.countTenantOpensSince(tenant, istDayStart(new Date()))) >= dailyLimit.max) {
      await this.emitDailyLimitReached(party, dailyLimit, ctx);
      return { status: "daily_limit_reached", daily_limit: dailyLimit.max };
    }

    const priced =
      rules !== null
        ? await this.priceOpen(tenant, workerId, rules)
        : { credits: 1, waiverId: null };
    const price = priced.credits;
    const balance = await this.repo.getSpendableBalance(tenant);
    if (balance < price) {
      // INSUFFICIENT CREDITS collapses into the neutral response (F-1 option (a)).
      // No worker state was consulted → no oracle. We do NOT record a per-worker deny
      // row (that would itself be a probe signal); we emit an internal payment.failed
      // for ops audit only.
      await this.emitPaymentFailed(null, party, "insufficient_credits", ctx);
      // #2750 item 3 (ADR-0066) — under the credit rules the company is told plainly: the cost was
      // on the button and the balance is its own, so the answer adds nothing it could not see.
      if (creditRules === "on") {
        return { status: "insufficient_credits", credits_needed: price, credits_available: balance };
      }
      return neutralUnavailable();
    }
    // #2750 — `credits_charged` rides a grant ONLY under the credit rules (off: the body as today).
    const charged = (credits: number): number | undefined =>
      creditRules === "on" ? credits : undefined;

    // ---- [1] employer_sharing CONSENT gate — read BEFORE the advisory lock ----
      // These are tx-EXTERNAL reads (ConsentRepository / WorkersRepository use the global
      // pool). Doing them INSIDE the advisory-locked transaction would need a 2nd pool
      // connection while N concurrent requests hold theirs blocked on the lock → pool-vs-
      // lock DEADLOCK (the F-2 failure). So resolve them here, before the lock; the tx below
      // only ever uses its own connection. SAFE: the reveal step re-checks consent as the
      // last gate before any disclosure, so a grant-time pre-lock consent read cannot leak a
      // contact even if consent is revoked between here and the grant (the grant is not the
      // disclosure). unknown_worker vs no_consent both return the IDENTICAL neutral body;
      // workerExists only picks the internal audit reason (consented ⇒ worker exists).
      // #2747 — the SAME reads answer whether the brief's contact rules apply to him (§3.8): only
      // then, and only with the company's `contact_rules` on, is the contact open for good.
      const access = await this.contactAccess(workerId, { tenant }, ctx);
      const consented = access.openable;
      const openForGood = contactRules === "on" && access.brief;
      const workerPresent = consented || (await this.workerExists(workerId));

    // ---- ADR-0031 payer-surface freeze (ruling (b)) — pending-deletion gate -----
    // A worker inside the deletion grace window must stop surfacing to payers: a NEW
    // unlock is denied with the SAME byte-identical neutral body (no oracle — a payer
    // cannot distinguish "leaving" from no-consent/capped/unknown). Read tx-EXTERNALLY
    // here, beside the consent read (same deadlock rule); the tx below RE-CHECKS under
    // the advisory lock (the schedule-vs-unlock race). No deny row / unlock.denied is
    // written: the deny-reason enums carry no pending value and a leaving worker should
    // accrue no new rows keyed on them — unlock.requested (above) already audits the
    // attempt on the spine.
    if (await this.isPayerSurfaceFrozen(workerId)) return neutralUnavailable();

    // ---- R74 (owner ruling 2026-11-04) — a SAMPLE candidate is never unlocked ---------------
    // The synthetic-workforce seed's workers hold `employer_sharing` so payers can see the pool,
    // but they are not people: an unlock would spend a credit on a relay that reaches no one and a
    // résumé that does not exist. Their cards say "Sample candidate" and offer no unlock; this is
    // the server's half of that. A pure id test (no read), AFTER the credit precondition so a
    // zero-balance payer still learns nothing from the worker id, and BEFORE the transaction, so
    // nothing is debited or written. Same shape as the pending-deletion gate above: the neutral
    // body, no deny row and no new deny reason (`unlock.requested` already audits the attempt).
    if (isSampleWorkerId(workerId)) return neutralUnavailable();

    // From here, ALL deny branches return the same neutral body (F-3). The single
    // atomic transaction holds the advisory lock so caps cannot be raced (F-2) and the
    // debit+grant are both-or-neither (F-6). The transaction does ALL the DB work and
    // returns WHICH events to emit — but it does NOT emit (deadlock fix; see class doc):
    // emission happens AFTER commit, below.
    const { response, events: deferred } = await this.repo.withTransaction<TxResult<UnlockOutcome>>(
      async (tx): Promise<TxResult<UnlockOutcome>> => {
        const events: DeferredEmit[] = [];

        // Serialize all grants/reveals for this worker (F-2 atomicity).
        await this.repo.lockWorker(tx, workerId);

        // Idempotency: a live grant for (tenant, worker) → return it, no second debit (F-6).
        // In `on` that is per ORG: a teammate re-unlocking a worker the org already holds gets
        // the org's existing grant and is charged nothing.
        const existing = await this.repo.findByPayerWorker(tx, tenant, workerId);
        if (existing && isOpenGrant(existing, { openForGood })) {
          // #2747 — with `contact_rules` on and the brief's rules applying to him, a held contact
          // is open whatever its date (past opens included) and re-opening it is free. Its stored
          // dates move to "for good" here, under the worker lock, so switching the rule off later
          // never re-charges it. `openForGood` implies his consent passed (`brief` ⇒ `openable`):
          // a worker who withdrew is never re-opened. The re-open is audited (`unlock.reopened`).
          if (openForGood && needsOpenForGoodDate(existing)) {
            await this.repo.extendOpenUntil(tx, existing.id, OPEN_FOR_GOOD_UNTIL);
            const reopenedId = existing.id;
            events.push(() => this.emitReopened(reopenedId, party, workerId, ctx));
            return {
              response: this.grantedResponse(existing.id, OPEN_FOR_GOOD_UNTIL, true, charged(0)),
              events,
            };
          }
          return {
            response: this.grantedResponse(
              existing.id,
              existing.expiresAt!,
              openForGood,
              charged(0),
            ),
            events,
          };
        }
        // #2747 — the pilot list could not be read: this company may be a pilot one whose contact is
        // open for good. Never charge it again on a guess; the neutral body, nothing written.
        if (
          contactRules === "unavailable" &&
          existing &&
          (existing.status === "granted" || existing.status === "revealed")
        ) {
          return { response: neutralUnavailable(), events };
        }
        // else: none, or lapsed with the rule off — fall through to a (paid) grant below.

        // The daily open limit, re-checked under the company's lock (taken after the worker lock:
        // worker → company → wallet). Still before the consent gate, so the answer never depends
        // on the worker.
        await this.repo.lockTenantOpens(tx, tenant);
        if (
          (await this.repo.countTenantOpensSince(tenant, istDayStart(new Date()), tx)) >=
          dailyLimit.max
        ) {
          events.push(() => this.emitDailyLimitReached(party, dailyLimit, ctx));
          return {
            response: { status: "daily_limit_reached", daily_limit: dailyLimit.max },
            events,
          };
        }

        // ---- [1] employer_sharing CONSENT gate (fail closed) ------------------
        // `consented`/`workerPresent` were resolved BEFORE the lock (deadlock fix above).
        if (!consented) {
          // unknown_worker and no_consent BOTH return the same neutral body — the consent
          // read returns false for a worker with no consent row at all, so existence is not
          // distinguishable from non-consent at the HTTP layer.
          const reason: UnlockDenyReason = workerPresent ? "no_consent" : "unknown_worker";
          if (workerPresent) {
            const row = await this.repo.recordDeny(tx, {
              payerId: tenant,
              workerId,
              jobId: jobContext,
              jobPostingId,
              denyReason: reason,
            });
            events.push(() => this.emitDenied(row.id, party, workerId, jobContext, reason, ctx));
          } else {
            // F-A (no-oracle): a non-existent worker_id would violate the
            // unlocks.worker_id FK on INSERT and surface as a 500 — distinguishable from
            // the 200 neutral body, i.e. a worker-enumeration oracle. Do NOT write a row
            // for an unknown worker; emit the internal audit event WITHOUT one (unlock_id
            // null, subject = worker) and return the identical neutral body.
            events.push(() => this.emitDenied(null, party, workerId, jobContext, reason, ctx));
          }
          return { response: neutralUnavailable(), events };
        }

        // ---- ADR-0031 pending-deletion RE-CHECK (under the advisory lock) ------
        // The pre-lock gate (beside the consent read above) denied the common case;
        // this closes the race where the deletion is scheduled between that read and
        // the lock. ONE cheap tx-SCOPED pk read (a global-pool read inside the locked
        // tx would recreate the pool-vs-lock deadlock). A gone row collapses to the
        // same neutral too (the grant INSERT would otherwise 500 on the FK — no
        // oracle). Same neutral body; no deny row (see the pre-lock gate note).
        const marker = await this.repo.getWorkerDeletionMarker(tx, workerId);
        if (
          !marker ||
          marker.deletionScheduledAt !== null ||
          marker.status === "suspended"
        ) {
          return { response: neutralUnavailable(), events };
        }

        // #2753 item 6 — he left company search: only a company he applied to opens him.
        if (await searchExitRefuses(tx, this.config, workerId, tenant)) {
          events.push(() => this.emitDenied(null, party, workerId, jobContext, "no_consent", ctx));
          return { response: neutralUnavailable(), events };
        }

        // ---- [2] worker CAPS (atomic, before payment) -------------------------
        // #2750 item 6 (brief 4C.8, B4C-17, B7-12) — under the credit rules the brief's weekly
        // limit REPLACES the env caps for this company: a worker opened `workerWeeklyOpenLimit`
        // times in the rolling 7 days (by every company, pilot or not) is not opened again this
        // week, except by a company he applied to. The company is told he is not available this
        // week (ADR-0066 §2.7): it learns he is in demand, nothing else. Nothing is debited.
        if (rules !== null) {
          if (await this.weeklyLimitRefuses(tx, workerId, tenant, rules.workerWeeklyOpenLimit)) {
            const row = await this.repo.recordDeny(tx, {
              payerId: tenant,
              workerId,
              jobId: jobContext,
              jobPostingId,
              denyReason: "capped",
            });
            const max = rules.workerWeeklyOpenLimit;
            events.push(() =>
              this.emitLimitReached(party, workerId, "worker_weekly_opens", max, ctx),
            );
            events.push(() => this.emitDenied(row.id, party, workerId, jobContext, "capped", ctx));
            return { response: { status: "worker_unavailable_this_week" }, events };
          }
        }
        // Counted over `unlocks.payer_id`, the tenant key: distinct ORGS in `on` (O-3).
        const cap = rules !== null ? null : await this.checkCaps(tx, workerId);
        if (cap) {
          const row = await this.repo.recordDeny(tx, {
            payerId: tenant,
            workerId,
            jobId: jobContext,
            jobPostingId,
            denyReason: "capped",
          });
          // Order preserved: cap_exceeded THEN denied (unchanged from emit-in-tx).
          events.push(() => this.emitCapExceeded(party, workerId, cap, ctx));
          events.push(() => this.emitDenied(row.id, party, workerId, jobContext, "capped", ctx));
          return { response: neutralUnavailable(), events };
        }

        // ---- [3] PAYMENT / credit debit (atomic with [4] grant; F-6) ----------
        //
        // Middle Way P5 price-tier HOOK (spec §4.1). The tier is READ here, from the
        // worker's stated rungs at grant time — and then deliberately NOTHING happens
        // with it: the debit below stays exactly one credit (₹40 flat live), and the
        // tier rides only this log line (ids + tier, no PII). When the CEO rules the
        // Higher/Lower prices, THIS is the call site that quotes them: the rung read
        // is done, the debit is the one expression to change, and the log proves the
        // tiers were already flowing before money ever depended on them.
        // Each rung is priced by ITS OWN trade's sheet (A4 item 8): a PLC technician prices
        // Higher, an electrician technician Lower — same key, two sheets.
        const priceTier = priceTierForTradeRows(
          (await this.repo.findTradeLevels(tx, workerId)).map((r) => ({
            skillId: r.skillId,
            tradeLevel: normalizeTradeLevelKey(r.tradeLevel),
          })),
        );
        this.logger.log(
          `unlock price tier worker=${workerId} tier=${priceTier} job=${jobContext ?? "none"}`,
        );
        // The TENANT's wallet row: in `on`, two members spending at once serialize on the org
        // wallet's row lock inside this UPDATE, so the team can never overdraw it.
        // #2750 — under the credit rules the debit is the price (possibly from several lots: one
        // take per lot); off, one credit from one lot, as before.
        //
        // #2750 item 5 — a WAIVED open (price 0) debits nothing and touches no lot. The waiver is
        // re-read here under a share lock: one cleared since the price was read refuses this open
        // (neutral, nothing written), and a clear racing it waits for this open to commit, so the
        // use recorded below names a waiver that was live.
        if (
          priced.waiverId !== null &&
          !(await this.waivers!.isActiveForShare(tx as unknown as Database, priced.waiverId))
        ) {
          this.logger.log(
            `unlock refused: waiver cleared since the price was read worker=${workerId.slice(0, 8)} tenant=${tenant.slice(0, 8)}`,
          );
          return { response: neutralUnavailable(), events };
        }
        const debit: PricedDebit =
          price === 0
            ? { ok: true, balanceAfter: null, takes: [], expiredLots: [] }
            : creditRules === "on"
              ? await this.payments.debitCreditsWithinTx(tx, tenant, price)
              : await this.payments
                  .debitOneCreditWithinTx(tx, tenant)
                  .then((d) => (d.ok ? { ...d, takes: [{ lotId: d.lotId, credits: 1 }] } : d));
        if (!debit.ok) {
          // Lost a concurrent debit race after the precondition — or (#2749) a lot fell due
          // since the precondition read — collapse to neutral (still no worker-state oracle;
          // consent already passed but the BODY is neutral). The wallet helper wrote NOTHING on
          // this path: no expiry, no lot, no balance.
          events.push(() => this.emitPaymentFailed(null, party, "insufficient_credits", ctx));
          return { response: neutralUnavailable(), events };
        }
        // #2749 — one `payer.credits_expired` per lot this spend expired before it spent, written
        // on THIS transaction (`tx`), not deferred: the event commits or rolls back with the
        // expiry, so a committed expiry can never lose its event. Safe under the worker lock
        // because `EventsService.emit({ tx })` does no global-pool I/O (it validates in memory
        // and inserts on the executor it is given) — the deadlock rule above is about the pool.
        for (const lot of debit.expiredLots) {
          await this.emitCreditsExpired(party, lot, ctx, tx as unknown as Database);
        }

        // ---- [4] GRANT (same tx) ----------------------------------------------
        const now = new Date();
        // #2747 — open for good with `contact_rules` on; the 14-day window otherwise.
        const expiresAt = openForGood
          ? OPEN_FOR_GOOD_UNTIL
          : new Date(now.getTime() + UNLOCK_WINDOW_DAYS * 24 * 60 * 60 * 1000);
        const routingTokenRef = randomUUID(); // 122-bit, server-internal only (F-4)
        const granted = await this.repo.upsertGrant(tx, {
          payerId: tenant,
          workerId,
          jobId: jobContext,
          jobPostingId,
          routingTokenRef,
          grantedAt: now,
          expiresAt,
        });
        // Ledger debit in the SAME tx, on the SAME key as the wallet it debited (balance +
        // ledger never drift; F-6 — and `balance = Σ delta` per payer_id holds, ADR-0053 §6),
        // naming the lot the credit came from (#2749: one line per lot; one credit, one lot).
        // #2750 — a priced open that took from two lots writes two lines, each naming its lot.
        for (const take of debit.takes) {
          await this.repo.appendLedger(tx, {
            payerId: tenant,
            delta: -take.credits,
            reason: "unlock_debit",
            unlockId: granted.id,
            lotId: take.lotId,
          });
        }

        // #2750 item 5 — a waived open: ONE zero-credit `waived` line naming the open (no lot:
        // nothing moved; keyed `waived:<unlock id>`), and the waiver's use, in this transaction.
        if (priced.waiverId !== null) {
          await this.repo.appendLedger(tx, {
            payerId: tenant,
            delta: 0,
            reason: "waived",
            unlockId: granted.id,
            idempotencyKey: `waived:${granted.id}`,
          });
          await this.waivers!.recordUse(tx as unknown as Database, {
            waiverId: priced.waiverId,
            unlockId: granted.id,
            tenant,
          });
        }

        // Order preserved: payment.authorized → payment.captured → unlock.granted.
        // #2750 — the credits this open took (one, unless the credit rules priced it). A free open
        // (#2750 item 5, waived) took no payment, so it emits no payment events.
        const amount = creditRules === "on" ? { amountCredits: price } : undefined;
        if (price > 0) {
          events.push(() => this.emitPaymentAuthorized(granted.id, party, ctx, amount));
          events.push(() => this.emitPaymentCaptured(granted.id, party, ctx, amount));
        }
        events.push(() =>
          this.emitGranted(granted.id, party, workerId, jobContext, expiresAt, ctx),
        );
        // E0 C-1 (owner ruling 2026-09-21, route ii-v2) — THE WORKER IS TOLD HE WAS UNLOCKED.
        // Deferred like its siblings so an emit failure costs a notification, never the grant:
        // the grant is committed, the event is the audit trail (F-4). Idempotency-keyed on the
        // unlock, so an at-least-once flush records it once. Only on a NEW grant — the early
        // idempotent-replay branch above returns before this, so a payer re-requesting a live
        // unlock cannot re-notify the worker.
        events.push(() => this.emitProfileViewedV2(granted.id, party, workerId, jobContext, ctx));
        // §X.6 — a granted unlock is LEG 2 of the ₹20 activation-bonus rule (the leg a
        // fraudster cannot fake, because it costs a paying party money). Deferred like the
        // emits above, so it runs POST-COMMIT and inherits flushEvents' log-and-continue:
        // a Redis blip costs a (recoverable, idempotent) accrual, never the unlock.
        events.push(() => this.enqueueReferralBonusEvaluation(workerId));

        // ── ADR-0036 §7 — THE CONVERSION SIGNAL ──────────────────────────────
        // The balance landed on ZERO. This is the moment the whole conversion engine
        // fires on, so it is EXACT, not approximate:
        //  * it reads `debit.balanceAfter` — the value the ATOMIC conditional decrement
        //    RETURNED — never a re-read, which would race a concurrent debit and could
        //    report zero twice or miss it entirely;
        //  * it fires only on the `>0 → 0` transition, which is structural here: the
        //    debit updated a row only if `balance >= 1`, so `balanceAfter === 0` means
        //    the balance was exactly 1 before;
        //  * it is keyed on the debiting unlock, so an at-least-once replay of the
        //    post-commit flush records it once.
        if (debit.balanceAfter === 0) {
          events.push(() => this.emitCreditsExhausted(party, granted.id, ctx));
        }

        return {
          response: this.grantedResponse(granted.id, expiresAt, openForGood, charged(price)),
          events,
        };
      },
    );

    // COMMITTED — connection + advisory lock released. Now emit the audit events.
    await this.flushEvents(deferred);
    return response;
  } finally {
    await this.padToTarget(_r21_start);
  }
}

  // ===========================================================================
  // POST /unlocks/:id/reveal  —  routed reveal (step [5]); the ONLY decrypt site
  // ===========================================================================
  async reveal(
    unlockId: string,
    ctx: RequestContext,
    expectedPayerId?: string,
  ): Promise<RevealOutcome> {
    const _r21_start = Date.now();
    try {
    // ADR-0053 — the payer route names its session payer; the unlock it may reveal is its
    // TENANT's (in `on`, any member of the org may reveal the org's unlock). Resolved once,
    // before anything else. The ops route names no payer and is unaffected.
    const scope =
      expectedPayerId === undefined ? undefined : await this.tenancy.resolve(expectedPayerId);
    // #2747 — the company route only (the ops route keeps the window): with `contact_rules` on and
    // the brief's rules applying to him (resolved with his consent below), an open contact is
    // revealed whatever its date and its dates are stored "for good". A pilot-list read error is off
    // here: a reveal charges nothing, so off is the safe answer.
    const rulesOn = scope !== undefined && (await this.contactRulesOn(scope.tenantKey));
    let openForGood = false;
    // Consent re-check BEFORE the advisory lock (same pool-vs-lock deadlock fix as
    // requestUnlock): a tx-external consent read inside the locked tx would need a 2nd
    // pool connection while concurrent reveals on this worker hold theirs → deadlock.
    // Resolve the unlock's worker via a tx-external projection read and check consent
    // here. RR-3: the revoke-vs-reveal TOCTOU is irreducible; the window stays minimal
    // (lock-acquire + the in-tx validations) and the threat model already accepts it —
    // eliminating the deadlock outweighs the marginal widening. A missing/own-by-other
    // unlock falls through to the tx, which returns the IDENTICAL neutral body (F-3).
    const pre = await this.repo.getProjection(unlockId);
    // XB-A (payer-self path, ADR-0019): a payer may reveal ONLY their own tenant's unlock. A
    // not-owned (or unknown) unlock returns the IDENTICAL neutral body — never a 403 —
    // so a payer learns nothing about other tenants' unlocks (no-oracle, mirrors F-3).
    // Ops callers (InternalServiceGuard) pass no expectedPayerId and are UNAFFECTED.
    if (pre && scope !== undefined && pre.payer_id !== scope.tenantKey) {
      return neutralUnavailable();
    }
    // ADR-0026 Phase 5: a worker hard-delete (DSAR) SET-NULLs unlocks.worker_id while keeping
    // the PII-free paid-grant row. A reveal cannot relay to a gone worker — return the SAME
    // neutral body (no oracle; never pass null into the consent check / worker lock below).
    if (pre && pre.worker_id === null) return neutralUnavailable();
    // ADR-0031 payer-surface freeze (ruling (b)): a PENDING-deletion worker is, for a
    // payer, the same class as the gone worker above — frozen, not relayable. Deny with
    // the IDENTICAL neutral body (no oracle). Tx-external read (deadlock rule); the tx
    // below re-checks beside its own SET-NULL guards.
    if (pre && pre.worker_id !== null && (await this.isPayerSurfaceFrozen(pre.worker_id)))
      return neutralUnavailable();
    // #2752 — the institute rule is asked about the company that HOLDS this unlock (the ops
    // route included), by the unlock's id: its holder is read in SQL, never passed as a raw id.
    if (pre && pre.worker_id !== null) {
      const access = await this.contactAccess(pre.worker_id, { unlockId }, ctx);
      if (!access.openable) return neutralUnavailable();
      openForGood = rulesOn && access.brief;
    }

    // F-3: unknown/expired/over-cap/revoked all return the NEUTRAL body (not a 404).
    // The transaction does ALL the DB work + returns WHICH events to emit; it does NOT
    // emit (same deadlock fix as requestUnlock — contact.revealed/cap_exceeded used the
    // GLOBAL pool while this tx held the advisory lock + a connection). Emit post-commit.
    const { response, events: deferred } = await this.repo.withTransaction<TxResult<RevealOutcome>>(
      async (tx): Promise<TxResult<RevealOutcome>> => {
        const events: DeferredEmit[] = [];

        const unlock = await this.repo.findByIdForUpdate(tx, unlockId);
        if (!unlock) return { response: neutralUnavailable(), events };
        // Ownership, re-asserted on the LOCKED row (ADR-0053): the pre-lock check above only
        // runs when the projection existed then. A row that was absent at that read and is
        // present now is held to the same rule — same neutral body.
        if (scope !== undefined && unlock.payerId !== scope.tenantKey) {
          return { response: neutralUnavailable(), events };
        }
        // ADR-0026 Phase 5: a hard-deleted worker SET-NULLs worker_id. The grant row survives
        // (billing history) but cannot be relayed — guard BEFORE lockWorker/relay/emit so a
        // null worker_id never reaches them; return the IDENTICAL neutral body (no oracle).
        if (unlock.workerId === null) return { response: neutralUnavailable(), events };
        // ADR-0031: pending-deletion guard beside the SET-NULL guard above — a frozen
        // worker is not relayable, so short-circuit BEFORE even taking the worker lock.
        // ONE cheap tx-SCOPED pk read (a global-pool read inside the locked tx would
        // recreate the pool-vs-lock deadlock); a gone row is the same neutral.
        const marker = await this.repo.getWorkerDeletionMarker(tx, unlock.workerId);
        if (
          !marker ||
          marker.deletionScheduledAt !== null ||
          marker.status === "suspended"
        )
          return { response: neutralUnavailable(), events };

        // Serialize reveals for this worker (per-attempt cap atomicity; F-2).
        await this.repo.lockWorker(tx, unlock.workerId);

        // Re-read under the worker lock to see this txn's view consistently.
        const fresh = await this.repo.findByIdForUpdate(tx, unlockId);
        if (!fresh) return { response: neutralUnavailable(), events };
        // Re-guard after the lock (the worker could have been deleted in the TOCTOU window).
        // Bind to a non-null local so the deferred event closures (which TS won't narrow a
        // mutable property through) carry a guaranteed-non-null worker id (ADR-0026 Phase 5).
        if (fresh.workerId === null) return { response: neutralUnavailable(), events };
        const freshWorkerId: string = fresh.workerId;
        // ADR-0053 §7 — the payer route's events name the acting login on the envelope and the
        // tenant (this row's owner, checked above) in the payload; the ops route has no login
        // of its own, so the row's owner is both — exactly as before.
        const party = scope !== undefined ? partyOf(scope) : rowOwnerParty(fresh.payerId);

        // ADR-0031 TOCTOU re-read UNDER the lock (mirrors the worker-gone re-guard
        // above): a deletion scheduled in the lock-acquire window must still freeze —
        // the marker is re-read on this txn's view before any relay/decrypt.
        const freshMarker = await this.repo.getWorkerDeletionMarker(tx, freshWorkerId);
        if (
          !freshMarker ||
          freshMarker.deletionScheduledAt !== null ||
          freshMarker.status === "suspended"
        )
          return { response: neutralUnavailable(), events };

        // Must be an OPEN grant (`isOpenGrant`, the one definition): granted/revealed, and either
        // unexpired or — #2747, `contact_rules` on — whatever its date.
        if (!isOpenGrant(fresh, { openForGood }) || fresh.routingTokenRef === null) {
          return { response: neutralUnavailable(), events };
        }
        // #2747 — a lapsed past open, revealed while the rule is on, is stored "for good" (grant
        // and relay row), so the relay it reveals stays usable and a later rollback keeps it open.
        if (openForGood && needsOpenForGoodDate(fresh)) {
          await this.repo.extendOpenUntil(tx, fresh.id, OPEN_FOR_GOOD_UNTIL);
        }
        const openUntil: Date = openForGood ? OPEN_FOR_GOOD_UNTIL : fresh.expiresAt!;

        // P-021 — read the routing row first (see [5] below): a repeat reveal re-uses it.
        let routing: UnlockRouting | undefined = await this.repo.findRoutingByUnlock(tx, fresh.id);

        // Per-unlock attempt cap (F-2 atomic; under the worker lock). #2747 — with `contact_rules`
        // on it limits FIRST opens only: once the relay is wired, a repeat reveal hands back the
        // same handle and reads nothing new, so it is never refused for the count.
        if (
          !(openForGood && routing !== undefined) &&
          fresh.revealCount >= this.config.UNLOCK_MAX_ATTEMPTS_PER_UNLOCK
        ) {
          events.push(() => this.emitCapExceeded(party, freshWorkerId, "attempts_per_unlock", ctx));
          return { response: neutralUnavailable(), events };
        }

        // Consent was re-checked just above, BEFORE the lock (deadlock fix). Per RR-3
        // the revoke-vs-reveal TOCTOU is irreducible; the remaining window is the
        // lock-acquire + the validations below, which is accepted.

        // ---- [5] ROUTED REVEAL — the ONLY place the raw phone is decrypted ------
        // It is read transiently to wire the in-app relay, then DISCARDED. It is NEVER
        // returned, evented, logged, stored, or placed in an exception (F-5). ALL
        // failures map to the neutral path (fail closed).
        //
        // P-021 (owner ruling 2026-09-21, idempotent direction) — ONE ROUTING ROW PER
        // UNLOCK, AND THE SAME HANDLE ON EVERY REVEAL. `routing_token` is minted once per
        // GRANT and carries a unique index, so the old blind insert made reveal 2 of the
        // cap-permitted 3 violate the constraint and escape as a 500 — a crash AND a
        // distinct observable beside a surface whose every denial is one neutral body.
        // Reading first (under the worker lock taken above, so two concurrent reveals
        // cannot both miss) means a repeat reveal never re-inserts, never re-decrypts the
        // phone, and answers with the handle the payer already holds.
        const channel: RoutingChannel = "in_app_relay"; // alpha: discloses no number
        const wiredBefore = routing !== undefined;
        if (!routing) {
          let relayHandle: string;
          try {
            relayHandle = await this.wireInAppRelay(freshWorkerId, fresh.id);
          } catch {
            // Do NOT surface the error (it could embed the phone). Log id + class only.
            this.logger.warn(`reveal failed for unlock=${fresh.id}: relay_wire_error`);
            return { response: neutralUnavailable(), events };
          }

          routing = await this.repo.createRouting(tx, {
            unlockId: fresh.id,
            routingToken: fresh.routingTokenRef!, // server-internal; NEVER returned (F-4)
            channel,
            relayHandle,
            // Handle expires with the unlock window (#2747: "for good" while the rule is on).
            expiresAt: openUntil,
          });
        }
        // #2747 — a REPEAT reveal of a wired relay while the brief's rules apply re-reads nothing
        // and is not counted: `reveal_count` feeds the per-worker daily caps, so counting it would
        // let one company lock every other company out of this worker for a day.
        const repeat = openForGood && wiredBefore;
        const revealCount = repeat
          ? fresh.revealCount
          : await this.repo.incrementReveal(tx, fresh.id);
        // Bound to a const so the deferred closure below carries a definitely-assigned
        // row (TypeScript will not narrow a mutable `let` through a closure).
        const routingRow: UnlockRouting = routing;

        // The routing TOKEN never leaves this row (F-4); only the KIND is evented.
        events.push(() =>
          this.emitRevealed(fresh.id, party, freshWorkerId, routingRow.channel, revealCount, ctx),
        );

        return {
          response: {
            relay_handle: routingRow.relayHandle, // opaque, non-reversible, expiring — NOT a phone
            channel: routingRow.channel,
            expires_at: routingRow.expiresAt.toISOString(),
          },
          events,
        };
      },
    );

    // COMMITTED — connection + advisory lock released. Now emit the audit events.
    await this.flushEvents(deferred);
    return response;
  } finally {
    await this.padToTarget(_r21_start);
  }
}

  // ===========================================================================
  // GET /payer/unlocks/:id/contact  —  what a credit opens, on screen (#2747 item 5)
  // ===========================================================================
  /**
   * The full name and phone number of a contact the company OPENED (ADR-0064 §3.3, brief 4B.6).
   * This reverses ADR-0010 Decision 2 (the number never crossed the API) for the company that
   * paid, and only while `contact_rules` is on for it.
   *
   * THE LADDER — every refusal is the ONE neutral body (no oracle), checked in this order:
   *   1. the switch is on for the company (off: 404, the route is not there);
   *   2. the unlock exists and belongs to the company's TENANT (another tenant's is neutral);
   *   3. the worker still exists (erasure SET-NULLs `worker_id`) and the grant is OPEN
   *      (`isOpenGrant` — granted/revealed, any date while the rule is on);
   *   4. he is not a sample candidate (R74), not pending deletion or suspended (ADR-0031) — the
   *      freeze re-read on the row that is decrypted;
   *   5. the company may still open him, AND the brief's rules apply to him (§3.8): his latest
   *      consent carries `employer_sharing` on a notice that describes them, or for an actively
   *      linked RVM student the institute rule (`contactAccess`, the reads the grant used).
   *   "For good" cannot outlive 3–5: an erasure, a deletion freeze or a withdrawn consent closes it.
   *
   * AUDIT BEFORE DISCLOSURE. `contact.viewed` is written first; if it cannot be written, the
   * request fails and no number leaves. The per-login hourly limit is the controller's.
   *
   * Never cached (`Cache-Control: no-store` on the route), never logged: the decrypted values live
   * for this one response. Not a FIRST open, so the attempt and per-worker caps (written for the
   * relay's first opens) do not apply. Latency-padded like the reveal (R21).
   *
   * @throws NotFoundException while `contact_rules` is off for the company.
   */
  async readContact(
    unlockId: string,
    payerId: string,
    ctx: RequestContext,
  ): Promise<ContactReadResponse | NeutralUnavailableResponse> {
    const start = Date.now();
    try {
      const scope = await this.tenancy.resolve(payerId);
      if (!(await this.contactRulesOn(scope.tenantKey))) throw new NotFoundException();

      const unlock = await this.repo.getProjection(unlockId);
      if (!unlock || unlock.payer_id !== scope.tenantKey) return neutralUnavailable();
      if (unlock.worker_id === null) return neutralUnavailable();
      const workerId: string = unlock.worker_id;
      if (
        !isOpenGrant(
          { status: unlock.status, expiresAt: unlock.expires_at },
          { openForGood: true },
        )
      ) {
        return neutralUnavailable();
      }
      // R74 — a sample candidate is not a person (an unlock of one made before R74 still exists).
      if (isSampleWorkerId(workerId)) return neutralUnavailable();
      if (await this.isPayerSurfaceFrozen(workerId)) return neutralUnavailable();
      // His consent, AND the brief's rules (§3.8): a worker on the 2026-11-04 notice agreed to
      // initials and 14 days, so his number never reaches this screen.
      const access = await this.contactAccess(workerId, { unlockId }, ctx);
      if (!access.openable || !access.brief) return neutralUnavailable();

      const contact = await this.decryptContact(workerId, unlock.unlock_id);
      if (contact === null) return neutralUnavailable();

      await this.emitContactViewed(unlock.unlock_id, partyOf(scope), workerId, ctx);
      return {
        ok: true,
        full_name: contact.fullName,
        phone: contact.phone,
        opened_at: unlock.granted_at === null ? null : unlock.granted_at.toISOString(),
      };
    } finally {
      await this.padToTarget(start);
    }
  }

  /**
   * #2747 — THE CONTACT READ'S decrypt site (ADR-0064 §3.3; the BC-5 static guard names it): the
   * phone number and the full name, for one response. Never logged, evented, stored or put in an
   * exception. A phone that does not decrypt is the neutral body (logged by unlock id); a name that
   * does not decrypt is "not given".
   */
  private async decryptContact(
    workerId: string,
    unlockId: string,
  ): Promise<{ phone: string; fullName: string | null } | null> {
    let worker: Awaited<ReturnType<WorkersRepository["findById"]>>;
    try {
      worker = await this.workers.findById(workerId);
    } catch {
      this.logger.warn(`contact read failed for unlock=${unlockId}: worker_read_error`);
      return null;
    }
    if (!worker?.phoneE164) return null;
    // ADR-0031 — re-checked on the SAME row that is decrypted, so a deletion scheduled (or a
    // suspension) while the consent read above ran still closes the contact.
    if (worker.deletionScheduledAt !== null || worker.status === "suspended") return null;
    let phone: string;
    try {
      phone = this.pii.decrypt(worker.phoneE164);
    } catch {
      this.logger.warn(`contact read failed for unlock=${unlockId}: decrypt_error`);
      return null;
    }
    let fullName: string | null = null;
    if (worker.fullName) {
      try {
        const name = this.pii.decrypt(worker.fullName).trim();
        fullName = name === "" ? null : name;
      } catch {
        this.logger.warn(`contact read: full_name did not decrypt for unlock=${unlockId}`);
      }
    }
    return { phone, fullName };
  }

  /**
   * #2747 — a held contact re-opened while the brief's rules apply: its dates moved to "for good",
   * no credit spent. Ids only; deferred post-commit like the grant's events.
   */
  private async emitReopened(
    unlockId: string,
    party: EventParty,
    workerId: string,
    ctx: RequestContext,
  ): Promise<void> {
    const payload: PayloadInputOf<"unlock.reopened"> = {
      unlock_id: unlockId,
      payer_id: party.payerId,
      worker_id: workerId,
    };
    await this.events.emit({
      event_name: "unlock.reopened",
      actor: { actor_type: "payer", actor_id: party.actorId },
      subject: { subject_type: "unlock", subject_id: unlockId },
      payload,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
      idempotencyKey: `unlock.reopened:${unlockId}`,
    });
  }

  private async emitContactViewed(
    unlockId: string,
    party: EventParty,
    workerId: string,
    ctx: RequestContext,
  ): Promise<void> {
    const payload: PayloadInputOf<"contact.viewed"> = {
      unlock_id: unlockId,
      payer_id: party.payerId,
      worker_id: workerId,
    };
    await this.events.emit({
      event_name: "contact.viewed",
      actor: { actor_type: "payer", actor_id: party.actorId },
      subject: { subject_type: "unlock", subject_id: unlockId },
      payload,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }

  /**
   * Fire the deferred, PII-free event emits AFTER the transaction has committed (so
   * we hold NO advisory lock and NO pool connection while emitting — the deadlock
   * fix). The committed DB state is the source of truth; an event is the audit
   * record. POST-COMMIT TRADE-OFF: if an emit fails we CANNOT roll back the
   * already-committed state, so we LOG (event class only, NO PII) and continue —
   * still returning the committed result. We do NOT abort the remaining emits.
   */
  private async flushEvents(deferred: DeferredEmit[]): Promise<void> {
    for (const emit of deferred) {
      try {
        await emit();
      } catch (err) {
        // No PII: only the error class/message (event payloads are ids/enums, but the
        // emit thunk itself never carries a phone/name — keep this to class + message).
        const cls = err instanceof Error ? err.name : "UnknownError";
        const msg = err instanceof Error ? err.message : "unknown";
        this.logger.error(`post-commit event emit failed: ${cls}: ${msg}`);
      }
    }
  }

  // ===========================================================================
  // Ops reads (PII-free projections)
  // ===========================================================================
  /**
   * Ops: the unlocks of the tenant `payerId` acts in (ADR-0053 §5.2 rule 4 — the ops route's
   * payer id goes through the same resolver). In `off` that is `payerId`'s own rows.
   */
  async listByPayer(payerId: string): Promise<{ unlocks: UnlockProjection[] }> {
    const scope = await this.tenancy.resolve(payerId);
    return { unlocks: await this.repo.listByPayer(scope.tenantKey) };
  }

  /**
   * #2033 — the SESSION payer's tenant's unlocks on the payer contract (GET /payer/unlocks):
   * only payer-visible rows (internal `requested` / `denied` rows are filtered in SQL, so they
   * neither leak nor consume the list cap), with `expired` derived from `expires_at`. See
   * {@link toPayerUnlocks}. In mode `on` a team member sees the org's unlocks (ADR-0053 §3.3).
   * Read-only: no event.
   */
  /**
   * #2750 item 3 — `POST /payer/unlocks/quotes`: the cost of opening each worker on a page, for
   * THIS company (its tenant). 404 unless the company is under the credit rules. Priced by the same
   * cost rule as the open, from facts on the card only, so it is no probe of consent, a limit or
   * whether an id exists: an unknown id is priced like a worker who stated nothing. Writes and emits
   * nothing.
   */
  async quoteContacts(
    payerId: string,
    workerIds: readonly string[],
  ): Promise<ContactQuotesResponse> {
    const scope = await this.tenancy.resolve(payerId);
    const tenant = scope.tenantKey;
    if ((await this.creditRulesState(tenant)) !== "on") throw new NotFoundException();
    const rules = await this.creditRules!.get();
    const facts = await this.repo.readContactCostFacts(tenant, workerIds);
    // #2954 — an RVM student this company could not open is quoted as an ordinary worker with the
    // same facts: his RVM price (standard, or a waiver's 0) would tell the company what he is. The
    // open itself is still decided by the institute gate; only the quote's input changes.
    for (const [workerId, row] of facts) {
      if (row.rvmStudent && !(await this.instituteGate.quotesAsStudent(workerId, tenant))) {
        facts.set(workerId, { ...row, rvmStudent: false });
      }
    }
    const now = new Date();
    const waivers = await this.waiversFor(tenant, workerIds);
    const tracked = await this.managedHiringTracked(tenant, workerIds);
    const quotes = [...facts.entries()].map(([workerId, row]) => {
      const cost = contactCost(
        rules,
        contactCostFactsOf(row, {
          forOpen: false,
          now,
          waived: waivers.has(workerId),
          managedHiring: tracked.has(workerId),
        }),
      );
      // #2750 item 5 — `waived` (present only when true) lets the button say who made it free.
      return cost.basis === "waived"
        ? { worker_id: workerId, credits: cost.credits, waived: true as const }
        : { worker_id: workerId, credits: cost.credits };
    });
    return { quotes, credits_available: await this.repo.getSpendableBalance(tenant) };
  }

  async listOwnForPayer(
    payerId: string,
    now: Date = new Date(),
  ): Promise<{ unlocks: PayerUnlockProjection[] }> {
    const scope = await this.tenancy.resolve(payerId);
    const rows = await this.repo.listByPayerWithStatus(
      scope.tenantKey,
      PAYER_VISIBLE_STORED_STATUSES,
    );
    // #2747 — the list reads STORED dates: a contact opened, re-opened or revealed for good never
    // reads `expired` (`open_until: null`). Whether a lapsed one would re-open free depends on the
    // worker's own notice (§3.8), which a list of rows does not read; `POST /payer/unlocks` answers it.
    return { unlocks: toPayerUnlocks(rows, now) };
  }

  async getOne(unlockId: string): Promise<UnlockProjection | undefined> {
    return this.repo.getProjection(unlockId);
  }

  /**
   * The balance of the wallet `payerId` spends from: the org wallet in mode `on` (the anchor's
   * existing row, O-1), never a member's personal pre-team balance (O-2), and `payerId`'s own
   * wallet in `off`. `payer_id` in the response echoes the CALLER, not the wallet (ADR-0053 §10).
   *
   * #2749 — plus the wallet's OPEN lots in spend order (soonest expiry first, never-expiring
   * last): source, what is left, what it granted, when it ends and its pack. Additive: a reader
   * that knows only `{ payer_id, balance }` is unaffected. Two non-tx reads, so a purchase landing
   * between them can show a lot the balance does not include yet (the next read agrees).
   *
   * #2749 item 10 — plus `checkout` (`real` | `free` | `none`): how this company can buy credits
   * now, from the purchase routes' own gates. With `CREDIT_CHECKOUT_ROLLOUT` off or on it reads no
   * pilot list; in `pilot` one list read, never a second tenancy resolution.
   */
  async getCredits(payerId: string): Promise<PayerCreditsResponse> {
    const scope = await this.tenancy.resolve(payerId);
    const [balance, lots, checkout] = await Promise.all([
      this.repo.getBalance(scope.tenantKey),
      this.repo.listOpenLots(scope.tenantKey),
      // #2749 — how this company can buy now, from the purchase routes' own gates (no second
      // tenancy resolution: the scope above is reused).
      this.checkoutModeIn(scope),
    ]);
    return { payer_id: payerId, balance, lots, checkout };
  }

  // R21 / LC-7: latency-normalisation helper. Pads the response to
  // UNLOCK_LATENCY_TARGET_MS so the timing of a neutral deny does not
  // leak the reason. No-op when target is 0 (trusted-shared-secret alpha).
  private async padToTarget(start: number): Promise<void> {
    const target = this.config.UNLOCK_LATENCY_TARGET_MS;
    if (target <= 0) return;
    const elapsed = Date.now() - start;
    const remaining = target - elapsed;
    if (remaining > 0) await sleep(remaining);
  }

  /**
   * The ledger of the wallet the SESSION payer spends from (the append-only movements behind
   * the balance), newest first, bounded by `limit` — the org wallet's in mode `on`. PII-free by
   * table design. `payer_id` in the response echoes the caller. Read-only — no event.
   */
  async getCreditLedger(
    payerId: string,
    limit: number,
  ): Promise<{ payer_id: string; ledger: CreditLedgerItem[] }> {
    const scope = await this.tenancy.resolve(payerId);
    return {
      payer_id: payerId,
      ledger: await this.repo.listCreditLedgerByPayer(scope.tenantKey, limit),
    };
  }

  /**
   * #3170 (P-17) — where one of the caller's company's credit-pack checkouts stands
   * (`GET /payer/credits/orders/:orderId`), so the website can follow a payment after checkout
   * closes. `providerOrderId` is the Razorpay order id the website got from
   * `POST /payer/credits/order`.
   *
   * Null — the route's neutral 404 — for an unknown order, another tenant's order and a non-pack
   * (Managed Hiring) order alike: the caller cannot tell them apart, so this is no order-id oracle.
   * The order must carry the tenant key the SESSION payer resolves to (ADR-0053), the same binding
   * `/credits/verify` applies.
   *
   * `status` is the order row's, unmapped (see {@link PayerCreditOrderStatusResponse}). It reads
   * only our own row, never Razorpay, so a payment that was authorised but not captured is
   * `created` until a capture settles it. `balance` is the tenant wallet's now.
   *
   * READ-ONLY: it settles nothing and writes nothing, so it emits no event.
   */
  async getCreditOrderStatus(
    payerId: string,
    providerOrderId: string,
  ): Promise<PayerCreditOrderStatusResponse | null> {
    const scope = await this.tenancy.resolve(payerId);
    const order = await this.repo.findPaymentOrder(providerOrderId);
    if (!order || order.payerId !== scope.tenantKey || order.productKind !== "credit_pack") {
      return null;
    }
    return {
      order_id: order.providerOrderId,
      status: order.status,
      credits: order.creditsGranted,
      balance: await this.repo.getBalance(scope.tenantKey),
    };
  }

  // ===========================================================================
  // Credits (MOCK pack purchase — alpha; real Razorpay is a later human-gated stream)
  // ===========================================================================
  async purchaseCredits(
    payerId: string,
    packCode: string,
    ctx: RequestContext,
    expectedPriceInr?: number,
  ): Promise<{ payer_id: string; balance: number; credits: number; pack_code: string } | null> {
    // ADR-0053 — any member's purchase credits the ORG wallet in mode `on` (O-1; owner ruling
    // 2026-10-07, any authenticated payer may buy). Resolved once, before the catalog read.
    const scope = await this.tenancy.resolve(payerId);
    // D-6: resolved from the LIVE catalog so the price + credits CHARGED are the same ones the
    // portal DISPLAYED. #2749: only a pack the catalogue lists AND has on sale resolves.
    const pack = await this.payments.resolvePack(packCode);
    if (!pack) return null; // unknown or off-sale pack → 404 (NOT the unlock no-oracle path)
    // #2085: the ₹ the payer confirmed must be the pack's price — refused (409) BEFORE the
    // ledger write, so a mismatch grants and records nothing. It is the LIST price before GST
    // (the catalogue's `priceInr`). This MOCK route also stamps that list price on the ledger and
    // its two events (#2749 PR 3 leaves it unchanged; see `purchasePackMock`), while a real order
    // charges the GST-inclusive total.
    assertExpectedPrice(expectedPriceInr, pack.priceInr);

    const result = await this.payments.purchasePackMock(scope.tenantKey, pack);
    const party = partyOf(scope);
    // Mock purchase audit: authorized + captured, real_call:false (mock honesty, F-6).
    await this.emitPaymentAuthorized(null, party, ctx, {
      packCode: pack.code,
      amountInr: result.priceInr,
      amountCredits: result.credits,
    });
    await this.emitPaymentCaptured(null, party, ctx, {
      packCode: pack.code,
      amountInr: result.priceInr,
      amountCredits: result.credits,
    });
    return { payer_id: payerId, balance: result.balanceAfter, credits: pack.credits, pack_code: pack.code };
  }

  // ===========================================================================
  // REAL Razorpay credit purchase (behind PAYMENTS_ENABLE_REAL + the full
  // credential set). Order → checkout → capture, where the webhook is the source
  // of truth and the browser verify is a convergent fallback.
  // ===========================================================================

  /**
   * True when a REAL gateway is fully wired. The deployment half of the credit-route gates
   * ({@link isMockPackPurchaseOpen}, {@link isRealCheckoutOpen}); the company half is the
   * `credit_checkout` rollout (#2749 item 10).
   */
  get realPaymentsLive(): boolean {
    return this.payments.realCall;
  }

  /**
   * Create a REAL provider order for a credit pack (`POST /payer/credits/order`).
   *
   * Returns null for an unknown or off-sale pack (#2749) (→ the caller's 404 — a pack code is
   * a public catalog item, not a per-tenant resource, so a 404 leaks nothing).
   *
   * PRICE AUTHORITY: {@link PaymentGateway.resolvePack} — the same live-catalog path the
   * portal renders from (D-6). The advertised price and the charged price are the same
   * lookup, and the client never supplies an amount at any point in this chain.
   *
   * EVENT (§1): exactly one `payment.authorized`, keyed on our order row so a retried
   * request that produced a second provider order still produces one event per order.
   * `real_call` is the honest `true` here — this event means money is genuinely in flight.
   *
   * #2749 PR 3 — the order charges the pack's GST-inclusive total (`createRealOrder`), while
   * `expectedPriceInr` is still compared with the LIST price before GST. The purchase ORIGIN
   * (item 9): `origin` is stored as given (the DTO closed the set); `jobPostingId` only when it is
   * a job posting the caller's TENANT owns — any other id (unknown, another company's, an agency
   * `jobs` row) is dropped SILENTLY and the order proceeds, so this route never answers whether a
   * posting id exists. The read runs after the pack and price checks, so a refused request reads
   * nothing; a read error propagates (fail closed: no provider order, no row).
   */
  async createCreditOrder(
    payerId: string,
    packCode: string,
    ctx: RequestContext,
    expectedPriceInr?: number,
    origin: { origin?: PaymentOrderOrigin; jobPostingId?: string } = {},
  ): Promise<RealOrderHandoff | null> {
    // ADR-0053 §6 — the order is STAMPED with the tenant's wallet at intent; settlement credits
    // that wallet and never re-resolves.
    const scope = await this.tenancy.resolve(payerId);
    const pack = await this.payments.resolvePack(packCode);
    if (!pack) return null;
    // #2085: refused BEFORE the provider order and the payment_orders row exist.
    assertExpectedPrice(expectedPriceInr, pack.priceInr);

    const order = await this.payments.createRealOrder(scope.tenantKey, pack, {
      origin: origin.origin ?? null,
      jobPostingId: await this.ownedOriginPosting(origin.jobPostingId, scope.tenantKey),
    });

    await this.emitPaymentAuthorized(null, partyOf(scope), ctx, {
      packCode: order.packCode,
      amountInr: order.amountInr,
      amountCredits: order.credits,
      // One authorization per ORDER ROW (not per request): a client that retries the call
      // creates a distinct order and gets a distinct event; a duplicate emit cannot happen.
      idempotencyKey: `payment.authorized:order:${order.orderRowId}`,
    });
    return order;
  }

  /**
   * #2749 item 9 — the origin job posting an order may store: `jobPostingId` when it is a
   * `job_postings` row the tenant owns (`findOwnedJobRef`, the #1899 ownership read), else null.
   * An agency's `jobs` row is not a posting (the column's FK names `job_postings`), so it is null
   * too. Unknown and foreign ids are the same null: the caller cannot tell them apart.
   */
  private async ownedOriginPosting(
    jobPostingId: string | undefined,
    tenant: TenantKey,
  ): Promise<string | null> {
    if (jobPostingId === undefined) return null;
    const owned = await this.repo.findOwnedJobRef(jobPostingId, tenant);
    return owned?.kind === "posting" ? owned.id : null;
  }

  /**
   * Verify a browser-returned checkout result and settle (`POST /payer/credits/verify`).
   *
   * WHY THIS EXISTS: on a flaky Indian mobile network the browser sees Razorpay's success
   * callback seconds before the webhook reaches our server. Without this path the payer
   * would be shown "payment failed" for a payment that actually succeeded. It converges on
   * the SAME order row and the SAME idempotent settle as the webhook, so the two can race
   * freely — whichever lands first grants, the other reports the already-settled state.
   *
   * TRUST: the `razorpay_signature` is HMAC(order_id|payment_id, KEY SECRET), compared
   * constant-time. A payer cannot mint credits by POSTing ids they invented, because they
   * cannot produce that HMAC. Ownership is additionally bound to the SESSION payer's TENANT
   * (ADR-0053 §6): the order's stamped wallet must be the caller's, so in mode `on` any member
   * may verify the org's order, and the credits land where the order was stamped.
   *
   * NO-ORACLE: an invalid signature, an unknown order, and another tenant's order all
   * return the same `{ verified: false }` shape — the caller learns nothing about which.
   *
   * THE AMOUNT CHECK (#2749 hardening 5). After the signature, the payment is READ BACK from
   * Razorpay (`GET /payments/:id`) and its amount and currency go through the SAME check the
   * webhook runs: a payment of the wrong amount HOLDS the order (one `payment.held`, nothing
   * granted) and answers `{ verified: false }`. If the payment cannot be read (network, a
   * provider 5xx) nothing is settled and the answer is the same neutral `{ verified: false }`:
   * the client may retry, and the webhook remains the other channel. A HELD order is
   * `{ verified: false }` too — no verify can settle it. So is a payment Razorpay does not yet
   * report `captured` (#2749 review: `authorized`, `failed`, …): nothing settles here, and the
   * webhook settles it on `payment.captured`.
   */
  async verifyCheckoutPayment(
    payerId: string,
    input: { orderId: string; paymentId: string; signature: string },
    ctx: RequestContext,
  ): Promise<
    | {
        verified: true;
        payer_id: string;
        balance: number;
        credits: number;
        /** Always set for a credit-pack order (`payment_orders_pack_code_chk`); typed as the column. */
        pack_code: string | null;
        /**
         * #2750 item 9 — credits that expired on earlier paid packs and came back with this one
         * (already in `balance`). 0 when none, and when the webhook settled the order first.
         */
        credits_returned: number;
      }
    | { verified: false }
  > {
    const creds = getRazorpayCredentials(this.config);
    if (!creds) return { verified: false }; // real payments not live ⇒ nothing to verify

    if (!verifyCheckoutSignature(input, creds.keySecret)) {
      // Log the FACT only — no ids, no signature, nothing an attacker could confirm.
      this.logger.warn("razorpay checkout signature verification failed");
      return { verified: false };
    }

    // ADR-0053 — resolved after the two pure checks above (no DB read before them), once.
    const scope = await this.tenancy.resolve(payerId);
    // #2749 hardening 5 — what Razorpay says this payment is for. Unreadable → settle nothing.
    const captured = await this.payments.fetchCapturedAmount(input.paymentId, input.orderId);
    if (captured === null) return { verified: false };
    const result = await this.settleAndEmit(
      {
        providerOrderId: input.orderId,
        providerPaymentRef: input.paymentId,
        // Ownership is enforced INSIDE settle: a mismatch is indistinguishable from
        // "no such order", so this endpoint is not an order-id oracle for other tenants.
        expectedTenantKey: scope.tenantKey,
        captured,
      },
      ctx,
      scope.actorPayerId,
    );

    switch (result.outcome) {
      case "granted":
        return {
          verified: true,
          payer_id: payerId,
          // #2751 — a non-pack order (Managed Hiring) credits nothing: the wallet as it stands.
          balance: result.balanceAfter ?? (await this.repo.getBalance(scope.tenantKey)),
          credits: result.credits,
          pack_code: result.order.packCode,
          credits_returned: result.creditsReturned,
        };
      case "already_settled": {
        // The webhook won the race. This is a SUCCESS for the payer — report the real
        // balance, never a failure, or a paying customer is told their purchase failed.
        // The wallet the order was stamped with (checked equal to the tenant inside settle);
        // read with the scope already resolved — never re-resolved (ADR-0053 §5.2 rule 1).
        const balance = await this.repo.getBalance(scope.tenantKey);
        return {
          verified: true,
          payer_id: payerId,
          balance,
          credits: 0, // already credited by the winning channel; nothing added here
          pack_code: result.order.packCode,
          credits_returned: 0,
        };
      }
      case "held":
      case "on_hold":
        // Held for ops: nothing granted, nothing to report as verified (the same neutral refusal).
        this.logger.warn(`checkout verify refused: the order is held order_row=${result.order.id}`);
        return { verified: false };
      case "unknown_order":
        return { verified: false };
    }
  }

  /**
   * Handle ONE verified Razorpay webhook delivery (`POST /payments/razorpay/webhook`).
   *
   * The signature is already verified over the raw bytes by {@link RazorpayWebhookGuard} —
   * by the time this runs, the delivery is authentic.
   *
   * RETRY SEMANTICS (Razorpay retries non-2xx for hours):
   *  - a duplicate/replayed capture → `no_op`, HTTP 200. Not a 500 (which would spam
   *    retries) and not a second grant (which would be free credits).
   *  - an unknown event type → `no_op`, HTTP 200. Silence, not an error.
   *  - a genuine INFRASTRUCTURE failure (DB down, the layer-3 unique index firing) is NOT
   *    caught here: it throws, the exceptions filter answers 5xx, and Razorpay redelivers.
   *    A redelivery after the problem clears finds the order already `paid` and no-ops, so
   *    captured money is never dropped and never double-granted. There is deliberately no
   *    "retry" return value: since the grant size is stamped on the order row, no business
   *    condition can leave a captured payment un-grantable.
   */
  async handleRazorpayEvent(
    event: RazorpayPaymentEvent,
    ctx: RequestContext,
  ): Promise<{ result: "granted" | "failed_recorded" | "held" | "no_op" }> {
    const isCapture = (RAZORPAY_CAPTURE_EVENTS as readonly string[]).includes(event.eventName);
    const isFailure = (RAZORPAY_FAILURE_EVENTS as readonly string[]).includes(event.eventName);
    if (!isCapture && !isFailure) return { result: "no_op" }; // unknown type → 200 no-op
    if (event.orderId === null) return { result: "no_op" }; // no order to act on → 200 no-op

    if (isFailure) {
      const order = await this.payments.failOrder(event.orderId);
      if (!order) return { result: "no_op" }; // unknown, or already paid (never walk that back)
      // Razorpay is speaking, not a login: the order's stamped wallet is both actor and payer.
      await this.emitPaymentFailed(null, rowOwnerParty(order.payerId), "gateway_error", ctx, {
        idempotencyKey: `payment.failed:order:${order.id}`,
      });
      return { result: "failed_recorded" };
    }

    const settled = await this.settleAndEmit(
      {
        providerOrderId: event.orderId,
        // A capture without a payment id is malformed; record the order id so the ledger
        // still carries an opaque reference rather than null.
        providerPaymentRef: event.paymentId ?? event.orderId,
        // NO expectedTenantKey: the webhook is Razorpay speaking, not a tenant — the order
        // row itself names the wallet to credit (stamped at intent, ADR-0053 §6).
        // #2749 hardening 5: what was captured, checked against the order's total before any
        // grant (a mismatch, or no amount at all, holds the order instead).
        captured: { amountPaise: event.amountPaise, currency: event.currency },
      },
      ctx,
    );

    switch (settled.outcome) {
      case "granted":
        return { result: "granted" };
      case "held":
        // 200: the hold (and its `payment.held`) committed; a redelivery reads `on_hold`.
        return { result: "held" };
      case "already_settled":
      case "on_hold":
      case "unknown_order":
        // Replay of a delivery we already processed, an order already held for ops, or an
        // order we never created (a payment made against a different environment's account).
        // All are 200 no-ops: there is nothing to do and retrying will not change that.
        return { result: "no_op" };
    }
  }

  /**
   * The ONE settle+emit path both channels share. Emits `payment.captured` if and ONLY if
   * this call is the one that granted, so the event spine has exactly one capture per
   * order — matching the money exactly (§1: no important state change without an event,
   * and no event without a state change).
   *
   * ADR-0053 §7: the payload names the WALLET the order was stamped with; the envelope names
   * `actorPayerId` — the member who verified — or, on the webhook (no login acted), the wallet.
   */
  private async settleAndEmit(
    input: {
      providerOrderId: string;
      providerPaymentRef: string;
      expectedTenantKey?: TenantKey;
      captured?: CapturedAmount;
    },
    ctx: RequestContext,
    actorPayerId?: string,
    /**
     * PL-K21 (P-44) — the admin settle's audit row: runs on the settle's transaction, only for the
     * call that GRANTED, before the invoice. Absent on the webhook and the verify.
     */
    onGrantedFirst?: (tx: Tx, order: PaymentOrder) => Promise<void>,
  ): Promise<SettleResult> {
    // #2751 — a non-pack product's settler (Managed Hiring) emits on the request's ids.
    const settleInput = {
      ...input,
      ctx: {
        correlationId: ctx.correlationId,
        ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
      },
    };
    // #2749 part 4 — the invoice this settle issued (null: none, or another channel settled).
    let invoiceId: string | null = null;
    const invoiceIssuer = this.invoiceIssuer;
    const onGranted =
      invoiceIssuer || onGrantedFirst
        ? async (tx: Tx, order: PaymentOrder) => {
            if (onGrantedFirst) await onGrantedFirst(tx, order);
            if (invoiceIssuer) {
              invoiceId = await invoiceIssuer.issueForSettledOrderWithinTx(
                tx as unknown as Database,
                order,
                ctx,
              );
            }
          }
        : undefined;
    const result = await this.payments.settleOrder(settleInput, {
      // #2749 hardening 5 — `payment.held`, on the hold's own transaction (one per order)…
      onHeld: (tx, held, mismatch) => this.emitPaymentHeld(held, mismatch, "held", ctx, tx),
      // …or, for a mismatch reported AFTER the order was paid, the same event with
      // `order_status: "paid"` (nothing changed; under the same per-order key).
      onPaidMismatch: (paid, mismatch) =>
        this.emitPaymentHeld(paid, mismatch, "paid", ctx, undefined),
      // #2750 item 9 — credits that expired on earlier paid packs come back with this one.
      packReturnFor: (order) => this.packReturnFor(order),
      onPackReturn: (tx, order, returned) => this.emitPackCreditsReturned(tx, order, returned, ctx),
      // #2749 part 4 — one GST invoice per captured payment, in a savepoint of the settle: a
      // failure records `payment.invoice_not_issued` and never refuses the money. PL-K21: the admin
      // settle's audit row first, on the same transaction.
      ...(onGranted ? { onGranted } : {}),
    });
    // PL-K21 (P-44) — a capture of the wrong amount just HELD the order (the hold's compare-and-set
    // hands it to exactly one caller, so once per order): tell a person. After commit and NOT
    // awaited; the mailer never throws (the catch is only a backstop).
    if (result.outcome === "held") {
      const held = result.order;
      void this.paymentAlerts
        ?.send({
          kind: "held",
          orderId: held.id,
          payerId: held.payerId,
          providerOrderId: held.providerOrderId,
          paymentId: held.providerPaymentRef,
          expectedPaise: result.mismatch.expectedPaise,
          capturedPaise: result.mismatch.capturedPaise,
          reason: result.mismatch.reason,
        })
        .catch(() => this.logger.error(`payment alert failed order_row=${held.id}`));
    }
    // After commit, best effort and not awaited: the PDF (the first download renders it otherwise).
    if (result.outcome === "granted" && invoiceId !== null) {
      this.invoiceDocuments?.renderInvoiceInBackground(invoiceId);
    }
    // #3223 — a 0% order (sold while BadaBhai is not GST-registered) got a payment receipt instead
    // of an invoice: its PDF, the same way. Looked up by the order, so a settle that issued none
    // (test mode, no seller row) renders nothing.
    if (result.outcome === "granted" && isReceiptOrder(result.order)) {
      this.invoiceDocuments?.renderReceiptForOrderInBackground(result.order.id);
    }
    if (result.outcome === "granted") {
      const wallet = result.order.payerId;
      await this.emitPaymentCaptured(null, { actorId: actorPayerId ?? wallet, payerId: wallet }, ctx, {
        packCode: result.order.packCode ?? undefined,
        amountInr: result.priceInr,
        amountCredits: result.credits,
        // Keyed on the ORDER ROW: even if both channels somehow reached the emit, the
        // events table would still hold exactly one capture for this order.
        idempotencyKey: `payment.captured:order:${result.order.id}`,
      });
      await this.alertIfPayerSuspended(result.order.payerId, result.order.id, ctx);
      // #3170 — the receipt email, once per order: only the call that GRANTED reaches here (the
      // settle's claim lets one channel grant), and the mailer skips a non-pack order. After
      // commit and NOT awaited: it never slows, fails or undoes the settle (it swallows its own
      // errors; the catch here is only a backstop against an unhandled rejection), so the
      // webhook's and the verify's answers are unchanged.
      if (result.order.productKind === "credit_pack") {
        const orderRowId = result.order.id;
        void this.receiptMailer
          ?.sendForSettledOrder(result.order, result.creditsReturned)
          .catch(() => this.logger.error(`credit receipt failed order=${orderRowId}`));
      }
    }
    return result;
  }

  /**
   * Play launch PL-K21 (P-44) — `POST /admin/payment-orders/:id/settle`: a super admin settles one
   * of our REAL orders on a Razorpay payment the books missed — the reconciliation's
   * `captured_not_paid` (a lost webhook and no verify), or an order HELD for a capture of the wrong
   * amount that Razorpay's own record shows was paid in full.
   *
   * RAZORPAY DECIDES, NOT THE ADMIN: the payment is read back by id and must be on this order,
   * captured, and the order's whole total in INR ({@link checkPaymentForSettle}); anything else is
   * a 409 with a closed reason and nothing changes (a payment of another amount is refunded in the
   * Razorpay dashboard by hand: no credits or invoice were issued for it). A HELD order is taken
   * off hold first ({@link PaymentGateway.releaseHeldOrder}) and then, like every other order,
   * goes through {@link settleAndEmit}, the ONE settle path: the same claim (exactly once), credits,
   * invoice, `payment.captured`, suspended-company alert and receipt as a webhook settle. The
   * `audit_logs` row (the admin, the payment, the reason) commits on the settle's transaction.
   *
   * An order already paid changes nothing: on this payment it reads `already_paid`, on another one
   * `duplicate_payment` (this payment is the duplicate the refund policy refunds, in the Razorpay
   * dashboard). 404 for an unknown or non-Razorpay order; 503 while real payments are off, or when
   * Razorpay cannot be read (nothing settled).
   */
  async settleOrderForAdmin(
    adminId: string,
    orderId: string,
    input: { paymentId: string; reasonText: string },
    ctx: RequestContext,
  ): Promise<AdminSettleView> {
    if (!this.realPaymentsLive || !getRazorpayCredentials(this.config)) {
      throw new ServiceUnavailableException({
        code: "REAL_PAYMENTS_OFF",
        message: "Real payments are off, so there is no payment to settle.",
      });
    }
    const order = await this.repo.findPaymentOrderById(orderId);
    if (!order || order.provider !== RAZORPAY_PROVIDER) throw new NotFoundException();

    let payment: FetchedPayment;
    try {
      payment = await this.payments.readPayment(input.paymentId);
    } catch {
      throw new ServiceUnavailableException({
        code: "PROVIDER_UNAVAILABLE",
        message: "Razorpay could not be read just now. Nothing was settled; try again in a minute.",
      });
    }
    const checked = checkPaymentForSettle(order, payment);
    if (!checked.ok) {
      this.logger.warn(
        `admin settle refused order_row=${order.id} reason=${checked.refusal}`,
      );
      throw adminSettleRefused(checked.refusal, checked);
    }
    if (order.status === "paid") return alreadyPaidView(order, payment.id, false);

    const released =
      order.status === "held"
        ? (await this.payments.releaseHeldOrder(order.providerOrderId)) !== undefined
        : false;
    const result = await this.settleAndEmit(
      {
        providerOrderId: order.providerOrderId,
        providerPaymentRef: payment.id,
        captured: checked.captured,
      },
      ctx,
      undefined,
      (tx, claimed) =>
        this.repo.insertAdminSettleAuditWithinTx(tx, {
          adminId,
          action: ADMIN_ACTION_CODES.payment_order_settled,
          orderId: claimed.id,
          metadata: {
            payment_order_id: claimed.id,
            payer_id: claimed.payerId,
            payment_id: payment.id,
            amount_paise: payment.amountPaise,
            previous_status: order.status,
            released_hold: released,
            reason_text: input.reasonText,
          },
        }),
    );
    switch (result.outcome) {
      case "granted":
        this.logger.warn(
          `admin settle: order settled by an admin order_row=${result.order.id} released_hold=${released}`,
        );
        return {
          payment_order_id: result.order.id,
          payer_id: result.order.payerId,
          outcome: "settled",
          order_status: result.order.status,
          payment_id: payment.id,
          paid_by_payment_id: result.order.providerPaymentRef,
          credits_granted: result.credits,
          released_hold: released,
        };
      case "already_settled":
        return alreadyPaidView(result.order, payment.id, released);
      case "held":
      case "on_hold":
        throw adminSettleRefused("order_held");
      case "unknown_order":
        throw new NotFoundException();
    }
  }

  /**
   * ADR-0037 Decision 6 — a real payment was captured and credited for a SUSPENDED payer.
   * Raise a Finance/Admin alert. Do NOT reject, and do NOT withhold the credit.
   *
   * The money is ALREADY TAKEN by the time this webhook arrives, and this codebase has no
   * refund path of any kind. Refusing the credit would leave the platform holding funds with
   * no ledger entry against them — strictly worse than crediting an account that cannot
   * spend, because every spending route sits behind `PayerAuthGuard`, which requires
   * `active`. So the grant stands, the credits are inert until reinstatement, and a human
   * is told.
   *
   * Placed in `settleAndEmit`, the ONE settle path both channels share, so the alert fires
   * whether the capture arrived by webhook or by the verified browser fallback. Putting it
   * in the webhook controller would have covered only one of the two.
   *
   * FAIL-OPEN, DELIBERATELY. This is an alert about money that has already changed hands;
   * if the status read or the emit fails, the correct outcome is still a completed,
   * granted payment. Throwing here would turn a successful capture into a 5xx, which makes
   * Razorpay redeliver a payment we already settled — trading a missing notification for a
   * retry storm on the money path. The failure is logged loudly instead.
   */
  private async alertIfPayerSuspended(
    payerId: string,
    orderId: string,
    ctx: RequestContext,
  ): Promise<void> {
    try {
      const facts = await this.payers.findAuthFacts(payerId);
      // #2564 - money captured for an ARCHIVED company is the same ops problem; same alert.
      if (!isBarredPayerStatus(facts?.status)) return;
      await this.events.emit({
        event_name: "payer.suspended_payment_captured",
        actor: { actor_type: "system", actor_id: null },
        subject: { subject_type: "payer", subject_id: payerId },
        // Keyed on the ORDER, so a redelivered webhook cannot raise a second alert for the
        // same payment. (The capture itself is already idempotent one layer up; this keeps
        // the alert exactly as once-only as the money it describes.)
        idempotencyKey: `payer.suspended_payment_captured:order:${orderId}`,
        payload: { payer_id: payerId, order_id: orderId },
        correlationId: ctx.correlationId,
        requestId: ctx.requestId,
      });
      this.logger.warn(
        `payment captured for a SUSPENDED payer; credits granted but unspendable until ` +
          `reinstatement — finance review needed payer=${payerId} order=${orderId}`,
      );
    } catch (err) {
      this.logger.error(
        `could not raise the suspended-payer capture alert (the payment itself SUCCEEDED ` +
          `and is unaffected) payer=${payerId} order=${orderId} reason: ${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  /**
   * Two questions from ONE set of reads.
   *
   * `openable` — may this company open this worker (#2752 item 9)? An actively linked institute
   * student is decided by the institute rule alone, whatever his own BadaBhai consent says (the tag
   * rule wins while the link is active); every other worker by his LATEST consent row: unrevoked
   * and carrying the exact `employer_sharing` purpose (profiling consent does not substitute).
   *
   * `brief` — #2747 (ADR-0064 §3.8): do the brief's contact rules apply to him — open for good, his
   * full name and phone on screen? For an RVM student the institute rule answers it (RVM's consent
   * line, brief 9). Any other worker also needs that consent given on a notice that describes those
   * rules (`onBriefNotice`): on the 2026-11-04 notice (14 days, initials) it is false, whatever the
   * company's switch says. `brief` implies `openable`. Both fail closed.
   */
  private async contactAccess(
    workerId: string,
    opener: InstituteOpener,
    ctx: RequestContext,
  ): Promise<{ openable: boolean; brief: boolean }> {
    const institute = await this.instituteGate.decide(workerId, opener, ctx);
    if (institute !== "not_linked") {
      const open = institute === "open";
      return { openable: open, brief: open };
    }
    let latest: Awaited<ReturnType<ConsentRepository["findLatestByWorker"]>>;
    try {
      latest = await this.consents.findLatestByWorker(workerId);
    } catch {
      return { openable: false, brief: false }; // fail closed
    }
    const openable =
      latest !== undefined &&
      latest.revokedAt === null &&
      ((latest.purposes ?? []) as string[]).includes(EMPLOYER_SHARING);
    return { openable, brief: openable && onBriefNotice(latest) };
  }

  /**
   * The LATEST unrevoked consent row's purposes, or null (no row / revoked / read error).
   *
   * ONE read, TWO callers — and that is the C-3 property made structural. `employer_sharing`
   * (disclosure) and `employer_messaging` (the ninth purpose, §A ruling) are separate grants,
   * so the relay's use-time check needs BOTH from the SAME row; a second reader would be free
   * to resolve a different row and let a worker who used the E0-C2 exit keep receiving
   * messages from payers who unlocked him before he left.
   */
  private async latestConsentPurposes(workerId: string): Promise<string[] | null> {
    try {
      const latest = await this.consents.findLatestByWorker(workerId);
      if (!latest || latest.revokedAt !== null) return null;
      return (latest.purposes ?? []) as string[];
    } catch {
      return null; // fail closed
    }
  }

  /** Both employer-contact purposes, unrevoked, on the LATEST row — the relay invariant. */
  private async isConsentedForEmployerContact(workerId: string): Promise<boolean> {
    const purposes = await this.latestConsentPurposes(workerId);
    if (purposes === null) return false;
    return purposes.includes(EMPLOYER_SHARING) && purposes.includes(EMPLOYER_MESSAGING);
  }

  /**
   * E0 item 1 — RESOLUTION, SERVER-SIDE AND FAIL-CLOSED (`docs/agent/phases/E0_BUILD.md`).
   *
   * `relay_handle -> unlock_routing -> unlocks -> worker`, re-checked AT USE TIME rather
   * than trusted from grant time: the caller owns the unlock, the unlock is live
   * (`granted`/`revealed`, unexpired, and the routing row unexpired), the worker exists
   * (DSAR SET-NULL guard), is not pending deletion, and still holds BOTH employer-contact
   * purposes on the latest consent row. `null` means every one of those failed — and the
   * caller must serve the ONE neutral body, never a reason (`neutralUnavailable()`); a
   * distinguishing answer would be a worker-state oracle.
   *
   * NO PHONE IS READ, EVER, ON THIS PATH. The handle is the only input; no worker_id is
   * accepted or returned to the caller's wire.
   *
   * The try/catch is the fail-closed wall: a read error resolves to null, never to an
   * allow. This is a non-tx read path — it writes nothing on `unlocks`/`unlock_routing`
   * (single-writer stays structural) and needs no advisory lock.
   *
   * `tenant` is the caller's {@link TenantKey}, resolved ONCE by the relay service at its entry
   * point (ADR-0053): in mode `on` any member of the org may use the org's unlock's thread.
   */
  async resolveRelayForPayer(handle: string, tenant: TenantKey): Promise<RelayResolution | null> {
    try {
      const routing = await this.repo.findRoutingByHandle(handle);
      if (!routing) return null;
      const unlock = await this.repo.getProjection(routing.unlockId);
      if (!unlock) return null;
      // Ownership (XB-A): a payer resolves only their own tenant's unlock, and not-owned is
      // indistinguishable from unknown.
      if (unlock.payer_id !== tenant) return null;
      if (unlock.worker_id === null) return null; // DSAR SET NULL — a gone worker is not relayable
      if (!this.isLiveGrant(unlock)) return null;
      if (routing.expiresAt.getTime() <= Date.now()) return null; // handle expires with the window
      if (await this.isPayerSurfaceFrozen(unlock.worker_id)) return null;
      if (!(await this.isConsentedForEmployerContact(unlock.worker_id))) return null;
      return { unlockId: unlock.unlock_id, workerId: unlock.worker_id };
    } catch {
      return null; // fail closed
    }
  }

  /**
   * The WORKER half of the same ladder: the caller owns the unlock (worker_id), the grant
   * is live, the worker is not pending deletion, and both employer-contact purposes are
   * still held. Used by the worker's read/reply routes (E0 item 3) so a withdrawn
   * `employer_messaging` closes the worker's own reply path too — one ladder, both sides.
   */
  async resolveRelayForWorker(unlockId: string, workerId: string): Promise<RelayResolution | null> {
    try {
      const unlock = await this.repo.getProjection(unlockId);
      if (!unlock) return null;
      if (unlock.worker_id !== workerId) return null;
      if (!this.isLiveGrant(unlock)) return null;
      if (await this.isPayerSurfaceFrozen(workerId)) return null;
      if (!(await this.isConsentedForEmployerContact(workerId))) return null;
      return { unlockId: unlock.unlock_id, workerId };
    } catch {
      return null; // fail closed
    }
  }

  /**
   * Relay resolution reads the STORED dates (`isOpenGrant` with the rule off): a contact opened,
   * re-opened or revealed while `contact_rules` was on is stored "for good", so its relay stays
   * live; a lapsed past open the company has not touched since stays closed to the relay until it
   * re-opens or reveals it (both free with the rule on).
   */
  private isLiveGrant(unlock: UnlockProjection): boolean {
    return isOpenGrant(
      { status: unlock.status, expiresAt: unlock.expires_at },
      { openForGood: false },
    );
  }

  private async workerExists(workerId: string): Promise<boolean> {
    try {
      return (await this.workers.findById(workerId)) !== undefined;
    } catch {
      return false;
    }
  }

  /**
   * #1903 (#1823 decision O9, owner ruling 2026-10-01) — the job context an unlock may store.
   *
   * `unlocks.job_id` is an FK to `jobs.id`, but the payer's `job_id` is any uuid the client
   * holds: payer-web sends a company posting's `job_postings.id`, and that insert violated
   * the FK — a 500 with the debit rolled back. So: null stays null, an existing `jobs` row
   * is kept, and ANY other id is stored (and evented) as null. A posting id therefore never
   * lands in a `jobs`-id field on the row or on the spine. #1903 shipped with no migration;
   * #2033 later added the additive `unlocks.job_posting_id` (0132), written only for an
   * OWNED posting on the `"payer_owned"` policy — never on an event.
   *
   * Existence, not openness: a closed `jobs` row still satisfies the FK and is still the
   * context the payer unlocked from. A read error PROPAGATES — the request fails before
   * anything is emitted, locked or debited, rather than guessing a context (fail closed).
   *
   * That is the `"normalise"` policy (the ops route). #1899 adds `"payer_owned"` for the
   * payer-session route, where the reference must also belong to the SESSION payer's tenant
   * (ADR-0053: in mode `on` a member may unlock from the org's postings) — see
   * {@link JobRefPolicy}.
   */
  private async resolveJobContext(
    jobId: string | null,
    tenant: TenantKey,
    policy: JobRefPolicy,
  ): Promise<JobContextResolution> {
    if (jobId === null) return { ok: true, jobContext: null, jobPostingId: null };
    if (policy === "normalise") {
      if (await this.repo.legacyJobExists(jobId)) {
        return { ok: true, jobContext: jobId, jobPostingId: null };
      }
      // ADR-0050 §4.5 (C5) — an agency TWIN id resolves to its SOURCE job, which the FK holds;
      // any other non-`jobs` id is stored as null exactly as #1903 stores it. The ops route never
      // captures a `job_posting_id` (#2033), and a twin's id is never one (C5).
      return {
        ok: true,
        jobContext: await this.repo.findAgencyTwinSourceJobId(jobId),
        jobPostingId: null,
      };
    }
    // #1899 — "payer_owned": the SESSION payer must own the reference. An owned `jobs` row is
    // kept (the FK holds it); an owned posting is accepted and stored as null exactly as #1903
    // stores it; unknown and foreign are the same refusal (no id oracle).
    const owned = await this.repo.findOwnedJobRef(jobId, tenant);
    if (owned !== null) {
      // #2033 — an owned posting is now KEPT on the row as `job_posting_id` (migration 0132), so
      // the payer's list can say which posting a grant came from. `job_id` and every event still
      // carry null for it, exactly as #1903 stores it.
      return owned.kind === "job"
        ? { ok: true, jobContext: owned.id, jobPostingId: null }
        : { ok: true, jobContext: null, jobPostingId: owned.id };
    }
    // ADR-0050 §4.5 — a twin has no owner (payer_id NULL, C2), so ownership is the SOURCE's: the
    // agency that owns the agency job may unlock from its twin's context. The unlock lands in the
    // SOURCE's id space — `job_id = source`, `job_posting_id` NULL — because a twin's own id never
    // becomes an unlock key (C5), and the twin is not a company posting #2033's column describes.
    // Anyone else gets the same refusal as an unknown or foreign id.
    const source = await this.repo.findAgencyTwinSourceJobId(jobId);
    if (source === null) return { ok: false };
    const ownedSource = await this.repo.findOwnedJobRef(source, tenant);
    if (ownedSource === null || ownedSource.kind !== "job") return { ok: false };
    return { ok: true, jobContext: source, jobPostingId: null };
  }

  /**
   * ADR-0031 payer-surface freeze (ruling (b)), extended by #2562: true when the worker has a
   * PENDING scheduled deletion OR is SUSPENDED. Both are "stop surfacing to payers"; every
   * caller denies with the byte-identical neutral body (no oracle). A suspended worker is
   * unfrozen by unsuspend, exactly as a cancelled deletion unfreezes the other case.
   *
   * Tx-EXTERNAL read (pre-lock only; the in-tx re-checks use the tx-scoped marker read -
   * deadlock rule). Fail closed: a read error counts as frozen (when in doubt, disclose nothing).
   */
  private async isPayerSurfaceFrozen(workerId: string): Promise<boolean> {
    try {
      const worker = await this.workers.findById(workerId);
      // A MISSING row is deliberately NOT frozen here: the tx below already answers a gone
      // worker with the same neutral body, and (for unlocks) it must still emit the
      // `unknown_worker` audit event. Freezing it early would silently drop that event.
      if (worker === undefined) return false;
      return worker.deletionScheduledAt !== null || worker.status === "suspended";
    } catch {
      return true; // fail closed on a read error
    }
  }

  /**
   * Worker-protection caps (ADR-0010 §D4, CONFIG-DRIVEN). Returns the exceeded cap
   * kind, or null if within all caps. Reads are tx-scoped + under the advisory lock so
   * the check-and-write is atomic (F-2). Counts are derived from `unlocks`/grants, not
   * a side counter (no drift).
   */
  /**
   * #2750 item 6 — does the worker's weekly limit refuse this company? He was opened `max` times
   * in the rolling 7 days by any company, and this company is not one he applied to (B7-12). Under
   * the worker lock (`tx`), so concurrent opens of one worker count each other.
   */
  private async weeklyLimitRefuses(
    tx: Tx,
    workerId: string,
    tenant: TenantKey,
    max: number,
  ): Promise<boolean> {
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    if ((await this.repo.countOpensSince(tx, workerId, weekAgo)) < max) return false;
    const applied = await tx.execute(appliedToTenantStatement(workerId, tenant));
    return (applied as unknown as unknown[]).length === 0;
  }

  /**
   * The daily open limit in force for this company, and which rule set it. DV-04:
   * `PAYER_DAILY_OPEN_MAX` for every company. #2750 item 6: an agency under the credit rules
   * (`rules` non-null) keeps `agencyDailyOpenLimit` when that is lower or equal, so a pilot
   * agency's refusal and its `unlock.limit_reached` are unchanged. Never absent: a config without
   * the key (a hand-built instance) falls back to the schema default, so the cap cannot fail open.
   */
  private async dailyOpenLimitOf(
    tenant: TenantKey,
    rules: CreditRules | null,
  ): Promise<DailyOpenLimit> {
    const company: DailyOpenLimit = {
      max: this.config?.PAYER_DAILY_OPEN_MAX ?? DEFAULT_PAYER_DAILY_OPEN_MAX,
      rule: "company",
    };
    if (rules === null) return company;
    const facts = await this.payers.findAuthFacts(tenant);
    if (facts?.role !== "agent") return company;
    const agency = rules.agencyDailyOpenLimit;
    return agency <= company.max ? { max: agency, rule: "agency" } : company;
  }

  /** The refusal's event: the #2750 agency rule keeps its own name; the DV-04 cap has its own. */
  private async emitDailyLimitReached(
    party: EventParty,
    limit: DailyOpenLimit,
    ctx: RequestContext,
  ): Promise<void> {
    if (limit.rule === "agency") {
      await this.emitLimitReached(party, null, "agency_daily_opens", limit.max, ctx);
      return;
    }
    const payload: PayloadInputOf<"unlock.company_daily_limit_reached"> = {
      payer_id: party.payerId,
      max: limit.max,
    };
    await this.events.emit({
      event_name: "unlock.company_daily_limit_reached",
      actor: { actor_type: "payer", actor_id: party.actorId },
      subject: { subject_type: "payer", subject_id: party.payerId },
      payload,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }

  private async emitLimitReached(
    party: EventParty,
    workerId: string | null,
    limit: "worker_weekly_opens" | "agency_daily_opens",
    max: number,
    ctx: RequestContext,
  ): Promise<void> {
    const payload: PayloadInputOf<"unlock.limit_reached"> = {
      payer_id: party.payerId,
      worker_id: workerId,
      limit,
      max,
    };
    await this.events.emit({
      event_name: "unlock.limit_reached",
      actor: { actor_type: "payer", actor_id: party.actorId },
      subject:
        workerId === null
          ? { subject_type: "payer", subject_id: party.payerId }
          : { subject_type: "worker", subject_id: workerId },
      payload,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }

  private async checkCaps(
    tx: Tx,
    workerId: string,
  ): Promise<"daily_reveals" | "weekly_payers" | null> {
    const now = Date.now();
    const dayAgo = new Date(now - 24 * 60 * 60 * 1000);
    const weekAgo = new Date(now - 7 * 24 * 60 * 60 * 1000);

    const reveals = await this.repo.countRevealsSince(tx, workerId, dayAgo);
    if (reveals >= this.config.UNLOCK_MAX_REVEALS_PER_WORKER_PER_DAY) return "daily_reveals";

    const payers = await this.repo.countDistinctPayersSince(tx, workerId, weekAgo);
    if (payers >= this.config.UNLOCK_MAX_PAYERS_PER_WORKER_PER_WEEK) return "weekly_payers";

    return null;
  }

  /**
   * Wire the in-app relay (alpha): the raw phone is decrypted HERE, transiently, used
   * to open the relay, and discarded. In alpha the "relay" is BadaBhai-mediated, so NO
   * number leaves the system — we return only an opaque, non-reversible relay handle.
   *
   * F-5: the decrypted phone is assigned to a narrowly-scoped local, never returned,
   * evented, logged, or put in an exception. The returned handle is derived WITHOUT
   * the phone (a fresh random uuid bound to the unlock), so it is not reversible to it.
   */
  private async wireInAppRelay(workerId: string, unlockId: string): Promise<string> {
    const worker = await this.workers.findById(workerId);
    if (!worker) throw new Error("worker_not_found"); // mapped to neutral by caller

    // THE ONLY decrypt on this path. Narrowly scoped; never logged/returned/evented.
    const phone = this.pii.decrypt(worker.phoneE164);
    // In a real in-app relay this would register a server-side relay session keyed to
    // `phone`. Alpha: we only need to PROVE the relay can be opened without disclosing
    // the number. We deliberately do nothing reversible with `phone`.
    void phone.length; // touch the value (relay-open stand-in); do NOT log/return it.

    // The payer-facing handle is a fresh opaque uuid — NOT derived from the phone, so
    // it cannot be reversed to it (F-4). It expires with the unlock window.
    return `relay_${unlockId}_${randomUUID()}`;
  }

  /**
   * The one distinguishable success. `expires_at` stays a date string for the shipped apps; #2747
   * adds `open_until` (null = open for good, else the window's end).
   */
  private grantedResponse(
    unlockId: string,
    expiresAt: Date,
    openForGood: boolean,
    creditsCharged?: number,
  ): UnlockGrantedResponse {
    return {
      ok: true,
      unlock_id: unlockId,
      status: "granted",
      expires_at: expiresAt.toISOString(),
      open_until: openUntilOf(openForGood, expiresAt),
      ...(creditsCharged === undefined ? {} : { credits_charged: creditsCharged }),
    };
  }

  // ---- Event emitters (all PII-free; ids + enums + counts only) -------------
  // ADR-0053 §7: each takes an {@link EventParty} — `actor.actor_id` is the acting login, every
  // payload payer reference is the tenant key. In mode `off` both are the session payer.

  private async emitRequested(
    party: EventParty,
    workerId: string,
    jobId: string | null,
    ctx: RequestContext,
  ): Promise<void> {
    const payload: PayloadInputOf<"unlock.requested"> = {
      unlock_id: randomUUID(), // a request id placeholder (no row yet); not the grant id
      payer_id: party.payerId,
      worker_id: workerId,
      job_id: jobId,
    };
    await this.events.emit({
      event_name: "unlock.requested",
      actor: { actor_type: "payer", actor_id: party.actorId },
      subject: { subject_type: "unlock", subject_id: payload.unlock_id },
      payload,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }

  /**
   * §X.6 — ask the referral module to re-evaluate the ₹20 activation bonus for this worker,
   * because one of its two legs (a granted unlock) just became true.
   *
   * A QUEUE, not a service call: `unlocks` must not gain a dependency on `referrals`, and
   * the evaluation (up to six reads) has no business on the unlock request path. The
   * processor re-checks BOTH legs from the database, so this is a no-op for the vast
   * majority of workers (never referred), and `UNIQUE (invited_worker_id)` makes a
   * duplicate delivery harmless. PII-FREE: an opaque worker id + a non-PII trigger enum.
   */
  private async enqueueReferralBonusEvaluation(workerId: string): Promise<void> {
    await this.referralBonusQueue.add("evaluate", {
      invitedWorkerId: workerId,
      trigger: "unlock_granted",
    });
  }

  private async emitGranted(
    unlockId: string,
    party: EventParty,
    workerId: string,
    jobId: string | null,
    expiresAt: Date,
    ctx: RequestContext,
  ): Promise<void> {
    const payload: PayloadInputOf<"unlock.granted"> = {
      unlock_id: unlockId,
      payer_id: party.payerId,
      worker_id: workerId,
      job_id: jobId,
      expires_at: expiresAt.toISOString(),
    };
    await this.events.emit({
      event_name: "unlock.granted",
      actor: { actor_type: "payer", actor_id: party.actorId },
      subject: { subject_type: "unlock", subject_id: unlockId },
      payload,
      idempotencyKey: `unlock.granted:${unlockId}`, // once-only
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }

  /**
   * C-1 (E0, owner ruling 2026-09-21, route ii-v2) — TELL THE WORKER HE WAS UNLOCKED.
   *
   * THE THIRD HIT `E0_CHECK` DEMANDED. `profile.viewed` was registered with a faceless
   * notification template from the start, but NOTHING EVER EMITTED IT, so a worker's first
   * knowledge that a stranger holds his contact was the stranger's message. This emits the
   * v2 generation from the grant path; v1 keeps its definition, unmodified, as history
   * (CLAUDE.md §3 / invariant #8) — see `ProfileViewedV2Payload` for why the optional
   * `job_id` needed a new NAME rather than a relaxed v1.
   *
   * PII-FREE BY CONSTRUCTION: three opaque ids. The counterparty is `viewer_payer_id`,
   * never a key literally named `payer_id` — the worker Alerts feed's payload-shape ban
   * rejects the latter on purpose (notifications.service.test.ts), and naming this field
   * the v1 way is what keeps this event allowlistable at all.
   *
   * `job_id` IS OMITTED, never null: an unlock found by search carries no job context, nor
   * does one whose context was not a `jobs` row (#1903, {@link resolveJobContext}), and the
   * payload's optional field means the key simply does not appear.
   *
   * `viewer_payer_id` is the TENANT key (ADR-0053 §7): the company that holds the contact.
   */
  private async emitProfileViewedV2(
    unlockId: string,
    party: EventParty,
    workerId: string,
    jobId: string | null,
    ctx: RequestContext,
  ): Promise<void> {
    const payload: PayloadInputOf<"profile.viewed_v2"> = {
      worker_id: workerId,
      viewer_payer_id: party.payerId,
      ...(jobId === null ? {} : { job_id: jobId }),
    };
    await this.events.emit({
      event_name: "profile.viewed_v2",
      actor: { actor_type: "payer", actor_id: party.actorId },
      // The WORKER is the subject: the feed scopes on subject/actor/payload, and this
      // reads as a fact about the worker ("he was unlocked"), not about the unlock row.
      subject: { subject_type: "worker", subject_id: workerId },
      payload,
      idempotencyKey: `profile.viewed_v2:${unlockId}`, // once per grant, replay-safe
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }

  private async emitDenied(
    unlockId: string | null,
    party: EventParty,
    workerId: string,
    jobId: string | null,
    reason: UnlockDenyReason,
    ctx: RequestContext,
  ): Promise<void> {
    // unlockId is null for the unknown-worker deny (no row is written — see F-A); the
    // payload's unlock_id is nullable and the subject falls back to the worker, matching
    // unlock.cap_exceeded's worker subject.
    const payload: PayloadInputOf<"unlock.denied"> = {
      unlock_id: unlockId,
      payer_id: party.payerId,
      worker_id: workerId,
      job_id: jobId,
      reason, // INTERNAL audit only — NEVER echoed to the payer (F-3)
    };
    await this.events.emit({
      event_name: "unlock.denied",
      actor: { actor_type: "payer", actor_id: party.actorId },
      subject: unlockId
        ? { subject_type: "unlock", subject_id: unlockId }
        : { subject_type: "worker", subject_id: workerId },
      payload,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }

  private async emitCapExceeded(
    party: EventParty,
    workerId: string,
    cap: "daily_reveals" | "weekly_payers" | "attempts_per_unlock",
    ctx: RequestContext,
  ): Promise<void> {
    const window = cap === "daily_reveals" ? "day" : cap === "weekly_payers" ? "week" : "unlock";
    const payload: PayloadInputOf<"unlock.cap_exceeded"> = {
      payer_id: party.payerId,
      worker_id: workerId,
      cap,
      window,
    };
    await this.events.emit({
      event_name: "unlock.cap_exceeded",
      actor: { actor_type: "payer", actor_id: party.actorId },
      subject: { subject_type: "worker", subject_id: workerId },
      payload,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }

  private async emitRevealed(
    unlockId: string,
    party: EventParty,
    workerId: string,
    channel: RoutingChannel,
    revealCount: number,
    ctx: RequestContext,
  ): Promise<void> {
    const payload: PayloadInputOf<"contact.revealed"> = {
      unlock_id: unlockId,
      payer_id: party.payerId,
      worker_id: workerId,
      channel, // KIND only — NEVER the number/handle/destination (F-5)
      reveal_count: revealCount,
    };
    await this.events.emit({
      event_name: "contact.revealed",
      actor: { actor_type: "payer", actor_id: party.actorId },
      subject: { subject_type: "unlock", subject_id: unlockId },
      payload,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }

  private async emitPaymentAuthorized(
    unlockId: string | null,
    party: EventParty,
    ctx: RequestContext,
    extra?: {
      packCode?: string;
      amountInr?: number;
      amountCredits?: number;
      /**
       * Explicit dedup key for money movements that have NO unlock (a credit-pack
       * purchase). The real-payment path keys on the `payment_orders` row so the spine
       * inherits the money path's exactly-once property.
       */
      idempotencyKey?: string;
    },
  ): Promise<void> {
    const payload: PayloadInputOf<"payment.authorized"> = {
      unlock_id: unlockId,
      payer_id: party.payerId,
      pack_code: extra?.packCode ?? null,
      amount_inr: extra?.amountInr ?? null,
      amount_credits: extra?.amountCredits ?? 1,
      real_call: this.payments.realCall, // honest flag: false on the mock path, true when live
    };
    const idempotencyKey =
      extra?.idempotencyKey ?? (unlockId ? `payment.authorized:${unlockId}` : undefined);
    await this.events.emit({
      event_name: "payment.authorized",
      actor: { actor_type: "payer", actor_id: party.actorId },
      subject: { subject_type: "unlock", subject_id: unlockId },
      payload,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }

  /**
   * #2749 — a lot the spend path expired, on the unlock transaction (`tx`): the event shares the
   * expiry's fate (see {@link creditsExpiredEvent}).
   */
  private async emitCreditsExpired(
    party: EventParty,
    lot: ExpiredCreditLot,
    ctx: RequestContext,
    tx: Database,
  ): Promise<void> {
    await this.events.emit({
      ...creditsExpiredEvent({
        walletKey: party.payerId,
        lot,
        trigger: "spend",
        actor: { actor_type: "payer", actor_id: party.actorId },
        correlationId: ctx.correlationId,
        requestId: ctx.requestId,
      }),
      tx,
    });
  }

  /**
   * ADR-0036 §7 — the payer's credit balance hit EXACTLY zero on this debit.
   *
   * `free_tier_credits` carries the size of the free-tier grant this payer started with
   * (`match_config.free_unlock_credits`), because "he used up his 50 free unlocks" and
   * "he used up a 1000-credit pack" are different conversion moments and the consumer
   * cannot tell them apart from the balance alone.
   *
   * FACELESS: an opaque payer id, an opaque unlock id, one integer. No email, no org
   * name, no worker.
   */
  private async emitCreditsExhausted(
    party: EventParty,
    unlockId: string,
    ctx: RequestContext,
  ): Promise<void> {
    const cfg = await this.matchConfig.get();
    const payload: PayloadInputOf<"payer.credits_exhausted"> = {
      payer_id: party.payerId,
      unlock_id: unlockId,
      free_tier_credits: cfg.freeUnlockCredits,
    };
    await this.events.emit({
      event_name: "payer.credits_exhausted",
      actor: { actor_type: "payer", actor_id: party.actorId },
      // The subject is the WALLET that ran dry — the tenant's (ADR-0053 §7).
      subject: { subject_type: "payer", subject_id: party.payerId },
      payload,
      // Keyed on the DEBITING unlock: a post-commit flush replay re-emits at most one
      // audit row, and a payer who tops up and drains again gets a NEW event (a
      // different unlock id) rather than being silently deduped forever.
      idempotencyKey: `payer.credits_exhausted:${unlockId}`,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }

  private async emitPaymentCaptured(
    unlockId: string | null,
    party: EventParty,
    ctx: RequestContext,
    extra?: {
      packCode?: string;
      amountInr?: number;
      amountCredits?: number;
      idempotencyKey?: string;
    },
  ): Promise<void> {
    const payload: PayloadInputOf<"payment.captured"> = {
      unlock_id: unlockId,
      payer_id: party.payerId,
      pack_code: extra?.packCode ?? null,
      amount_inr: extra?.amountInr ?? null,
      amount_credits: extra?.amountCredits ?? 1,
      real_call: this.payments.realCall,
    };
    const idempotencyKey =
      extra?.idempotencyKey ?? (unlockId ? `payment.captured:${unlockId}` : undefined);
    await this.events.emit({
      event_name: "payment.captured",
      actor: { actor_type: "payer", actor_id: party.actorId },
      subject: { subject_type: "unlock", subject_id: unlockId },
      payload,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }

  /**
   * #2749 hardening 5 — a capture whose amount is not the order total. `held`: written on the
   * hold's transaction (`tx`) so the two commit together. `paid`: a late mismatch on an order
   * already paid, nothing changed, written on its own. The provider is speaking, not a login: the
   * actor is `system` and the subject is the wallet the order was stamped with. Keyed on the order
   * row: one per order (a held order is never paid, and a paid one never held).
   */
  /**
   * #2750 item 9 — the returned-credits rule for a settling real order, or null (no return).
   *
   * The pilot list is keyed by the TENANT; the order names its WALLET (`payer_id`, stamped at
   * intent and never re-resolved, ADR-0053 §6). They are the same key unless the company's tenancy
   * moved since; then nothing is returned, never credits into a wallet the rules were not read for.
   *
   * FAILS SAFE TO NO RETURN, never to an error: by now the money has been taken, so no read here
   * may turn a capture into a 5xx (Razorpay would redeliver a payment that must settle). An
   * unreadable pilot list or settings row is logged at ERROR and the pack settles without its
   * return. Note the owner's "only the next pack" rule: that purchase still counts as the next pack.
   */
  private async packReturnFor(
    order: PaymentOrder,
  ): Promise<{ max: number; windowMonths: number } | null> {
    if (this.rollout === undefined || this.creditRules === undefined) return null;
    try {
      const scope = await this.tenancy.resolveReadOnly(order.payerId);
      if (scope === null || scope.tenantKey !== order.payerId) return null;
      const state = await this.rollout.stateFor("credit_rules", scope.tenantKey);
      if (state === "unavailable") {
        this.logger.error(
          `returned credits skipped: the credit rules pilot list could not be read order_row=${order.id}`,
        );
        return null;
      }
      if (state !== "on") return null;
      const rules = await this.creditRules.get();
      if (rules.returnedCreditsMax <= 0) return null;
      return { max: rules.returnedCreditsMax, windowMonths: rules.returnedCreditsWindowMonths };
    } catch (err) {
      this.logger.error(
        `returned credits skipped: the credit rules could not be read order_row=${order.id} ` +
          `(${err instanceof Error ? err.name : "UnknownError"})`,
      );
      return null;
    }
  }

  /**
   * #2750 item 9 — `payer.pack_credits_returned`, ONE per order, on the settle's transaction (it
   * commits with the returned lots and their `pack_return` lines, or neither does).
   */
  private async emitPackCreditsReturned(
    tx: Tx,
    order: PaymentOrder,
    returned: PackReturnResult,
    ctx: RequestContext,
  ): Promise<void> {
    await this.events.emit({
      event_name: "payer.pack_credits_returned",
      actor: { actor_type: "system", actor_id: null },
      subject: { subject_type: "payer", subject_id: order.payerId },
      payload: {
        payer_id: order.payerId,
        payment_order_id: order.id,
        credits: returned.credits,
        lots: returned.lines.map((l) => ({
          from_lot_id: l.fromLotId,
          lot_id: l.lotId,
          credits: l.credits,
        })),
        expires_at: returned.expiresAt === null ? null : returned.expiresAt.toISOString(),
      },
      idempotencyKey: `payer.pack_credits_returned:order:${order.id}`,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
      tx: tx as unknown as Database,
    });
  }

  private async emitPaymentHeld(
    order: PaymentOrder,
    mismatch: CaptureMismatch,
    orderStatus: "held" | "paid",
    ctx: RequestContext,
    tx: Tx | undefined,
  ): Promise<void> {
    const payload: PayloadInputOf<"payment.held"> = {
      payment_order_id: order.id,
      payer_id: order.payerId,
      pack_code: order.packCode,
      expected_paise: mismatch.expectedPaise,
      captured_paise: mismatch.capturedPaise,
      reason: mismatch.reason,
      order_status: orderStatus,
      real_call: this.payments.realCall,
    };
    await this.events.emit({
      event_name: "payment.held",
      actor: { actor_type: "system", actor_id: null },
      subject: { subject_type: "payer", subject_id: order.payerId },
      payload,
      idempotencyKey: `payment.held:order:${order.id}`,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
      ...(tx ? { tx: tx as unknown as Database } : {}),
    });
  }

  private async emitPaymentFailed(
    unlockId: string | null,
    party: EventParty,
    reason: "insufficient_credits" | "gateway_error",
    ctx: RequestContext,
    extra?: { idempotencyKey?: string },
  ): Promise<void> {
    const payload: PayloadInputOf<"payment.failed"> = {
      unlock_id: unlockId,
      payer_id: party.payerId,
      reason,
      real_call: this.payments.realCall,
    };
    await this.events.emit({
      event_name: "payment.failed",
      actor: { actor_type: "payer", actor_id: party.actorId },
      subject: { subject_type: "unlock", subject_id: unlockId },
      payload,
      ...(extra?.idempotencyKey ? { idempotencyKey: extra.idempotencyKey } : {}),
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
    });
  }
}
