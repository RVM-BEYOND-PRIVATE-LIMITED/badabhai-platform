import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ForbiddenException } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { loadServerConfig, type ServerConfig } from "@badabhai/config";
import { createDbClient, employerProfiles, type DbClient } from "@badabhai/db";

import { PiiCryptoService } from "../common/pii-crypto.service";
import { EventsRepository } from "../events/events.repository";
import { EventsService } from "../events/events.service";
import type { FeatureRolloutService } from "../feature-rollout/feature-rollout.service";
import { PayersRepository } from "./payers.repository";
import { PayerPhoneProofsRepository } from "./payer-phone-proofs.repository";
import { PayerAccountService } from "./payer-account.service";
import { PayerCompanyProfileGuard } from "./payer-company-profile.guard";
import { PayerCompanyProfileRepository } from "./payer-company-profile.repository";
import { PayerOrgsRepository } from "./payer-orgs.repository";
import { PayerTenantScopeService } from "./payer-tenant-scope.service";
import { importCompanies } from "./campus-import/import-companies";
import { openBatch } from "./campus-import/import-ledger.repository";
import { readCampusBundle } from "./campus-import/read-bundle";
import { buildSyntheticBundle } from "./campus-import/synthetic-bundle";

/**
 * #3121 part A — the GSTIN reminder for companies moved from Campus, against a REAL Postgres (the
 * throwaway CI service, or a throwaway local database; never a shared one).
 *
 * The moved company is made by the REAL Campus import (`importCompanies`) from a synthetic bundle
 * whose company has no GSTIN, so the test sees exactly the record the switch-over writes. Then:
 *
 *  - the registration gate (`PayerCompanyProfileGuard`, switched on) lets it through: the gate asks
 *    for a company record, never for a GSTIN, so a moved company is reminded and never blocked;
 *  - `GET /payer/me` reads `registration_complete: true` and `gstin_missing: true`;
 *  - once its GSTIN is on file, `gstin_missing` is false;
 *  - a brand-new BadaBhai company with no record at all is still held by the gate (403) and reads
 *    `registration_complete: false`, `gstin_missing: false` (the registration form asks for it).
 */
const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

const TAG = randomUUID().slice(0, 8);
const BATCH_KEY = `gstin-reminder-${TAG}`;

