import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import type { Request } from "express";
import type { ServerConfig } from "@badabhai/config";
import type { PayerCreditOrderStatusResponse } from "@badabhai/types";
import { SERVER_CONFIG } from "../config/config.module";
import { Ctx, type RequestContext } from "../common/request-context";
import { RequestIdempotency } from "../common/idempotency/request-idempotency.service";
import { inFlightConflict } from "../common/idempotency/in-flight-conflict";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import { PayerAuthGuard, CurrentPayer, type AuthenticatedPayer } from "../payers/payer-auth.guard";
import { PayerCompanyProfileGuard } from "../payers/payer-company-profile.guard";
import { PayerDisclosureRateLimit } from "../payers/payer-disclosure-rate-limit.service";
import { UnlockService } from "../unlocks/unlocks.service";
import { InvoicesService } from "../invoices/invoices.service";
import {
  CreateCreditOrderSchema,
  type CreateCreditOrderDto,
  VerifyCreditPaymentSchema,
  type VerifyCreditPaymentDto,
} from "../unlocks/razorpay-webhook.dto";
import {
  PayerBuyPackSchema,
  type PayerBuyPackDto,
  PayerRequestUnlockSchema,
  type PayerRequestUnlockDto,
  PayerContactQuotesSchema,
  type PayerContactQuotesDto,
  PayerLedgerQuerySchema,
  type PayerLedgerQueryDto,
  PayerCreditOrderIdSchema,
} from "./payer-unlocks.dto";

/** #3170 — the hourly bucket the order-status reads count against (`PAYER_ORDER_STATUS_MAX_PER_HOUR`). */
export const CREDIT_ORDER_STATUS_RATE_SCOPE = "payer_order_status";

/** PL-K24 (P-79) — the hourly bucket new real orders count against (`PAYER_CREDIT_PURCHASE_MAX_PER_HOUR`). */
export const CREDIT_ORDER_RATE_SCOPE = "payer_credit_order";

/** PL-K24 — the hourly bucket free-pack purchases count against (`PAYER_CREDIT_PURCHASE_MAX_PER_HOUR`). */
export const FREE_PACK_RATE_SCOPE = "payer_free_pack";

/**
 * Payer-SELF disclosure surface (ADR-0019 Phase 1 — closes R16 / LC-1 / TD33).
 *
 * A NEW route group under `/payer/*`, gated by {@link PayerAuthGuard}, DISTINCT from the
 * ops `/unlocks*` routes (InternalServiceGuard) which stay for ops-run support — one
 * principal per route, never conflated. Every action is bound to the caller's OWN
 * `payer_id` **derived from the verified session** (`req.payer.id`); the body never
 * carries `payer_id` (XB-A). It REUSES the {@link UnlockService} chokepoint unchanged —
 * fail-closed ordering, no-oracle neutral bodies, PII-free `unlock.*`/`payment.*` events.
 *
 * ANY AUTHENTICATED PAYER MAY BUY CREDITS (owner ruling 2026-10-07; ADR-0027 D3 "Buy credits —
 * owner ✅ recruiter ✅"). The three credit-PURCHASE routes (`POST /payer/credits`,
 * `/credits/order`, `/credits/verify`) carry ONLY the class-level {@link PayerAuthGuard} — no
 * org-role gate, whatever the caller's `org_role`, and with or without an active org membership.
 * #2098 had added `PayerOrgRoleGuard` + `@OrgRoles("owner")` here; BOTH were removed, not just the
 * decorator: that guard refuses a payer with no active membership (403) before it ever reads
 * `@OrgRoles`, so leaving it mounted would still lock those payers out. These handlers never read
 * `@CurrentOrg()` (the JWT org claim is a display hint, never authority). They hand the SESSION
 * payer id (XB-A, never a body value) to {@link UnlockService}, which resolves it through the
 * tenant resolver (ADR-0053): a purchase credits — and an unlock spends — the TENANT's wallet,
 * which in mode `on` is the org wallet (the anchor's row) and in `off` the session payer's own.
 * Team management (`POST/DELETE /payer/org/members`) stays owner-only.
 *
 * SECURITY GATE: this opens an external untrusted boundary — a `bb-security-review` PASS
 * (XB-A…XB-H) is required before merge. Mock + staging-only (PAYMENTS_ENABLE_REAL=false).
 */
