import "reflect-metadata";
import { createHash } from "node:crypto";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import {
  PayerContactQuotesSchema,
  PayerCreditOrderIdSchema,
  PayerRequestUnlockSchema,
} from "./payer-unlocks.dto";
import { PAYMENT_ORDER_ORIGINS } from "@badabhai/types";
import { CreateCreditOrderSchema } from "../unlocks/razorpay-webhook.dto";
import type { Request } from "express";
import { RequestIdempotency } from "../common/idempotency/request-idempotency.service";
import { caught, renderedError } from "../common/idempotency/replay-fidelity.test-support";
import { assertExpectedPrice } from "../pricing/charge-price";
import {
  CREDIT_ORDER_RATE_SCOPE,
  FREE_PACK_RATE_SCOPE,
  PayerUnlocksController,
  creditOrderFingerprint,
} from "./payer-unlocks.controller";
import type { AuthenticatedPayer } from "../payers/payer-auth.guard";
import type { RequestContext } from "../common/request-context";

/** A request carrying no `Idempotency-Key` — the unguarded path every legacy case takes. */
const NO_KEY = { header: () => undefined } as unknown as Request;

/** A request carrying one, so a case can exercise the real dedupe. */
const withKey = (key: string): Request =>
  ({ header: (n: string) => (n.toLowerCase() === "idempotency-key" ? key : undefined) }) as unknown as Request;

const PAYER_A: AuthenticatedPayer = { id: "aaaaaaaa-0000-4000-8000-000000000001", sid: "sid-a", role: "employer" };
const CTX: RequestContext = {
  correlationId: "11111111-1111-4111-8111-111111111111",
  requestId: "req-1",
};
const WORKER = "cccccccc-0000-4000-8000-000000000003";
/** The config values the controller reads: the order-status cap (#3170), the purchase cap (PL-K24). */
const TEST_CONFIG = {
  PAYER_ORDER_STATUS_MAX_PER_HOUR: 600,
  PAYER_CREDIT_PURCHASE_MAX_PER_HOUR: 20,
} as never;
const UNLOCK = "dddddddd-0000-4000-8000-000000000004";

function makeCtrl() {
  const unlocks = {
    requestUnlock: vi.fn(async () => ({ ok: true })),
    reveal: vi.fn(async () => ({ channel: "in_app_relay" })),
    listByPayer: vi.fn(async () => ({ unlocks: [] })),
    listOwnForPayer: vi.fn(async () => ({ unlocks: [] })),
    getCredits: vi.fn(async () => ({ payer_id: PAYER_A.id, balance: 0 })),
    getCreditLedger: vi.fn(async () => ({ payer_id: PAYER_A.id, ledger: [] })),
    purchaseCredits: vi.fn(async () => ({
      payer_id: PAYER_A.id,
      balance: 50,
      credits: 50,
      pack_code: "starter",
    })),
    // Real-payments seam. `realPaymentsLive` is a getter on the service; it is overridden
    // per-test where the LIVE posture is under test.
    realPaymentsLive: false,
    // #2749 item 10 — the route gates the controller asks. These doubles model a company the
    // `credit_checkout` rollout applies to whenever real payments are live (the posture every
    // pre-#2749 case here assumed); the full matrix is `credit-checkout-gates.test.ts`.
    isMockPackPurchaseOpen: vi.fn(
      async (_payerId: string): Promise<boolean> => !unlocks.realPaymentsLive,
    ),
    isRealCheckoutOpen: vi.fn(
      async (_payerId: string): Promise<boolean> => unlocks.realPaymentsLive,
    ),
    // #2749 PR 3: the handoff charges the GST-inclusive total (₹2,000 → ₹2,360).
    createCreditOrder: vi.fn(async () => ({
      orderRowId: "11111111-2222-4333-8444-555555555555",
      providerOrderId: "order_TEST1",
      keyId: "rzp_test_keyid",
      amountInr: 2360,
      amountPaise: 236000,
      currency: "INR",
      packCode: "pack_50",
      credits: 50,
      price: {
        taxablePaise: 200000,
        gstPaise: 36000,
        roundOffPaise: 0,
        totalPaise: 236000,
        gstRateBps: 1800,
      },
      validityDays: null,
    })),
    verifyCheckoutPayment: vi.fn(async () => ({
      verified: true as const,
      payer_id: PAYER_A.id,
      balance: 50,
      credits: 50,
      pack_code: "pack_50",
    })),
    // #3170 — the order-status read: the caller's own order, already settled.
    getCreditOrderStatus: vi.fn(
      async (): Promise<{
        order_id: string;
        status: string;
        credits: number;
        balance: number;
      } | null> => ({
        order_id: "order_TEST1",
        status: "paid",
        credits: 50,
        balance: 50,
      }),
    ),
  };
  const disclosureRate = { assertWithinHourlyCap: vi.fn(async () => undefined) };
  // #1046 — a PASS-THROUGH double. Every case in this file sends NO Idempotency-Key, which is
  // exactly the path where runOnce must run the work unchanged, so each assertion below keeps
  // testing the handler rather than the seam. The seam has its own suite, and the cases that
  // exercise it through this controller use the REAL one (see the #1046 describe).
  const idempotency = {
    runOnce: vi.fn(async (o: { work: () => Promise<unknown> }) => o.work()),
  };
  // #2749 part 4 — the invoice gate on a real order, passing unless a case arms it.
  const invoices = { assertCheckoutInvoiceable: vi.fn(async (): Promise<void> => undefined) };
  const ctrl = new PayerUnlocksController(
    unlocks as never,
    disclosureRate as never,
    idempotency as never,
    invoices as never,
    TEST_CONFIG,
  );
  return { ctrl, unlocks, disclosureRate, idempotency, invoices };
}

/**
 * XB-A at the payer boundary: every action is bound to the SESSION payer (`req.payer.id`)
 * and the request body never supplies a `payer_id`. Proves a payer cannot act under
 * another payer's id from the edge — the chokepoint ownership (reveal) is proven in
 * unlocks.service.test.ts.
 */