describe.skipIf(!RUN)(
  "GSTIN reminder for moved companies against Postgres (#3121)",
  { timeout: 120_000 },
  () => {
    let client!: DbClient;
    let pii!: PiiCryptoService;
    let payers!: PayersRepository;
    let account!: PayerAccountService;
    let guard!: PayerCompanyProfileGuard;
    const extraPayers: string[] = [];

    beforeAll(async () => {
      client = createDbClient(DATABASE_URL, { max: 4 });
      const config: ServerConfig = loadServerConfig({ NODE_ENV: "test" });
      pii = new PiiCryptoService({
        PII_HASH_PEPPER: `gstin-reminder-${TAG}`,
        PII_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      } as unknown as ServerConfig);
      payers = new PayersRepository(client.db, pii);
      const events = new EventsService(new EventsRepository(client.db), config);
      const tenancy = new PayerTenantScopeService(config, new PayerOrgsRepository(client.db));
      const profiles = new PayerCompanyProfileRepository(client.db);
      account = new PayerAccountService(payers, events, tenancy, profiles);
      // The gate switched on for everyone: the rollout is the only stub.
      const rollout = { stateForPayer: async () => "on" } as unknown as FeatureRolloutService;
      guard = new PayerCompanyProfileGuard(tenancy, profiles, rollout);
    }, 60_000);

    afterAll(async () => {
      if (!client) return;
      const { sql } = client;
      try {
        const rows = await sql<{ target_id: string }[]>`
        SELECT r.target_id FROM company_import_rows r
          JOIN company_import_batches b ON b.id = r.batch_id
         WHERE b.batch_key = ${BATCH_KEY} AND r.kind = 'company' AND r.target_id IS NOT NULL`;
        const ids = [...new Set([...rows.map((r) => r.target_id), ...extraPayers])];
        await sql`
        DELETE FROM company_import_rows
         WHERE batch_id IN (SELECT id FROM company_import_batches WHERE batch_key = ${BATCH_KEY})`;
        await sql`DELETE FROM company_import_batches WHERE batch_key = ${BATCH_KEY}`;
        await sql`
        DELETE FROM events
         WHERE event_name = 'admin.payer_test_account_marked' AND payload->>'payer_id' = ANY(${ids}::text[])`;
        await sql`DELETE FROM employer_profiles WHERE payer_id = ANY(${ids}::uuid[])`;
        await sql`DELETE FROM payers WHERE id = ANY(${ids}::uuid[])`;
      } finally {
        await sql.end({ timeout: 5 });
      }
    });

    /** A request through the gate for a gated portal route, as `payerId`. */
    function gate(payerId: string): Promise<boolean> {
      const ctx = {
        switchToHttp: () => ({
          getRequest: () => ({
            method: "GET",
            path: "/payer/credits",
            payer: { id: payerId, sid: "s" },
          }),
        }),
      } as never;
      return guard.canActivate(ctx);
    }

    /** One company moved from Campus by the real import, with no GSTIN in its Campus record. */
    async function moveOneCompany(): Promise<string> {
      const { manifest, texts } = buildSyntheticBundle({ companies: 1, seed: `gstin-${TAG}` });
      const files = new Map<string, Buffer>([
        [join("/b", "manifest.json"), Buffer.from(JSON.stringify(manifest))],
        ...Object.entries(texts).map(
          ([n, t]) => [join("/b", n), Buffer.from(t)] as [string, Buffer],
        ),
      ]);
      const bundle = readCampusBundle("/b", (p) => {
        const bytes = files.get(p);
        if (!bytes) throw new Error("ENOENT");
        return bytes;
      });
      expect(bundle.companies[0]?.gst?.gstin ?? null).toBeNull();
      const batch = await openBatch(client.db, {
        batchKey: BATCH_KEY,
        bundleFormat: bundle.manifest.format,
        bundleVersion: bundle.manifest.version,
        bundleGeneratedAt: new Date(bundle.manifest.generated_at),
        manifestSha256: bundle.manifestSha256,
        isTest: true,
        runBy: "db-test",
        manifestCounts: bundle.manifest.counts,
      });
      const summary = await importCompanies(
        {
          db: client.db,
          pii,
          payers,
          phoneProofs: new PayerPhoneProofsRepository(client.db),
          events: new EventsService(
            new EventsRepository(client.db),
            loadServerConfig({ NODE_ENV: "test" }),
          ),
        },
        batch,
        bundle,
        { agentSourceIds: new Set<string>(), testReason: "pilot_test" },
      );
      expect(summary.created).toBe(1);
      const [payerId] = [...summary.placed.values()];
      return payerId!;
    }

    let moved!: string;

    it("a company moved from Campus with no GSTIN passes the switched-on gate and is reminded", async () => {
      moved = await moveOneCompany();
      const [record] = await client.db
        .select({ gst: employerProfiles.gstNumberEnc })
        .from(employerProfiles)
        .where(eq(employerProfiles.payerId, moved));
      expect(record).toEqual({ gst: null });

      await expect(gate(moved)).resolves.toBe(true);
      const me = await account.getOwnAccount(moved);
      expect(me.registration_complete).toBe(true);
      expect(me.gstin_missing).toBe(true);
    });

    it("the same moved company with its GSTIN on file gets no reminder", async () => {
      const gstin = `27AAAPL${TAG.replace(/[^0-9]/g, "0")
        .slice(0, 4)
        .padEnd(4, "0")}C1Z5`;
      await client.db
        .update(employerProfiles)
        .set({ gstNumberEnc: pii.encrypt(gstin), gstNumberHash: pii.hashGstin(gstin) })
        .where(eq(employerProfiles.payerId, moved));

      await expect(gate(moved)).resolves.toBe(true);
      const me = await account.getOwnAccount(moved);
      expect(me.registration_complete).toBe(true);
      expect(me.gstin_missing).toBe(false);
    });

    it("a brand-new BadaBhai company with no record is still held by the gate", async () => {
      const { id } = await payers.create({ role: "employer", orgName: `New Co ${TAG}` });
      extraPayers.push(id);

      const err = await gate(id).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as ForbiddenException).getResponse()).toMatchObject({
        code: "COMPANY_PROFILE_INCOMPLETE",
      });
      const me = await account.getOwnAccount(id);
      expect(me.registration_complete).toBe(false);
      expect(me.gstin_missing).toBe(false);
    });
  },
);