@Controller("payer")
@UseGuards(PayerAuthGuard, PayerCompanyProfileGuard)
export class PayerUnlocksController {
  constructor(
    private readonly unlocks: UnlockService,
    private readonly disclosureRate: PayerDisclosureRateLimit,
    private readonly idempotency: RequestIdempotency,
    private readonly invoices: InvoicesService,
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
  ) {}

  /**
   * Request a routed-contact unlock for a candidate. The `payer_id` is the SESSION
   * payer — never a body value (XB-A). A per-PAYER hourly cap (XB-G) throttles this
   * payer's harvest velocity BEFORE the chokepoint, complementing the payer-independent
   * per-worker cap (XB-B). Returns the same one-distinguishable-success / byte-identical-
   * neutral body as the ops path (no-oracle, F-3).
   */
  @Post("unlocks")
  @HttpCode(200)
  async requestUnlock(
    @Body(new ZodValidationPipe(PayerRequestUnlockSchema)) dto: PayerRequestUnlockDto,
    @CurrentPayer() payer: AuthenticatedPayer,
    @Ctx() ctx: RequestContext,
  ) {
    await this.disclosureRate.assertWithinHourlyCap(payer.id); // XB-G (real identity)
    return this.unlocks.requestUnlock(
      { payerId: payer.id, workerId: dto.worker_id, jobId: dto.job_id },
      ctx,
      "payer_owned", // #1899: job_id must be null or the session payer's own job / posting
    );
  }

  /**
   * #2750 item 3 — what opening each worker on a page costs the caller's company (the number on
   * the button). 404 unless the company is under the credit rules. Priced from facts on the card
   * only (never consent or a limit), and it opens nothing, so it is NOT on the disclosure cap.
   */
  @Post("unlocks/quotes")
  @HttpCode(200)
  quoteContacts(
    @Body(new ZodValidationPipe(PayerContactQuotesSchema)) dto: PayerContactQuotesDto,
    @CurrentPayer() payer: AuthenticatedPayer,
  ) {
    return this.unlocks.quoteContacts(payer.id, dto.worker_ids);
  }

  /**
   * Reveal a granted unlock the caller OWNS. Ownership is enforced at the chokepoint
   * (`expectedPayerId = payer.id`): a not-owned or unknown unlock returns the IDENTICAL
   * neutral body — never a 403 — so a payer cannot probe other tenants' unlocks (XB-A
   * + no-oracle). The per-PAYER disclosure cap (XB-G) also covers the reveal action.
   * HTTP 200 in all cases.
   */
  @Post("unlocks/:unlockId/reveal")
  @HttpCode(200)
  async reveal(
    @Param("unlockId", new ParseUUIDPipe()) unlockId: string,
    @CurrentPayer() payer: AuthenticatedPayer,
    @Ctx() ctx: RequestContext,
  ) {
    await this.disclosureRate.assertWithinHourlyCap(payer.id); // XB-G (real identity)
    return this.unlocks.reveal(unlockId, ctx, payer.id);
  }

  /**
   * #2747 item 5 (ADR-0064 §3.3) — the full name and phone number of a contact the caller's
   * company OPENED, on screen. Only while `contact_rules` is on for the company (off: 404).
   * Ownership, the open rule, the deletion freeze and consent are the chokepoint's
   * (`UnlockService.readContact`); every refusal is the one neutral body. Each read counts against
   * the same per-login hourly disclosure cap as an unlock or a reveal (XB-G) and writes
   * `contact.viewed`. `no-store`: no proxy or client cache keeps the number; the body is never logged.
   */
  @Get("unlocks/:unlockId/contact")
  @Header("Cache-Control", "no-store")
  async readContact(
    @Param("unlockId", new ParseUUIDPipe()) unlockId: string,
    @CurrentPayer() payer: AuthenticatedPayer,
    @Ctx() ctx: RequestContext,
  ) {
    await this.disclosureRate.assertWithinHourlyCap(payer.id); // XB-G (real identity)
    return this.unlocks.readContact(unlockId, payer.id, ctx);
  }