describe("PayerUnlocksController — identity from the session, never the body (ADR-0019 XB-A)", () => {
  let d: ReturnType<typeof makeCtrl>;
  beforeEach(() => {
    d = makeCtrl();
  });

  it("requestUnlock binds payer_id to the SESSION payer (the DTO carries no payer_id)", async () => {
    await d.ctrl.requestUnlock({ worker_id: WORKER, job_id: null }, PAYER_A, CTX);
    expect(d.unlocks.requestUnlock).toHaveBeenCalledWith(
      { payerId: PAYER_A.id, workerId: WORKER, jobId: null },
      CTX,
      "payer_owned",
    );
  });

  it("#1899: requestUnlock asks the chokepoint to enforce SESSION-payer ownership of job_id", async () => {
    const JOB = "dddddddd-0000-4000-8000-000000000004";
    await d.ctrl.requestUnlock({ worker_id: WORKER, job_id: JOB }, PAYER_A, CTX);
    expect(d.unlocks.requestUnlock).toHaveBeenCalledWith(
      { payerId: PAYER_A.id, workerId: WORKER, jobId: JOB },
      CTX,
      "payer_owned",
    );
  });

  it("reveal forwards the SESSION payer as the ownership key (expectedPayerId)", async () => {
    await d.ctrl.reveal(UNLOCK, PAYER_A, CTX);
    expect(d.unlocks.reveal).toHaveBeenCalledWith(UNLOCK, CTX, PAYER_A.id);
  });

  it("listOwn (payer-visible list, #2033) + ownCredits scope to the SESSION payer", async () => {
    await d.ctrl.listOwn(PAYER_A);
    expect(d.unlocks.listOwnForPayer).toHaveBeenCalledWith(PAYER_A.id);
    // The ops list (no visibility filter) is never what the payer route serves.
    expect(d.unlocks.listByPayer).not.toHaveBeenCalled();
    await d.ctrl.ownCredits(PAYER_A);
    expect(d.unlocks.getCredits).toHaveBeenCalledWith(PAYER_A.id);
  });

  it("creditsLedger scopes to the SESSION payer + passes the clamped limit (B4; no body/param payer_id)", async () => {
    // The only args are the token-derived payer id and the validated limit — nothing in the
    // request can select another payer's ledger (cross-payer isolation is the repo WHERE clause).
    await d.ctrl.creditsLedger({ limit: 25 }, PAYER_A);
    expect(d.unlocks.getCreditLedger).toHaveBeenCalledWith(PAYER_A.id, 25);
    expect(d.unlocks.getCreditLedger).toHaveBeenCalledTimes(1);
  });

  it("enforces the per-payer disclosure cap (XB-G) against the SESSION payer on request + reveal", async () => {
    await d.ctrl.requestUnlock({ worker_id: WORKER, job_id: null }, PAYER_A, CTX);
    await d.ctrl.reveal(UNLOCK, PAYER_A, CTX);
    expect(d.disclosureRate.assertWithinHourlyCap).toHaveBeenCalledWith(PAYER_A.id);
    expect(d.disclosureRate.assertWithinHourlyCap).toHaveBeenCalledTimes(2);
  });

  it("a tripped per-payer cap (XB-G) blocks the chokepoint (request never reaches UnlockService)", async () => {
    d.disclosureRate.assertWithinHourlyCap.mockRejectedValueOnce(new Error("429"));
    await expect(
      d.ctrl.requestUnlock({ worker_id: WORKER, job_id: null }, PAYER_A, CTX),
    ).rejects.toThrow();
    expect(d.unlocks.requestUnlock).not.toHaveBeenCalled();
  });

  it("buyPack binds payer_id to the SESSION payer (the body carries only pack_code)", async () => {
    const out = await d.ctrl.buyPack({ pack_code: "starter" }, PAYER_A, NO_KEY, CTX);
    expect(d.unlocks.purchaseCredits).toHaveBeenCalledWith(PAYER_A.id, "starter", CTX, undefined);
    expect(out).toEqual({ payer_id: PAYER_A.id, balance: 50, credits: 50, pack_code: "starter" });
  });

  it("#2085: buyPack forwards the confirmed expected_price_inr to the price check", async () => {
    await d.ctrl.buyPack({ pack_code: "starter", expected_price_inr: 2000 }, PAYER_A, NO_KEY, CTX);
    expect(d.unlocks.purchaseCredits).toHaveBeenCalledWith(PAYER_A.id, "starter", CTX, 2000);
  });

  it("buyPack on an UNKNOWN pack (service → null) throws a real 404 (NotFoundException)", async () => {
    d.unlocks.purchaseCredits.mockResolvedValueOnce(null as never);
    await expect(
      d.ctrl.buyPack({ pack_code: "nope" }, PAYER_A, NO_KEY, CTX),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  /**
   * GAP-PAY-04 — the mock grant and the real checkout must be MUTUALLY EXCLUSIVE.
   *
   * Both rows are asserted deliberately. A gate tested only for what it BLOCKS looks correct
   * while silently refusing legitimate traffic, and gets deleted the first time it does; the
   * PERMIT row is what proves the alpha path still works.
   */
  it("buyPack is a NEUTRAL 404 once PAYMENTS_ENABLE_REAL is live (no free credits beside the paywall)", async () => {
    d.unlocks.realPaymentsLive = true;
    await expect(
      d.ctrl.buyPack({ pack_code: "starter" }, PAYER_A, NO_KEY, CTX),
    ).rejects.toBeInstanceOf(NotFoundException);
    // The grant must not even be attempted — not merely discarded after the fact.
    expect(d.unlocks.purchaseCredits).not.toHaveBeenCalled();
  });

  it("buyPack still GRANTS while PAYMENTS_ENABLE_REAL is off (the alpha default is untouched)", async () => {
    d.unlocks.realPaymentsLive = false;
    const out = await d.ctrl.buyPack({ pack_code: "starter" }, PAYER_A, NO_KEY, CTX);
    expect(d.unlocks.purchaseCredits).toHaveBeenCalledWith(PAYER_A.id, "starter", CTX, undefined);
    expect(out).toMatchObject({ credits: 50 });
  });
});

/**
 * REAL-PAYMENT routes (Razorpay). Two properties matter at this boundary and nowhere else:
 * the payer is the SESSION payer (XB-A), and the routes are INERT until the launch gate is
 * flipped — a neutral 404, indistinguishable from a route that does not exist.
 */
describe("PayerUnlocksController — real-payment routes (order + verify)", () => {
  let d: ReturnType<typeof makeCtrl>;
  beforeEach(() => {
    d = makeCtrl();
  });

  it("createOrder + verifyPayment are a NEUTRAL 404 while PAYMENTS_ENABLE_REAL is off (the default)", async () => {
    // The service is never reached: no provider call, no order row, nothing observable.
    await expect(
      d.ctrl.createOrder({ pack_code: "pack_50" }, PAYER_A, NO_KEY, CTX),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      d.ctrl.verifyPayment(
        { razorpay_order_id: "order_1", razorpay_payment_id: "pay_1", razorpay_signature: "sig" },
        PAYER_A,
        CTX,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(d.unlocks.createCreditOrder).not.toHaveBeenCalled();
    expect(d.unlocks.verifyCheckoutPayment).not.toHaveBeenCalled();
  });

  describe("with real payments LIVE", () => {
    beforeEach(() => {
      d.unlocks.realPaymentsLive = true;
    });

    it("createOrder binds to the SESSION payer and forwards only the pack CODE (XB-A/XT5)", async () => {
      await d.ctrl.createOrder({ pack_code: "pack_50" }, PAYER_A, NO_KEY, CTX);
      expect(d.unlocks.createCreditOrder).toHaveBeenCalledWith(
        PAYER_A.id,
        "pack_50",
        CTX,
        undefined,
        { origin: undefined, jobPostingId: undefined },
      );
    });

    it("#2749 item 9: createOrder forwards the purchase origin and the posting id to the service", async () => {
      const POSTING = "eeeeeeee-0000-4000-8000-000000000005";
      await d.ctrl.createOrder(
        {
          pack_code: "pack_50",
          expected_price_inr: 2000,
          origin: "unlock_prompt",
          origin_job_posting_id: POSTING,
        },
        PAYER_A,
        NO_KEY,
        CTX,
      );
      expect(d.unlocks.createCreditOrder).toHaveBeenCalledWith(PAYER_A.id, "pack_50", CTX, 2000, {
        origin: "unlock_prompt",
        jobPostingId: POSTING,
      });
    });

    it("createOrder returns the public key ID + the GST-inclusive amounts + the price line, and NEVER a secret", async () => {
      const out = await d.ctrl.createOrder({ pack_code: "pack_50" }, PAYER_A, NO_KEY, CTX);
      expect(out).toEqual({
        order_id: "order_TEST1",
        key_id: "rzp_test_keyid",
        amount: 236000, // paise, for checkout.js — the total, GST included
        amount_inr: 2360, // the same total in ₹, for the UI
        currency: "INR",
        pack_code: "pack_50",
        credits: 50,
        price: {
          taxable_paise: 200000,
          gst_paise: 36000,
          round_off_paise: 0,
          total_paise: 236000,
          gst_rate_bps: 1800,
        },
        validity_days: null,
      });
      // Nothing in the response resembles a secret, and no internal row id leaks either.
      expect(JSON.stringify(out)).not.toMatch(/secret|whsec|11111111-2222/i);
    });

    it("#2749 part 4: createOrder asks the invoice gate for the SESSION payer before any order", async () => {
      await d.ctrl.createOrder({ pack_code: "pack_50" }, PAYER_A, NO_KEY, CTX);
      expect(d.invoices.assertCheckoutInvoiceable).toHaveBeenCalledWith(PAYER_A.id);
    });

    it("#2749 part 4: a refusal of the invoice gate creates no order (409 BILLING_DETAILS_REQUIRED, 503 INVOICES_UNAVAILABLE)", async () => {
      const refusals = [
        new ConflictException({ code: "BILLING_DETAILS_REQUIRED", message: "save them" }),
        new ServiceUnavailableException({ code: "INVOICES_UNAVAILABLE", message: "no seller" }),
      ];
      for (const refusal of refusals) {
        d.invoices.assertCheckoutInvoiceable.mockRejectedValueOnce(refusal as never);
        await expect(
          d.ctrl.createOrder({ pack_code: "pack_50" }, PAYER_A, NO_KEY, CTX),
        ).rejects.toBe(refusal);
      }
      expect(d.unlocks.createCreditOrder).not.toHaveBeenCalled();
      expect(d.idempotency.runOnce).not.toHaveBeenCalled();
    });

    it("#2749 part 4: the invoice gate is not asked while the real checkout is closed (still the neutral 404)", async () => {
      d.unlocks.realPaymentsLive = false;
      await expect(
        d.ctrl.createOrder({ pack_code: "pack_50" }, PAYER_A, NO_KEY, CTX),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(d.invoices.assertCheckoutInvoiceable).not.toHaveBeenCalled();
    });

    it("createOrder on an UNKNOWN pack is a 404 (a public catalog item, not a tenant oracle)", async () => {
      d.unlocks.createCreditOrder.mockResolvedValueOnce(null as never);
      await expect(
        d.ctrl.createOrder({ pack_code: "nope" }, PAYER_A, NO_KEY, CTX),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("verifyPayment binds to the SESSION payer and forwards the provider's three values", async () => {
      const out = await d.ctrl.verifyPayment(
        {
          razorpay_order_id: "order_1",
          razorpay_payment_id: "pay_1",
          razorpay_signature: "sig_1",
        },
        PAYER_A,
        CTX,
      );
      expect(d.unlocks.verifyCheckoutPayment).toHaveBeenCalledWith(
        PAYER_A.id, // never a body value
        { orderId: "order_1", paymentId: "pay_1", signature: "sig_1" },
        CTX,
      );
      expect(out).toEqual({
        payer_id: PAYER_A.id,
        balance: 50,
        credits: 50,
        pack_code: "pack_50",
      });
    });

    it("an UNVERIFIED result is a bare 404 — the same answer for a forged signature, an unknown order, and someone else's order", async () => {
      d.unlocks.verifyCheckoutPayment.mockResolvedValue({ verified: false } as never);
      const errs: unknown[] = [];
      for (const orderId of ["order_forged", "order_unknown", "order_other_tenant"]) {
        errs.push(
          await d.ctrl
            .verifyPayment(
              {
                razorpay_order_id: orderId,
                razorpay_payment_id: "pay_1",
                razorpay_signature: "sig",
              },
              PAYER_A,
              CTX,
            )
            .catch((e: unknown) => e),
        );
      }
      const messages = new Set(errs.map((e) => (e as Error).message));
      expect(errs.every((e) => e instanceof NotFoundException)).toBe(true);
      expect(messages.size).toBe(1); // byte-identical refusal — no oracle
    });
  });
});

/** In-memory Redis covering the three commands the seam uses, with NX semantics. */
function makeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    client: {
      async set(key: string, value: string, _m: string, _s: number, nx?: string) {
        if (nx === "NX") {
          if (store.has(key)) return null;
          store.set(key, value);
          return "OK";
        }
        store.set(key, value);
        return "OK";
      },
      async get(key: string) {
        return store.get(key) ?? null;
      },
    },
  };
}

function realSeam() {
  const redis = makeRedis();
  const pii = {
    // A REAL digest, not `hmac_${v}`. An echoing double would make the "never the raw header"
    // case below pass for the wrong reason — and that case exists precisely because an
    // unauthenticated-ish header must not land in a Redis key verbatim.
    hmac: (v: string) => createHash("sha256").update(v).digest("hex"),
    hashPhone: (v: string) => `phash_${v}`,
    encrypt: (v: string) => `enc(${v})`,
    decrypt: (v: string) => v.replace(/^enc\(|\)$/g, ""),
  };
  const queue = { client: Promise.resolve(redis.client) };
  return { seam: new RequestIdempotency(pii as never, queue as never), redis };
}

describe("#1046 — POST /payer/credits is idempotent on Idempotency-Key", () => {
  // THE BUG, AS REPORTED. The payer app posts `{pack_code}` with no key. On a 15s timeout the
  // server may already have committed the grant, but the app re-enables the Buy button, the
  // user taps again, and a second identical POST grants the pack a SECOND time — silently
  // corrupting a balance that is money. Nothing on the wire let the server tell the two apart.
  //
  // WHY A NATURAL KEY CANNOT FIX THIS, which is the reason it needs a client-supplied one.
  // `POST /payer/unlocks` — the route that SPENDS credits — is already idempotent by
  // `(payer, worker)`: a live grant is returned rather than debited twice. That works because
  // unlocking the same worker twice is meaningless. Buying the same pack twice is a legitimate
  // action, so there is no natural key here, and only the caller can say "this is the same
  // purchase" by reusing a key.
  //
  // These cases drive the REAL seam against an in-memory Redis, so the mutex, the replay and
  // the in-flight branch are exercised rather than described.

  function ctrlWithRealSeam() {
    const purchaseCredits = vi.fn(async (payerId: string, packCode: string) => ({
      payer_id: payerId,
      balance: 50,
      credits: 50,
      pack_code: packCode,
    }));
    const unlocks = {
      realPaymentsLive: false,
      purchaseCredits,
      // #2749 item 10 — the mock route's gate, modelled from the deployment half alone.
      isMockPackPurchaseOpen: async (): Promise<boolean> => !unlocks.realPaymentsLive,
    };
    const { seam, redis } = realSeam();
    const ctrl = new PayerUnlocksController(
      unlocks as never,
      { assertWithinHourlyCap: vi.fn(async () => undefined) } as never,
      seam,
      { assertCheckoutInvoiceable: async () => undefined } as never,
      TEST_CONFIG,
    );
    return { ctrl, unlocks, purchaseCredits, redis };
  }

  it("THE DOUBLE-GRANT: the same key twice grants ONCE and replays the original result", async () => {
    const { ctrl, purchaseCredits } = ctrlWithRealSeam();
    const req = withKey("purchase-1");

    const first = await ctrl.buyPack({ pack_code: "starter" }, PAYER_A, req, CTX);
    const second = await ctrl.buyPack({ pack_code: "starter" }, PAYER_A, req, CTX);

    expect(purchaseCredits).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it("a duplicate landing MID-FLIGHT is refused 409, and does NOT start a second grant", async () => {
    // THE CASE THE BUG IS ACTUALLY MADE OF. A timeout means the first attempt is still running,
    // so there is no stored result yet — a result cache alone would miss this entirely and let
    // the second grant through. Only the NX reservation taken BEFORE the work stops it.
    const { ctrl, unlocks } = ctrlWithRealSeam();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (unlocks.purchaseCredits as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await gate;
      return { payer_id: PAYER_A.id, balance: 50, credits: 50, pack_code: "starter" };
    });
    const req = withKey("purchase-2");

    const inflight = ctrl.buyPack({ pack_code: "starter" }, PAYER_A, req, CTX);
    await expect(
      ctrl.buyPack({ pack_code: "starter" }, PAYER_A, req, CTX),
    ).rejects.toBeInstanceOf(ConflictException);

    release();
    await inflight;
    expect(unlocks.purchaseCredits).toHaveBeenCalledTimes(1);
  });

  it("409 RATHER THAN AN OPTIMISTIC BALANCE — the seam must not invent a number", async () => {
    // The deliberate divergence from the OTP path, which CAN answer optimistically because
    // "a code is on its way" is honest. A guessed balance is not: the client would render a
    // figure that never existed, which is worse than the double-grant this prevents.
    const { ctrl, unlocks } = ctrlWithRealSeam();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (unlocks.purchaseCredits as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await gate;
      return { payer_id: PAYER_A.id, balance: 999, credits: 50, pack_code: "starter" };
    });
    const req = withKey("purchase-3");

    const inflight = ctrl.buyPack({ pack_code: "starter" }, PAYER_A, req, CTX);
    const err = await ctrl
      .buyPack({ pack_code: "starter" }, PAYER_A, req, CTX)
      .catch((e: ConflictException) => e);

    expect((err as ConflictException).getStatus()).toBe(409);
    // The advice copy may SAY "balance"; what it must never carry is a NUMBER a client could
    // render as one, or any field of the result shape.
    const body = JSON.stringify((err as ConflictException).getResponse());
    expect(body).not.toContain("999");
    expect(body).not.toMatch(/"balance"|"credits"|"pack_code"/);
    release();
    await inflight;
  });

  it("#2111: the mid-flight 409 says reason in_flight, with the message unchanged", async () => {
    const { ctrl, unlocks } = ctrlWithRealSeam();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (unlocks.purchaseCredits as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      await gate;
      return { payer_id: PAYER_A.id, balance: 50, credits: 50, pack_code: "starter" };
    });
    const req = withKey("purchase-if");
    const inflight = ctrl.buyPack({ pack_code: "starter" }, PAYER_A, req, CTX);
    const dup = await caught(ctrl.buyPack({ pack_code: "starter" }, PAYER_A, req, CTX));
    release();
    await inflight;
    expect(renderedError(dup)).toStrictEqual({
      statusCode: 409,
      error: "Conflict",
      message: "This purchase is already being processed; check your balance before trying again",
      reason: "in_flight",
    });
    expect(unlocks.purchaseCredits).toHaveBeenCalledTimes(1);
  });

  it("A SAME-TICK DEAD HEAT grants exactly once", async () => {
    const { ctrl, purchaseCredits } = ctrlWithRealSeam();
    const req = withKey("purchase-4");
    const results = await Promise.allSettled([
      ctrl.buyPack({ pack_code: "starter" }, PAYER_A, req, CTX),
      ctrl.buyPack({ pack_code: "starter" }, PAYER_A, req, CTX),
      ctrl.buyPack({ pack_code: "starter" }, PAYER_A, req, CTX),
    ]);
    expect(purchaseCredits).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("A DIFFERENT KEY IS A DIFFERENT PURCHASE — a genuine second buy still works", async () => {
    // The property that stops this becoming a bug of its own. A payer who really does want two
    // packs taps twice, the client mints two keys, and both grants happen.
    const { ctrl, purchaseCredits } = ctrlWithRealSeam();
    await ctrl.buyPack({ pack_code: "starter" }, PAYER_A, withKey("tap-1"), CTX);
    await ctrl.buyPack({ pack_code: "starter" }, PAYER_A, withKey("tap-2"), CTX);
    expect(purchaseCredits).toHaveBeenCalledTimes(2);
  });

  it("ANOTHER PAYER'S KEY IS NOT THIS PAYER'S KEY — the bucket is scoped by session payer", async () => {
    // A safety property, not bookkeeping: without the subject in the key, one tenant presenting
    // another's key would be served that tenant's stored purchase result.
    const { ctrl, purchaseCredits } = ctrlWithRealSeam();
    const PAYER_B: typeof PAYER_A = { ...PAYER_A, id: "bbbbbbbb-0000-4000-8000-000000000002" };
    const shared = withKey("same-key");
    await ctrl.buyPack({ pack_code: "starter" }, PAYER_A, shared, CTX);
    await ctrl.buyPack({ pack_code: "starter" }, PAYER_B, shared, CTX);
    expect(purchaseCredits).toHaveBeenCalledTimes(2);
    expect(purchaseCredits.mock.calls.map((c) => c[0])).toEqual([PAYER_A.id, PAYER_B.id]);
  });

  it("NO KEY, NO GUARD — an older client behaves exactly as before (§3)", async () => {
    // The header stays OPTIONAL. 400-ing a caller that omits a header it was never asked for
    // would be a breaking change to fix a bug that only affects callers who DO send one.
    const { ctrl, purchaseCredits } = ctrlWithRealSeam();
    await ctrl.buyPack({ pack_code: "starter" }, PAYER_A, NO_KEY, CTX);
    await ctrl.buyPack({ pack_code: "starter" }, PAYER_A, NO_KEY, CTX);
    expect(purchaseCredits).toHaveBeenCalledTimes(2);
  });

  it("AN UNKNOWN PACK replays its 404 rather than re-running the lookup", async () => {
    const { ctrl, unlocks } = ctrlWithRealSeam();
    (unlocks.purchaseCredits as ReturnType<typeof vi.fn>).mockResolvedValue(null as never);
    const req = withKey("purchase-5");
    await expect(ctrl.buyPack({ pack_code: "nope" }, PAYER_A, req, CTX)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(ctrl.buyPack({ pack_code: "nope" }, PAYER_A, req, CTX)).rejects.toMatchObject({
      status: 404,
    });
    expect(unlocks.purchaseCredits).toHaveBeenCalledTimes(1);
  });

  it("#2103: a replayed price_mismatch 409 carries the IDENTICAL structured body", async () => {
    const { ctrl, purchaseCredits } = ctrlWithRealSeam();
    // The REAL price guard, so the body under test is exactly what production throws.
    purchaseCredits.mockImplementationOnce(async () => {
      assertExpectedPrice(1, 299);
      throw new Error("unreachable");
    });
    const dto = { pack_code: "starter", expected_price_inr: 1 };
    const first = await caught(ctrl.buyPack(dto, PAYER_A, withKey("purchase-pm"), CTX));
    const replay = await caught(ctrl.buyPack(dto, PAYER_A, withKey("purchase-pm"), CTX));
    expect(purchaseCredits).toHaveBeenCalledTimes(1);
    expect(replay).toMatchObject({ status: 409 });
    expect(renderedError(replay)).toStrictEqual(renderedError(first));
    expect(renderedError(replay)).toMatchObject({
      reason: "price_mismatch",
      expected_price_inr: 1,
      current_price_inr: 299,
    });
  });

  it("#2103: a replayed 404 (unknown pack) renders the SAME error body as the first", async () => {
    const { ctrl, unlocks } = ctrlWithRealSeam();
    (unlocks.purchaseCredits as ReturnType<typeof vi.fn>).mockResolvedValue(null as never);
    const first = await caught(ctrl.buyPack({ pack_code: "nope" }, PAYER_A, withKey("p-404"), CTX));
    const replay = await caught(ctrl.buyPack({ pack_code: "nope" }, PAYER_A, withKey("p-404"), CTX));
    expect(renderedError(replay)).toStrictEqual(renderedError(first));
  });

  it("THE REAL-PAYMENTS 404 IS NOT STORED — it is a config gate, not a request outcome", async () => {
    // Storing it would pin that answer for the whole window, so a payer who tapped during a
    // config flip would keep being told the route does not exist for three minutes after it did.
    const { ctrl, unlocks, purchaseCredits } = ctrlWithRealSeam();
    const req = withKey("purchase-6");

    unlocks.realPaymentsLive = true;
    await expect(ctrl.buyPack({ pack_code: "starter" }, PAYER_A, req, CTX)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(purchaseCredits).not.toHaveBeenCalled();

    unlocks.realPaymentsLive = false;
    const out = await ctrl.buyPack({ pack_code: "starter" }, PAYER_A, req, CTX);
    expect(out).toMatchObject({ credits: 50 });
    expect(purchaseCredits).toHaveBeenCalledTimes(1);
  });

  it("the Redis key carries the payer and the HASHED client key, never the raw header", async () => {
    const { ctrl, redis } = ctrlWithRealSeam();
    await ctrl.buyPack({ pack_code: "starter" }, PAYER_A, withKey("secret-key-value"), CTX);
    const keys = [...redis.store.keys()];
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain(`payer_idem:credits_purchase:${PAYER_A.id}:`);
    expect(keys[0]).not.toContain("secret-key-value");
  });
});

describe("#1899 — a MALFORMED job_id is refused at the boundary (400), never reaching the chokepoint", () => {
  // Syntax, not existence: the 400 is decided by the string alone, identical for every caller and
  // every database state, so it is no id oracle. Unknown / foreign WELL-FORMED ids get the
  // chokepoint's neutral 200 body instead (unlocks.service.test.ts).
  const pipe = new ZodValidationPipe(PayerRequestUnlockSchema);
  const WORKER_ID = "cccccccc-0000-4000-8000-000000000003";

  it.each(["not-a-uuid", "", "1; drop table jobs", 42])("rejects job_id=%j", (jobId) => {
    expect(() => pipe.transform({ worker_id: WORKER_ID, job_id: jobId })).toThrow(BadRequestException);
  });

  it("accepts an absent or null job_id as null (no reference)", () => {
    expect(pipe.transform({ worker_id: WORKER_ID })).toEqual({ worker_id: WORKER_ID, job_id: null });
    expect(pipe.transform({ worker_id: WORKER_ID, job_id: null })).toEqual({
      worker_id: WORKER_ID,
      job_id: null,
    });
  });
});

describe("#2749 item 9 — POST /payer/credits/order is idempotent on Idempotency-Key", () => {
  // A retried order call (a double tap, a lost response on a weak link) used to create a SECOND
  // Razorpay order. Under one key it now runs once: the retry replays the first handoff — the same
  // provider order — and the service (which calls Razorpay) is never reached a second time.
  function orderCtrl() {
    let n = 0;
    const handoff = () => {
      n += 1;
      return {
        orderRowId: `11111111-2222-4333-8444-00000000000${n}`,
        providerOrderId: `order_TEST${n}`,
        keyId: "rzp_test_keyid",
        amountInr: 1179,
        amountPaise: 117900,
        currency: "INR",
        packCode: "pack_starter",
        credits: 20,
        price: {
          taxablePaise: 99900,
          gstPaise: 18000,
          roundOffPaise: 0,
          totalPaise: 117900,
          gstRateBps: 1800,
        },
        validityDays: 30,
      };
    };
    const createCreditOrder = vi.fn(async () => handoff());
    const unlocks = {
      realPaymentsLive: true,
      createCreditOrder,
      // #2749 item 10 — a company in the rollout: open exactly while real payments are live.
      isRealCheckoutOpen: async (): Promise<boolean> => unlocks.realPaymentsLive,
    };
    const { seam, redis } = realSeam();
    const ctrl = new PayerUnlocksController(
      unlocks as never,
      { assertWithinHourlyCap: vi.fn(async () => undefined) } as never,
      seam,
      { assertCheckoutInvoiceable: async () => undefined } as never,
      TEST_CONFIG,
    );
    return { ctrl, unlocks, createCreditOrder, redis, handoff };
  }

  it("the same key twice creates ONE provider order and replays the same handoff", async () => {
    const { ctrl, createCreditOrder } = orderCtrl();
    const req = withKey("order-1");
    const first = await ctrl.createOrder({ pack_code: "pack_starter" }, PAYER_A, req, CTX);
    const second = await ctrl.createOrder({ pack_code: "pack_starter" }, PAYER_A, req, CTX);
    expect(createCreditOrder).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
    expect(second).toMatchObject({ order_id: "order_TEST1", amount: 117900, validity_days: 30 });
  });

  it("a duplicate while the first is still running is a 409 in_flight, never a second order", async () => {
    const { ctrl, createCreditOrder, handoff } = orderCtrl();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    createCreditOrder.mockImplementationOnce(async () => {
      await gate;
      return handoff();
    });
    const req = withKey("order-2");
    const inflight = ctrl.createOrder({ pack_code: "pack_starter" }, PAYER_A, req, CTX);
    const err = await caught(ctrl.createOrder({ pack_code: "pack_starter" }, PAYER_A, req, CTX));
    expect(err).toBeInstanceOf(ConflictException);
    expect(renderedError(err as ConflictException)).toMatchObject({ reason: "in_flight" });
    release();
    await inflight;
    expect(createCreditOrder).toHaveBeenCalledTimes(1);
  });

  it("the same key with a DIFFERENT body is a 422 idempotency_key_reused — never the first order replayed", async () => {
    const { ctrl, createCreditOrder } = orderCtrl();
    const req = withKey("order-reused");
    const first = await ctrl.createOrder({ pack_code: "pack_starter" }, PAYER_A, req, CTX);
    for (const other of [
      { pack_code: "pack_big" },
      { pack_code: "pack_starter", origin: "dashboard" as const },
      { pack_code: "pack_starter", origin_job_posting_id: "eeeeeeee-0000-4000-8000-000000000005" },
      { pack_code: "pack_starter", expected_price_inr: 999 },
    ]) {
      const err = await caught(ctrl.createOrder(other, PAYER_A, req, CTX));
      expect((err as UnprocessableEntityException).getStatus(), JSON.stringify(other)).toBe(422);
      expect(renderedError(err)).toMatchObject({ reason: "idempotency_key_reused" });
    }
    expect(createCreditOrder).toHaveBeenCalledTimes(1);
    // The original body under the key still replays the original order.
    expect(await ctrl.createOrder({ pack_code: "pack_starter" }, PAYER_A, req, CTX)).toEqual(first);
  });

  it("the body fingerprint covers every field and nothing else: same body → same digest", () => {
    const a = creditOrderFingerprint({ pack_code: "pack_starter" });
    expect(creditOrderFingerprint({ pack_code: "pack_starter" })).toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(creditOrderFingerprint({ pack_code: "pack_starter", origin: "other" })).not.toBe(a);
    expect(creditOrderFingerprint({ pack_code: "pack_starter", expected_price_inr: 999 })).not.toBe(
      a,
    );
  });

  it("NO key keeps the old behaviour (each call is a new order) — the header is optional", async () => {
    const { ctrl, createCreditOrder } = orderCtrl();
    const a = await ctrl.createOrder({ pack_code: "pack_starter" }, PAYER_A, NO_KEY, CTX);
    const b = await ctrl.createOrder({ pack_code: "pack_starter" }, PAYER_A, NO_KEY, CTX);
    expect(createCreditOrder).toHaveBeenCalledTimes(2);
    expect(a.order_id).not.toBe(b.order_id);
  });

  it("keys are scoped per route and per SESSION payer: another payer's key, or the mock route's, never replays", async () => {
    const { ctrl, createCreditOrder, redis } = orderCtrl();
    const PAYER_B: AuthenticatedPayer = { ...PAYER_A, id: "bbbbbbbb-0000-4000-8000-000000000002" };
    await ctrl.createOrder({ pack_code: "pack_starter" }, PAYER_A, withKey("shared"), CTX);
    await ctrl.createOrder({ pack_code: "pack_starter" }, PAYER_B, withKey("shared"), CTX);
    expect(createCreditOrder).toHaveBeenCalledTimes(2);
    const keys = [...redis.store.keys()];
    expect(keys.every((k) => k.startsWith("payer_idem:credits_order:"))).toBe(true);
    expect(keys.some((k) => k.includes(PAYER_A.id))).toBe(true);
    expect(keys.some((k) => k.includes(PAYER_B.id))).toBe(true);
    expect(keys.join(" ")).not.toContain("shared"); // the raw header never lands in a key
  });

  it("the launch gate answers BEFORE the seam: no reservation while real payments are off", async () => {
    const { ctrl, unlocks, createCreditOrder, redis } = orderCtrl();
    unlocks.realPaymentsLive = false;
    await expect(
      ctrl.createOrder({ pack_code: "pack_starter" }, PAYER_A, withKey("order-off"), CTX),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(createCreditOrder).not.toHaveBeenCalled();
    expect(redis.store.size).toBe(0);
  });
});

describe("#2749 item 9 — the order body's origin fields are validated at the boundary", () => {
  const pipe = new ZodValidationPipe(CreateCreditOrderSchema);
  const POSTING = "eeeeeeee-0000-4000-8000-000000000005";

  it("accepts every PAYMENT_ORDER_ORIGINS value and a uuid posting id; both stay optional", () => {
    for (const origin of PAYMENT_ORDER_ORIGINS) {
      expect(pipe.transform({ pack_code: "pack_starter", origin })).toMatchObject({
        origin,
      });
    }
    expect(
      pipe.transform({ pack_code: "pack_starter", origin_job_posting_id: POSTING }),
    ).toMatchObject({ origin_job_posting_id: POSTING });
    expect(pipe.transform({ pack_code: "pack_starter" })).toEqual({
      pack_code: "pack_starter",
    });
  });

  it("refuses an origin outside the set, and a posting id that is not a uuid (400)", () => {
    for (const body of [
      { pack_code: "pack_starter", origin: "homepage" },
      { pack_code: "pack_starter", origin: "" },
      { pack_code: "pack_starter", origin_job_posting_id: "not-a-uuid" },
      { pack_code: "pack_starter", origin_job_posting_id: 42 },
    ]) {
      expect(() => pipe.transform(body), JSON.stringify(body)).toThrow(BadRequestException);
    }
  });
});

/**
 * #2749 item 10 (ADR-0065) — the controller asks the service's company gates with the SESSION
 * payer id (XB-A: never a body value) and answers the route's neutral 404 when closed, before the
 * idempotency seam and without touching the purchase. The gates' own table (rollout × real
 * payments) is credit-checkout-gates.test.ts.
 */
describe("PayerUnlocksController — the credit_checkout gates (#2749 item 10)", () => {
  let d: ReturnType<typeof makeCtrl>;
  beforeEach(() => {
    d = makeCtrl();
  });
  const VERIFY = {
    razorpay_order_id: "order_1",
    razorpay_payment_id: "pay_1",
    razorpay_signature: "sig",
  };

  it("each route asks its gate with the SESSION payer id; verify asks no rollout gate", async () => {
    await d.ctrl.buyPack({ pack_code: "pack_50" }, PAYER_A, NO_KEY, CTX);
    expect(d.unlocks.isMockPackPurchaseOpen).toHaveBeenCalledWith(PAYER_A.id);

    d.unlocks.realPaymentsLive = true;
    await d.ctrl.createOrder({ pack_code: "pack_50" }, PAYER_A, NO_KEY, CTX);
    await d.ctrl.verifyPayment(VERIFY, PAYER_A, CTX);
    // Only the ORDER asks the rollout; the verify is gated on real payments alone (#2749 review).
    expect(d.unlocks.isRealCheckoutOpen.mock.calls).toEqual([[PAYER_A.id]]);
  });

  it("a company the rules apply to: the free pack is the neutral 404 and nothing is granted", async () => {
    d.unlocks.isMockPackPurchaseOpen.mockResolvedValueOnce(false);
    await expect(
      d.ctrl.buyPack({ pack_code: "pack_50" }, PAYER_A, NO_KEY, CTX),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(d.unlocks.purchaseCredits).not.toHaveBeenCalled();
    expect(d.idempotency.runOnce).not.toHaveBeenCalled(); // decided before the seam
  });

  it("a company the rules do not apply to (or no longer apply to): no NEW order, but a paid order still verifies", async () => {
    d.unlocks.realPaymentsLive = true;
    d.unlocks.isRealCheckoutOpen.mockResolvedValue(false);
    await expect(
      d.ctrl.createOrder({ pack_code: "pack_50" }, PAYER_A, NO_KEY, CTX),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(d.unlocks.createCreditOrder).not.toHaveBeenCalled();
    expect(d.idempotency.runOnce).not.toHaveBeenCalled();
    // After a rollback (or a pilot row deleted) the buyer who already paid is still settled.
    await expect(d.ctrl.verifyPayment(VERIFY, PAYER_A, CTX)).resolves.toMatchObject({
      payer_id: PAYER_A.id,
    });
    expect(d.unlocks.verifyCheckoutPayment).toHaveBeenCalledTimes(1);
  });

  it("real payments off: verify is the neutral 404 whatever the rollout says", async () => {
    d.unlocks.realPaymentsLive = false;
    d.unlocks.isRealCheckoutOpen.mockResolvedValue(true);
    await expect(d.ctrl.verifyPayment(VERIFY, PAYER_A, CTX)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(d.unlocks.verifyCheckoutPayment).not.toHaveBeenCalled();
  });
});

/**
 * #2750 item 3 — the quote route: priced for the SESSION payer's company, never a body payer;
 * opens nothing, so it is off the disclosure cap; and the body is a bounded, unique id list.
 */
describe("PayerUnlocksController — the contact quote (#2750)", () => {
  it("binds the quote to the SESSION payer and passes the ids through; no disclosure cap", async () => {
    const d = makeCtrl();
    const quoteContacts = vi.fn(async () => ({ quotes: [], credits_available: 0 }));
    (d.unlocks as unknown as Record<string, unknown>).quoteContacts = quoteContacts;
    await d.ctrl.quoteContacts({ worker_ids: [WORKER] }, PAYER_A);
    expect(quoteContacts).toHaveBeenCalledWith(PAYER_A.id, [WORKER]);
    expect(d.disclosureRate.assertWithinHourlyCap).not.toHaveBeenCalled();
  });

  const pipe = new ZodValidationPipe(PayerContactQuotesSchema);
  const parse = (body: unknown) => pipe.transform(body);
  const id = (n: number) => `cccccccc-0000-4000-8000-${String(n).padStart(12, "0")}`;

  it("accepts 1 to 50 distinct worker ids", () => {
    expect(parse({ worker_ids: [WORKER] })).toEqual({ worker_ids: [WORKER] });
    expect(() => parse({ worker_ids: Array.from({ length: 50 }, (_, i) => id(i)) })).not.toThrow();
  });

  it.each([
    ["an empty list", { worker_ids: [] }],
    ["51 ids", { worker_ids: Array.from({ length: 51 }, (_, i) => id(i)) }],
    ["a repeated id", { worker_ids: [WORKER, WORKER] }],
    ["a malformed id", { worker_ids: ["not-a-uuid"] }],
    ["a payer id in the body", { worker_ids: [WORKER], payer_id: PAYER_A.id }],
  ])("refuses %s", (_label, body) => {
    expect(() => parse(body)).toThrow(BadRequestException);
  });
});

/**
 * #3170 (P-17) — `GET /payer/credits/orders/:orderId`, the read the website polls after checkout.
 * At this boundary: the live gate (the same neutral 404 as `/credits/verify`), the session payer
 * (XB-A), its own fail-closed bucket, and one neutral 404 for every "not yours / not there".
 */
describe("PayerUnlocksController — the credit order status (#3170)", () => {
  let d: ReturnType<typeof makeCtrl>;
  beforeEach(() => {
    d = makeCtrl();
  });

  it("is a NEUTRAL 404 while real payments are off, before the bucket or any read", async () => {
    await expect(d.ctrl.creditOrderStatus("order_TEST1", PAYER_A)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(d.disclosureRate.assertWithinHourlyCap).not.toHaveBeenCalled();
    expect(d.unlocks.getCreditOrderStatus).not.toHaveBeenCalled();
  });

  it("with real payments live: charges its own bucket, binds the SESSION payer and answers the shape", async () => {
    d.unlocks.realPaymentsLive = true;
    const out = await d.ctrl.creditOrderStatus("order_TEST1", PAYER_A);
    expect(d.disclosureRate.assertWithinHourlyCap).toHaveBeenCalledWith(PAYER_A.id, {
      scope: "payer_order_status",
      cap: 600,
    });
    expect(d.unlocks.getCreditOrderStatus).toHaveBeenCalledWith(PAYER_A.id, "order_TEST1");
    expect(out).toEqual({ order_id: "order_TEST1", status: "paid", credits: 50, balance: 50 });
  });

  it("an unknown order, another company's order and a non-pack order are the SAME neutral 404", async () => {
    d.unlocks.realPaymentsLive = true;
    d.unlocks.getCreditOrderStatus.mockResolvedValueOnce(null);
    const err = await d.ctrl.creditOrderStatus("order_OTHER", PAYER_A).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundException);
    // Byte-identical to the live-gate 404: no message that could tell the cases apart.
    expect((err as NotFoundException).getResponse()).toEqual(new NotFoundException().getResponse());
  });

  it("a throttled payer (or a Redis outage: fail closed) reaches no read", async () => {
    d.unlocks.realPaymentsLive = true;
    d.disclosureRate.assertWithinHourlyCap.mockRejectedValueOnce(new Error("429"));
    await expect(d.ctrl.creditOrderStatus("order_TEST1", PAYER_A)).rejects.toThrow("429");
    expect(d.unlocks.getCreditOrderStatus).not.toHaveBeenCalled();
  });

  it("the order id is bounded at the boundary (400), like razorpay_order_id on /credits/verify", () => {
    const pipe = new ZodValidationPipe(PayerCreditOrderIdSchema);
    expect(pipe.transform("order_TEST1")).toBe("order_TEST1");
    expect(() => pipe.transform("")).toThrow(BadRequestException);
    expect(() => pipe.transform("o".repeat(129))).toThrow(BadRequestException);
  });
});

/**
 * PL-K24 (P-79) — STARTING a purchase is capped per login per hour, each route on its own bucket,
 * charged after the route's own gate (a closed route stays its plain 404 and costs nothing) and
 * before anything is bought, invoiced or ordered.
 */
describe("PayerUnlocksController — the purchase caps (PL-K24)", () => {
  let d: ReturnType<typeof makeCtrl>;
  beforeEach(() => {
    d = makeCtrl();
  });

  it("a free pack charges its own bucket for the SESSION payer", async () => {
    await d.ctrl.buyPack({ pack_code: "starter" }, PAYER_A, NO_KEY, CTX);
    expect(d.disclosureRate.assertWithinHourlyCap).toHaveBeenCalledWith(PAYER_A.id, {
      scope: FREE_PACK_RATE_SCOPE,
      cap: 20,
    });
  });

  it("a tripped free-pack cap buys nothing", async () => {
    d.disclosureRate.assertWithinHourlyCap.mockRejectedValueOnce(new Error("429"));
    await expect(d.ctrl.buyPack({ pack_code: "starter" }, PAYER_A, NO_KEY, CTX)).rejects.toThrow(
      "429",
    );
    expect(d.unlocks.purchaseCredits).not.toHaveBeenCalled();
  });

  it("closed free packs stay the plain 404 and charge nothing", async () => {
    d.unlocks.realPaymentsLive = true;
    await expect(
      d.ctrl.buyPack({ pack_code: "starter" }, PAYER_A, NO_KEY, CTX),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(d.disclosureRate.assertWithinHourlyCap).not.toHaveBeenCalled();
  });

  it("a real order charges its own bucket, before the invoice check and the order", async () => {
    d.unlocks.realPaymentsLive = true;
    const seen: string[] = [];
    d.disclosureRate.assertWithinHourlyCap.mockImplementationOnce(async () => {
      seen.push("cap");
    });
    d.invoices.assertCheckoutInvoiceable.mockImplementationOnce(async () => {
      seen.push("invoice");
    });
    await d.ctrl.createOrder({ pack_code: "pack_50" }, PAYER_A, NO_KEY, CTX);
    expect(d.disclosureRate.assertWithinHourlyCap).toHaveBeenCalledWith(PAYER_A.id, {
      scope: CREDIT_ORDER_RATE_SCOPE,
      cap: 20,
    });
    expect(seen).toEqual(["cap", "invoice"]);
    expect(d.unlocks.createCreditOrder).toHaveBeenCalledTimes(1);
  });

  it("a tripped order cap creates no order and asks for no invoice check", async () => {
    d.unlocks.realPaymentsLive = true;
    d.disclosureRate.assertWithinHourlyCap.mockRejectedValueOnce(new Error("429"));
    await expect(
      d.ctrl.createOrder({ pack_code: "pack_50" }, PAYER_A, NO_KEY, CTX),
    ).rejects.toThrow("429");
    expect(d.invoices.assertCheckoutInvoiceable).not.toHaveBeenCalled();
    expect(d.unlocks.createCreditOrder).not.toHaveBeenCalled();
  });

  it("a closed checkout stays the plain 404 and charges nothing", async () => {
    await expect(
      d.ctrl.createOrder({ pack_code: "pack_50" }, PAYER_A, NO_KEY, CTX),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(d.disclosureRate.assertWithinHourlyCap).not.toHaveBeenCalled();
  });

  it("the two routes never share a bucket with each other or with the order-status reads", () => {
    expect(new Set([FREE_PACK_RATE_SCOPE, CREDIT_ORDER_RATE_SCOPE, "payer_order_status"]).size).toBe(3);
  });
});
