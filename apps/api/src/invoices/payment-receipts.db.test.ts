import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadServerConfig, type ServerConfig } from "@badabhai/config";
import { createDbClient, type DbClient, type Database } from "@badabhai/db";
import { PiiCryptoService } from "../common/pii-crypto.service";
import { EventsRepository } from "../events/events.repository";
import { EventsService } from "../events/events.service";
import type { TenantKey } from "../payers/payer-tenant-scope";
import { PaymentGateway } from "../unlocks/payment-gateway";
import { UnlocksRepository } from "../unlocks/unlocks.repository";
import { InvoiceDocumentsService } from "./invoice-documents.service";
import { InvoiceIssuer } from "./invoice-issuer.service";
import { InvoicesRepository } from "./invoices.repository";
import { InvoicesService } from "./invoices.service";
import { ReceiptIssuer } from "./receipt-issuer.service";
import { ReceiptsRepository } from "./receipts.repository";

/**
 * #3223 — payment receipts while the seller is not GST-registered, against real Postgres
 * (migration 0206).
 *
 *   RUN_DB_TESTS=1 pnpm --filter @badabhai/api test payment-receipts.db
 *
 * What only a real database proves, through the REAL gateway settle, the invoice issuer's hand-off,
 * the receipt issuer, the repositories and events (Razorpay faked):
 *  - a 0%-GST order settles into ONE receipt `RC/<FY>/<serial>` and NO invoice, with
 *    `receipt.issued` and never `invoice.issued`;
 *  - the receipt number is GAP-FREE: two settles take consecutive numbers;
 *  - the savepoint: with no receipt seller row a settle still grants the credits, issues nothing
 *    and records `payment.receipt_not_issued`; a test key issues nothing (`test_mode`);
 *  - a replayed settle issues nothing new; an 18% order still gets its GST invoice;
 *  - the checkout gate and the company's list read the receipt tables;
 *  - the CHECKs refuse a zero total and a second active receipt seller row.
 *
 * Every seller and buyer value is a FAKE fixture. The seller rows are the test's own: any active
 * one is set aside first and restored after.
 */
const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

const FAKE_SELLER_GSTIN = "06AAAAA0000A1Z6";