  /**
   * List the caller's OWN unlocks (scoped to the session `payer_id`; PII-free projection).
   * #2033: payer-visible states only (`granted | revealed | expired | revoked`), `expired`
   * derived from `expires_at`, plus the additive `job_posting_id`.
   */
  @Get("unlocks")
  listOwn(@CurrentPayer() payer: AuthenticatedPayer) {
    return this.unlocks.listOwnForPayer(payer.id);
  }

  /**
   * The balance of the wallet the caller spends from — the TENANT's (the org wallet in mode `on`).
   * `payer_id` echoes the caller (ADR-0053 §10). Amounts + id only. #2749: plus the wallet's open
   * `lots` in spend order (source, remaining, granted, expiry, pack) — no lot id, no payment ref.
   */
  @Get("credits")
  ownCredits(@CurrentPayer() payer: AuthenticatedPayer) {
    return this.unlocks.getCredits(payer.id);
  }

  /**
   * The ledger of the wallet the caller spends from — the append-only movement history behind
   * the balance (amounts + opaque ids only; PII-free by table design). Keyed by the tenant the
   * SESSION `payer_id` resolves to (XB-A, ADR-0053) — never a body/param value; a payer only ever
   * sees their own tenant's wallet. Newest first, bounded page size. Read-only: no event.
   */
  @Get("credits/ledger")
  creditsLedger(
    @Query(new ZodValidationPipe(PayerLedgerQuerySchema)) query: PayerLedgerQueryDto,
    @CurrentPayer() payer: AuthenticatedPayer,
  ) {
    return this.unlocks.getCreditLedger(payer.id, query.limit);
  }

  /**
   * Buy a credit pack for the caller. The `payer_id` is the SESSION payer — never a
   * body value (XB-A); the body carries only the pack CODE. The pack (price + credits)
   * is resolved from config by {@link UnlockService.purchaseCredits}, which mock-
   * purchases (real_call:false) and emits payment.authorized + payment.captured.
   *
   * An UNKNOWN pack returns a real 404 (NestJS NotFoundException) — this is NOT the
   * unlock no-oracle path: a pack code is a public catalog item, not a per-tenant
   * resource, so a 404 leaks nothing about another payer.
   *
   * MUTUAL EXCLUSION WITH THE REAL PATH (GAP-PAY-04). This route grants a pack's credits
   * through `purchasePackMock` with NO money taken (`real_call:false`). It is the correct
   * default while `PAYMENTS_ENABLE_REAL` is off. But the moment real payments are switched
   * on, `POST /payer/credits/order` starts charging through Razorpay while this route would
   * still hand out the SAME credits for free — a paywall bypass sitting beside the paywall.
   * So the two are now mutually exclusive by construction: with real payments live this
   * answers the same NEUTRAL 404 that `/credits/order` gives when they are off. Neither
   * route ever leaks which mode the deployment is in.
   *
   * #2749 hardening 1 (ADR-0065): the same 404 for a company the new money rules apply to
   * (`CREDIT_CHECKOUT_ROLLOUT`), whatever the global switch says, so its free packs stop the
   * moment the rules start for it. With the rollout `off` this route is exactly as before.
   */
  @Post("credits")
  @HttpCode(201)
  async buyPack(
    @Body(new ZodValidationPipe(PayerBuyPackSchema)) dto: PayerBuyPackDto,
    @CurrentPayer() payer: AuthenticatedPayer,
    @Req() req: Request,
    @Ctx() ctx: RequestContext,
  ) {
    // OUTSIDE THE GUARD, deliberately. This is a deployment-mode (and, #2749, rollout) gate, not a
    // side effect, and storing a 404 under an idempotency key would pin that answer for the whole
    // window — so a payer who happened to tap during a config flip would keep being told the
    // route does not exist for three minutes after it did.
    if (!(await this.unlocks.isMockPackPurchaseOpen(payer.id))) throw new NotFoundException();
    // PL-K24 — its own hourly bucket, charged after the gate (a closed route stays its plain 404)
    // and before the guard, so a replay under the same key counts too. Fail-closed 429.
    await this.disclosureRate.assertWithinHourlyCap(payer.id, {
      scope: FREE_PACK_RATE_SCOPE,
      cap: this.config.PAYER_CREDIT_PURCHASE_MAX_PER_HOUR,
    });

    return this.idempotency.runOnce({
      namespace: "payer_idem",
      scope: "credits_purchase",
      // The SESSION payer, never a body value (XB-A) — and scoping the key by it is a safety
      // property, not bookkeeping: without it one payer could present another's key and be
      // served their stored purchase result.
      subject: payer.id,
      subjectLabel: "payer",
      logLabel: "payer",
      idempotencyKey: req.header("idempotency-key"),
      // 409, NOT AN OPTIMISTIC ANSWER — the one place this route's policy differs from the OTP
      // path's, and it differs because the OTP path can honestly say "a code is on its way"
      // while this one cannot invent a balance it has not computed. Returning a guessed balance
      // to a duplicate would be worse than the double-grant it prevents: the client would render
      // a number that never existed. The client's correct response is to RE-READ the balance,
      // which is exactly what the payer app is being changed to do on a timeout.
      // `reason: "in_flight"` (#2111) — the same machine-readable reason every purchase route's
      // in-flight 409 carries; the message is unchanged.
      inFlight: (): never => {
        throw inFlightConflict(
          "This purchase is already being processed; check your balance before trying again",
        );
      },
      work: async () => {
        const result = await this.unlocks.purchaseCredits(payer.id, dto.pack_code, ctx, dto.expected_price_inr);
        // INSIDE the guard: an unknown pack is a property of THIS request, so a retry under the
        // same key replays the 404 rather than re-running the lookup. A different pack code is a
        // different logical request and carries its own key.
        if (!result) throw new NotFoundException(`Unknown credit pack: ${dto.pack_code}`);
        return result;
      },
    });
  }

  /**
   * Create a REAL Razorpay order for a credit pack (real-payments stream).
   *
   * XB-A: the payer is the SESSION payer — never a body value. XT5: the body carries ONLY
   * the pack code. There is no `amount`, no `credits`, no `currency` field anywhere on this
   * route, so a client cannot name its own price; the ₹ comes from the same catalog path
   * (`resolvePack`) the portal advertised (D-6).
   *
   * LAUNCH GATE: with `PAYMENTS_ENABLE_REAL` off (the default) this route answers a NEUTRAL
   * 404 — identical to a route that does not exist. It is not a 501/503, because "real
   * payments exist but are switched off here" is configuration state a caller has no need
   * to learn. The MOCK path (`POST /payer/credits`) is untouched and remains the default.
   * #2749 item 10 (ADR-0065): the same 404 for a company the new money rules do not apply to
   * yet (`CREDIT_CHECKOUT_ROLLOUT`): real checkout opens company by company, pilot first.
   *
   * The response carries the `rzp_*` KEY ID, which is public by design (checkout.js needs
   * it in the browser). The key SECRET and the webhook secret never appear in any response.
   *
   * #2749 PR 3 — THE AMOUNT IS THE GST-INCLUSIVE TOTAL: `amount` (paise) = the pack's
   * `price.totalPaise` on `GET /payer/pricing/catalog`, `amount_inr` its whole rupees. `price`
   * (additive) is the stamped line in paise and `validity_days` how long the credits last.
   * `expected_price_inr` stays the LIST price before GST. Optional `origin` /
   * `origin_job_posting_id` record where the purchase started (a posting not the caller's own is
   * dropped silently).
   *
   * IDEMPOTENCY (#2749 item 9): an `Idempotency-Key` header is honoured exactly as on
   * `POST /payer/credits` — the same seam, namespace `payer_idem`, scoped to this route and the
   * SESSION payer. A retry under the same key replays the first handoff (the same `order_id`) and
   * creates NO second Razorpay order; a duplicate while the first is still running is a 409
   * `in_flight`. The key is BOUND TO THE BODY ({@link creditOrderFingerprint}): the same key with a
   * different pack, price confirmation or origin is a 422 `idempotency_key_reused`, never a replay
   * of the first order. A failure is replayed for the key's whole window too, so after a 5xx the
   * client sends a FRESH key. Optional for backward compatibility; clients SHOULD send one per
   * confirmed purchase. Without it every call creates a new provider order (the old behaviour).
   */
  @Post("credits/order")
  @HttpCode(201)
  async createOrder(
    @Body(new ZodValidationPipe(CreateCreditOrderSchema)) dto: CreateCreditOrderDto,
    @CurrentPayer() payer: AuthenticatedPayer,
    @Req() req: Request,
    @Ctx() ctx: RequestContext,
  ) {
    // OUTSIDE THE GUARD, for the same reason as `POST /payer/credits`: a deployment-mode (or
    // rollout) 404 must never be pinned under a key for the window.
    if (!(await this.unlocks.isRealCheckoutOpen(payer.id))) throw new NotFoundException();
    // PL-K24 (P-79) — its own hourly bucket per login, charged after the gate (a closed route stays
    // its plain 404) and before the invoice check and the provider call. Fail-closed 429.
    await this.disclosureRate.assertWithinHourlyCap(payer.id, {
      scope: CREDIT_ORDER_RATE_SCOPE,
      cap: this.config.PAYER_CREDIT_PURCHASE_MAX_PER_HOUR,
    });
    // #2749 part 4 — every payment needs a GST invoice: 503 `INVOICES_UNAVAILABLE` with no active
    // seller row, 409 `BILLING_DETAILS_REQUIRED` until the company saved its billing details.
    // Outside the guard too: a refusal pinned under a key would keep refusing for the key's window
    // after the company saved its details.
    await this.invoices.assertCheckoutInvoiceable(payer.id);

    return this.idempotency.runOnce({
      namespace: "payer_idem",
      scope: "credits_order",
      // The SESSION payer, never a body value (XB-A): one payer cannot replay another's handoff.
      subject: payer.id,
      subjectLabel: "payer",
      logLabel: "payer",
      idempotencyKey: req.header("idempotency-key"),
      // The key names THIS checkout: another body under it is a 422, not the first order replayed.
      fingerprint: creditOrderFingerprint(dto),
      // 409, never a guessed handoff: the first attempt has not created its provider order yet.
      inFlight: (): never => {
        throw inFlightConflict(
          "This checkout is already being prepared; wait a moment before trying again",
        );
      },
      work: async () => {
        const order = await this.unlocks.createCreditOrder(
          payer.id,
          dto.pack_code,
          ctx,
          dto.expected_price_inr,
          { origin: dto.origin, jobPostingId: dto.origin_job_posting_id },
        );
        // Unknown pack → a real 404 (a public catalog item, not a per-tenant resource). Inside
        // the guard: a retry under the same key replays it.
        if (!order) throw new NotFoundException(`Unknown credit pack: ${dto.pack_code}`);
        return {
          order_id: order.providerOrderId,
          key_id: order.keyId,
          amount: order.amountPaise, // paise — what checkout.js expects (the GST-inclusive total)
          amount_inr: order.amountInr, // whole ₹ — the same total, what the UI displays
          currency: order.currency,
          pack_code: order.packCode,
          credits: order.credits,
          // #2749 PR 3, additive: the stamped price line (paise) and the credit validity.
          price: {
            taxable_paise: order.price.taxablePaise,
            gst_paise: order.price.gstPaise,
            round_off_paise: order.price.roundOffPaise,
            total_paise: order.price.totalPaise,
            gst_rate_bps: order.price.gstRateBps,
          },
          validity_days: order.validityDays,
        };
      },
    });
  }