describe.skipIf(!RUN)(
  "payment receipts while not GST-registered (#3223) — against real Postgres",
  () => {
    let client: DbClient;
    let unlocks: UnlocksRepository;
    let gateway: PaymentGateway;
    let invoicesRepo: InvoicesRepository;
    let receiptsRepo: ReceiptsRepository;
    let issuer: InvoiceIssuer;
    let testIssuer: InvoiceIssuer;
    let service: InvoicesService;
    let documents: InvoiceDocumentsService;
    let receiptSellerId: string;
    let taxSellerId: string;
    let receiptSetAside: string[] = [];
    let taxSetAside: string[] = [];
    const T = randomUUID().slice(0, 8);
    const CTX = { correlationId: randomUUID(), requestId: `receipts-db-${T}` };
    const companies: string[] = [];

    const company = async (isTest = false): Promise<string> => {
      const id = randomUUID();
      companies.push(id);
      await client.sql`
      INSERT INTO payers (id, role, email_enc, email_hash, org_name_enc, status, is_test_account)
      VALUES (${id}::uuid, 'employer', ${`enc:3223-${T}-${id}`}, ${`hash:3223-${T}-${id}`},
              ${`enc:co-${T}`}, 'active', ${isTest})`;
      return id;
    };

    /** A real Starter order: at 0% (₹999, nothing added) or at 18% (₹1,179). */
    const order = async (payerId: string, gst: 0 | 1800 = 0) => {
      const providerOrderId = `order_${T}_${randomUUID().slice(0, 12)}`;
      const money =
        gst === 0
          ? {
              taxablePaise: 99_900,
              gstPaise: 0,
              roundOffPaise: 0,
              totalPaise: 99_900,
              gstRateBps: 0,
            }
          : {
              taxablePaise: 99_900,
              gstPaise: 18_000,
              roundOffPaise: 0,
              totalPaise: 117_900,
              gstRateBps: 1800,
            };
      const row = await unlocks.createPaymentOrder({
        payerId: payerId as TenantKey,
        packCode: "pack_starter",
        amountInr: money.totalPaise / 100,
        creditsGranted: 20,
        providerOrderId,
        money,
        creditValidityDays: 30,
      });
      return { providerOrderId, id: row.id };
    };

    /** Settle through the REAL gateway, the document issued in the settle (the service's hook). */
    const settle = (providerOrderId: string, which: InvoiceIssuer = issuer, paymentRef?: string) =>
      gateway.settleOrder(
        {
          providerOrderId,
          providerPaymentRef: paymentRef ?? `pay_${T}_${randomUUID().slice(0, 8)}`,
        },
        {
          onGranted: async (tx, o) => {
            await which.issueForSettledOrderWithinTx(tx as unknown as Database, o, CTX);
          },
        },
      );

    const receiptsOf = (orderId: string) =>
      client.sql<
        {
          id: string;
          receipt_number: string;
          total_paise: number;
          is_test: boolean;
          seller_legal_name: string;
        }[]
      >`
      SELECT id, receipt_number, total_paise, is_test, seller_legal_name
      FROM payment_receipts WHERE payment_order_id = ${orderId}::uuid`;
    const invoiceCount = async (orderId: string) =>
      Number(
        (
          await client.sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM invoices WHERE payment_order_id = ${orderId}::uuid`
        )[0]!.n,
      );
    const eventsOf = (name: string, orderId: string) =>
      client.sql<{ payload: Record<string, unknown> }[]>`
      SELECT payload FROM events WHERE event_name = ${name} AND payload->>'payment_order_id' = ${orderId}`;
    const balance = async (payerId: string): Promise<number> => {
      const [row] = await client.sql<{ balance: number }[]>`
      SELECT balance FROM payer_credits WHERE payer_id = ${payerId}::uuid`;
      return Number(row?.balance ?? 0);
    };
    const serialOf = (num: string): number => Number(num.split("/")[2]);
    const checkError = async (work: () => Promise<unknown>) => {
      try {
        await work();
        return null;
      } catch (err) {
        const e = err as { code?: string; constraint_name?: string };
        return { code: e.code, constraint: e.constraint_name };
      }
    };

    beforeAll(async () => {
      client = createDbClient(DATABASE_URL, { max: 8 });
      const config = {
        ...loadServerConfig({ NODE_ENV: "test" }),
        PAYMENTS_ENABLE_REAL: true,
        PAYMENTS_PROVIDER_KEY: "rzp_live_dbgate",
        PAYMENTS_PROVIDER_SECRET: "rzp_dbgate_key_secret",
        RAZORPAY_WEBHOOK_SECRET: "rzp_dbgate_webhook_secret",
        SELLER_GST_MODE: "unregistered",
      } as ServerConfig;
      const pii = new PiiCryptoService(config);
      const events = new EventsService(new EventsRepository(client.db), config);
      unlocks = new UnlocksRepository(client.db);
      const pricing = { getActiveCatalog: async () => Promise.reject(new Error("no catalogue")) };
      gateway = new PaymentGateway(unlocks, config, pricing as never, { isLive: true } as never);
      invoicesRepo = new InvoicesRepository(client.db);
      receiptsRepo = new ReceiptsRepository(client.db);
      const live = { PAYMENTS_PROVIDER_KEY: "rzp_live_dbgate" };
      const test = { PAYMENTS_PROVIDER_KEY: "rzp_test_dbgate" };
      issuer = new InvoiceIssuer(
        invoicesRepo,
        events,
        live,
        new ReceiptIssuer(receiptsRepo, invoicesRepo, events, live),
      );
      testIssuer = new InvoiceIssuer(
        invoicesRepo,
        events,
        test,
        new ReceiptIssuer(receiptsRepo, invoicesRepo, events, test),
      );
      const tenancy = { resolve: async (id: string) => ({ actorPayerId: id, tenantKey: id }) };
      documents = new InvoiceDocumentsService(
        invoicesRepo,
        {} as never,
        {} as never,
        pii,
        config,
        receiptsRepo,
      );
      service = new InvoicesService(
        invoicesRepo,
        tenancy as never,
        pii,
        events,
        documents,
        { PAYMENTS_PROVIDER_KEY: "rzp_live_dbgate", SELLER_GST_MODE: "unregistered" },
        receiptsRepo,
      );

      // The test's own seller rows: any active one is set aside first (restored in afterAll).
      receiptSetAside = (
        await client.sql<{ id: string }[]>`
        UPDATE seller_receipt_config SET is_active = false WHERE is_active RETURNING id`
      ).map((r) => r.id);
      const [rs] = await client.sql<{ id: string }[]>`
      INSERT INTO seller_receipt_config (legal_name, address)
      VALUES ('Fake Seller Private Limited', '1 Test Road, Testpur') RETURNING id`;
      receiptSellerId = rs!.id;
      taxSetAside = (
        await client.sql<{ id: string }[]>`
        UPDATE seller_tax_config SET is_active = false WHERE is_active RETURNING id`
      ).map((r) => r.id);
      const [ts] = await client.sql<{ id: string }[]>`
      INSERT INTO seller_tax_config
        (legal_name, gstin, pan, state_code, address, sac_code, invoice_prefix, credit_note_prefix)
      VALUES ('Fake Seller Private Limited', ${FAKE_SELLER_GSTIN}, 'AAAAA0000A', '06',
              '1 Test Road, Testpur', '998512', 'BB', 'CN')
      RETURNING id`;
      taxSellerId = ts!.id;
    });

    afterAll(async () => {
      if (!client) return;
      try {
        const { sql } = client;
        await sql`DELETE FROM events WHERE correlation_id = ${CTX.correlationId}::uuid`;
        for (const id of companies) {
          await sql`DELETE FROM payment_receipts WHERE payer_id = ${id}::uuid`;
          await sql`DELETE FROM invoices WHERE payer_id = ${id}::uuid`;
          await sql`DELETE FROM payer_billing_details WHERE payer_id = ${id}::uuid`;
          await sql`DELETE FROM credit_ledger WHERE payer_id = ${id}::uuid`;
          await sql`DELETE FROM credit_lots WHERE payer_id = ${id}::uuid`;
          await sql`DELETE FROM payment_orders WHERE payer_id = ${id}::uuid`;
          await sql`DELETE FROM payer_credits WHERE payer_id = ${id}::uuid`;
          await sql`DELETE FROM payers WHERE id = ${id}::uuid`;
        }
        await sql`DELETE FROM seller_receipt_config WHERE id = ${receiptSellerId}::uuid`;
        if (receiptSetAside.length > 0) {
          await sql`UPDATE seller_receipt_config SET is_active = true WHERE id = ${receiptSetAside[0]!}::uuid`;
        }
        await sql`DELETE FROM seller_tax_config WHERE id = ${taxSellerId}::uuid`;
        if (taxSetAside.length > 0) {
          await sql`UPDATE seller_tax_config SET is_active = true WHERE id = ${taxSetAside[0]!}::uuid`;
        }
      } finally {
        await client.sql.end({ timeout: 5 });
      }
    });

    it(
      "a 0% order settles into one RC receipt with the buyer snapshot, receipt.issued, and NO invoice",
      { timeout: 30_000 },
      async () => {
        const payer = await company(true);
        await service.putBillingDetails(
          payer,
          {
            state_code: "27",
            gstin: null,
            legal_name: "Fake Buyer Pvt Ltd",
            address: "2 Test Lane",
          },
          CTX,
        );
        // The gate passes: the receipt seller row and the billing details are there.
        await expect(service.assertCheckoutInvoiceable(payer)).resolves.toBeUndefined();

        const o = await order(payer);
        expect((await settle(o.providerOrderId)).outcome).toBe("granted");
        expect(await balance(payer)).toBe(20);

        const [rc] = await receiptsOf(o.id);
        expect(rc).toMatchObject({
          total_paise: 99_900,
          is_test: true,
          seller_legal_name: "Fake Seller Private Limited",
        });
        expect(rc!.receipt_number).toMatch(/^RC\/[0-9]{4}-[0-9]{2}\/[0-9]{4,}$/);
        expect(await invoiceCount(o.id)).toBe(0);
        expect(await eventsOf("invoice.issued", o.id)).toHaveLength(0);
        const issued = await eventsOf("receipt.issued", o.id);
        expect(issued).toHaveLength(1);
        expect(issued[0]!.payload).toMatchObject({
          receipt_id: rc!.id,
          total_paise: 99_900,
          is_test: true,
        });

        // The company sees it, and its PDF view decrypts the buyer it saved.
        const list = await service.listInvoices(payer);
        expect(list.invoices).toEqual([]);
        expect(list.receipts).toEqual([
          expect.objectContaining({
            id: rc!.id,
            receipt_number: rc!.receipt_number,
            total_paise: 99_900,
          }),
        ]);
        const row = await receiptsRepo.findReceiptForPayer(rc!.id, payer);
        expect(documents.receiptView(row!).buyer).toEqual({
          legalName: "Fake Buyer Pvt Ltd",
          address: "2 Test Lane",
        });
        // Another company cannot read it.
        expect(await receiptsRepo.findReceiptForPayer(rc!.id, await company())).toBeUndefined();

        // A replayed settle (same order, same payment) issues nothing new.
        await settle(o.providerOrderId);
        expect(await receiptsOf(o.id)).toHaveLength(1);
      },
    );

    it("two receipts take consecutive numbers (gap-free series)", { timeout: 30_000 }, async () => {
      const payer = await company();
      const a = await order(payer);
      const b = await order(payer);
      await settle(a.providerOrderId);
      await settle(b.providerOrderId);
      const [ra] = await receiptsOf(a.id);
      const [rb] = await receiptsOf(b.id);
      expect(serialOf(rb!.receipt_number)).toBe(serialOf(ra!.receipt_number) + 1);
    });

    it(
      "an 18% order in the same database still gets its GST invoice, never a receipt",
      { timeout: 30_000 },
      async () => {
        const payer = await company();
        const o = await order(payer, 1800);
        await settle(o.providerOrderId);
        expect(await invoiceCount(o.id)).toBe(1);
        expect(await receiptsOf(o.id)).toHaveLength(0);
      },
    );

    it(
      "a test key issues no receipt and no number: payment.receipt_not_issued test_mode",
      { timeout: 30_000 },
      async () => {
        const payer = await company();
        const o = await order(payer);
        expect((await settle(o.providerOrderId, testIssuer)).outcome).toBe("granted");
        expect(await receiptsOf(o.id)).toHaveLength(0);
        const [miss] = await eventsOf("payment.receipt_not_issued", o.id);
        expect(miss!.payload).toMatchObject({ reason: "test_mode" });
      },
    );

    it(
      "no receipt seller row: the credits are granted, no receipt, seller_not_configured; the gate refuses (503)",
      { timeout: 30_000 },
      async () => {
        const payer = await company();
        await service.putBillingDetails(payer, { state_code: "06" }, CTX);
        await client.sql`UPDATE seller_receipt_config SET is_active = false WHERE id = ${receiptSellerId}::uuid`;
        try {
          await expect(service.assertCheckoutInvoiceable(payer)).rejects.toMatchObject({
            status: 503,
            response: { code: "INVOICES_UNAVAILABLE" },
          });
          const o = await order(payer);
          expect((await settle(o.providerOrderId)).outcome).toBe("granted");
          expect(await balance(payer)).toBe(20);
          expect(await receiptsOf(o.id)).toHaveLength(0);
          const [miss] = await eventsOf("payment.receipt_not_issued", o.id);
          expect(miss!.payload).toMatchObject({ reason: "seller_not_configured" });
        } finally {
          await client.sql`UPDATE seller_receipt_config SET is_active = true WHERE id = ${receiptSellerId}::uuid`;
        }
      },
    );

    it("the CHECKs refuse a second active receipt seller row, a zero total and a bad prefix", async () => {
      expect(
        await checkError(
          () =>
            client.sql`INSERT INTO seller_receipt_config (legal_name, address) VALUES ('X', 'Y')`,
        ),
      ).toMatchObject({ code: "23505", constraint: "seller_receipt_config_one_active_uq" });
      expect(
        await checkError(
          () => client.sql`
          INSERT INTO seller_receipt_config (legal_name, address, receipt_prefix, is_active)
          VALUES ('X', 'Y', 'rc', false)`,
        ),
      ).toMatchObject({ code: "23514", constraint: "seller_receipt_config_prefix_chk" });
      const payer = await company();
      const o = await order(payer);
      expect(
        await checkError(
          () => client.sql`
          INSERT INTO payment_receipts
            (payment_order_id, payer_id, receipt_number, financial_year, issued_at,
             seller_legal_name, seller_address, description, total_paise)
          VALUES (${o.id}::uuid, ${payer}::uuid, 'RC/2099-00/0001', '2099-00', now(),
                  'X', 'Y', 'Z', 0)`,
        ),
      ).toMatchObject({ code: "23514", constraint: "payment_receipts_total_chk" });
    });
  },
);