  /**
   * Verify a browser-returned Razorpay checkout result and credit the pack.
   *
   * THE CLIENT-SIDE FALLBACK, not the source of truth — the webhook is. It exists because a
   * real buyer on a flaky Indian mobile network sees checkout succeed seconds before the
   * webhook reaches us, and must not be told their purchase failed. It settles through the
   * SAME idempotent order row as the webhook, so the two converge and can race safely.
   *
   * XB-A: the payer is the SESSION payer; the order must belong to them. A bad signature, an
   * unknown order, and another tenant's order all return the SAME neutral 404 — this route
   * is not an order-id oracle. HTTP 200 only on a genuinely verified payment.
   *
   * Gated on real payments being live ONLY, not on the `credit_checkout` rollout (#2749 review):
   * a verify creates no order, and the signature plus the order's stamped tenant already bind it
   * to the buyer. So a company taken out of the pilot (or a rollout set back to `off`) after
   * paying is still settled here, not only by the webhook. New orders stay rollout-gated.
   */
  @Post("credits/verify")
  @HttpCode(200)
  async verifyPayment(
    @Body(new ZodValidationPipe(VerifyCreditPaymentSchema)) dto: VerifyCreditPaymentDto,
    @CurrentPayer() payer: AuthenticatedPayer,
    @Ctx() ctx: RequestContext,
  ) {
    if (!this.unlocks.realPaymentsLive) throw new NotFoundException();
    const result = await this.unlocks.verifyCheckoutPayment(
      payer.id,
      {
        orderId: dto.razorpay_order_id,
        paymentId: dto.razorpay_payment_id,
        signature: dto.razorpay_signature,
      },
      ctx,
    );
    // Byte-identical refusal for every failure mode (forged signature / unknown order /
    // someone else's order): the caller learns only "not verified".
    if (!result.verified) throw new NotFoundException();
    return {
      payer_id: result.payer_id,
      balance: result.balance,
      credits: result.credits,
      pack_code: result.pack_code,
      // #2750 item 9 — expired credits that came back with this pack (already in `balance`).
      credits_returned: result.credits_returned,
    };
  }

  /**
   * #3170 (P-17) — where one of the caller's company's credit-pack checkouts stands, so the website
   * can follow a payment after checkout closes (it polls this every few seconds for a few minutes).
   * `:orderId` is the Razorpay order id `POST /payer/credits/order` returned.
   *
   * Answers `{ order_id, status, credits, balance }` ({@link PayerCreditOrderStatusResponse}).
   * `status` is the order's own: `created` (no captured payment yet; a payment authorised but not
   * captured stays here), `paid` (credits added), `failed` (the last attempt failed; the buyer may
   * still pay on the same order, so not final), `held` (captured but nothing added; the team sorts
   * it out). It reads only our own order row and never asks Razorpay.
   *
   * XB-A: the SESSION payer, never a path or body value; the order must carry the tenant key that
   * payer resolves to. An unknown order, another company's order and a non-pack order are the SAME
   * neutral 404, so this is not an order-id oracle. Gated like `/credits/verify`: real payments live
   * only (a company taken out of the pilot can still follow an order it paid), else that 404.
   *
   * Rate-limited on its own per-login hourly bucket (`PAYER_ORDER_STATUS_MAX_PER_HOUR`, fail-closed
   * 429), charged after the gate and before any read, so polling never eats the disclosure budget.
   * READ-ONLY: it settles nothing and writes nothing, so it emits no event. `no-store`: a cached
   * `created` must never hide a settled order.
   */
  @Get("credits/orders/:orderId")
  @Header("Cache-Control", "no-store")
  async creditOrderStatus(
    @Param("orderId", new ZodValidationPipe(PayerCreditOrderIdSchema)) orderId: string,
    @CurrentPayer() payer: AuthenticatedPayer,
  ): Promise<PayerCreditOrderStatusResponse> {
    if (!this.unlocks.realPaymentsLive) throw new NotFoundException();
    await this.disclosureRate.assertWithinHourlyCap(payer.id, {
      scope: CREDIT_ORDER_STATUS_RATE_SCOPE,
      cap: this.config.PAYER_ORDER_STATUS_MAX_PER_HOUR,
    });
    const status = await this.unlocks.getCreditOrderStatus(payer.id, orderId);
    if (!status) throw new NotFoundException();
    return status;
  }
}

/**
 * #2749 item 9 — the digest an order's `Idempotency-Key` is bound to: every field of the body
 * (pack, price confirmation, origin, origin posting), in a fixed order, absent fields as null.
 * A sha256 hex digest of ids and codes only — no PII is in the body, and none is stored.
 */
export function creditOrderFingerprint(dto: CreateCreditOrderDto): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        dto.pack_code,
        dto.expected_price_inr ?? null,
        dto.origin ?? null,
        dto.origin_job_posting_id ?? null,
      ]),
    )
    .digest("hex");
}
