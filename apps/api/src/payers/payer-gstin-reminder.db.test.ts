import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ForbiddenException } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { loadServerConfig, type ServerConfig } from "@badabhai/config";
import { createDbClient, employerProfiles, events, type DbClient } from "@badabhai/db";

import { PiiCryptoService } from "../common/pii-crypto.service";
import type { RequestContext } from "../common/request-context";
import { EventsRepository } from "../events/events.repository";
import { EventsService } from "../events/events.service";
import type { FeatureRolloutService } from "../feature-rollout/feature-rollout.service";
import { PayersRepository } from "./payers.repository";
import { PayerPhoneProofsRepository } from "./payer-phone-proofs.repository";
import { PayerAccountService } from "./payer-account.service";
import { PayerCompanyProfileGuard } from "./payer-company-profile.guard";
import {
  PayerCompanyProfileRepository,
  TERMS_EVENT_SINCE,
} from "./payer-company-profile.repository";
import { PayerCompanyProfileService } from "./payer-company-profile.service";
import { PayerOrgsRepository } from "./payer-orgs.repository";
import { PayerTenantScopeService } from "./payer-tenant-scope.service";
import type { CampusBundle } from "./campus-import/bundle.schema";
import { importCompanies } from "./campus-import/import-companies";
import { openBatch } from "./campus-import/import-ledger.repository";
import { readCampusBundle } from "./campus-import/read-bundle";
import { buildSyntheticBundle } from "./campus-import/synthetic-bundle";

/**
 * #3121 part A — the company-details reminder for companies moved from Campus (and existing
 * BadaBhai companies with gaps), against a REAL Postgres (the throwaway CI service, or a
 * throwaway local database; never a shared one).
 *
 * The moved companies are made by the REAL Campus import (`importCompanies`) from synthetic
 * bundles with no GSTIN, so the test sees exactly what the switch-over writes:
 *
 *  - CREATED by the import: a record without GSTIN or head-office city/state. The switched-on
 *    registration gate (`PayerCompanyProfileGuard`) lets it through; `GET /payer/me` reads it as
 *    registered and lists `gst_number`, `hq_city`, `hq_state` and `terms_accepted`;
 *  - MATCHED by the import onto an account that never registered: NO record at all. The gate
 *    still lets it through (the import ledger names it), it reads as registered and is asked for
 *    every field; its first edit creates the record, and accepting the terms clears that item;
 *  - a brand-new BadaBhai company (no record, not moved) is still held (403) and lists nothing;
 *  - a registration made before `payer.terms_accepted` existed counts as accepted, an edit does not.
 */
const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

const TAG = randomUUID().slice(0, 8);
const BATCH_KEYS = [`gstin-created-${TAG}`, `gstin-matched-${TAG}`];
const CTX: RequestContext = { requestId: `req-${TAG}`, correlationId: randomUUID() };

describe.skipIf(!RUN)(
  "Company-details reminder for moved companies against Postgres (#3121)",
  { timeout: 120_000 },
  () => {
    let client!: DbClient;
    let pii!: PiiCryptoService;
    let payers!: PayersRepository;
    let eventsSvc!: EventsService;
    let profilesRepo!: PayerCompanyProfileRepository;
    let account!: PayerAccountService;
    let companyProfile!: PayerCompanyProfileService;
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
      eventsSvc = new EventsService(new EventsRepository(client.db), config);
      const tenancy = new PayerTenantScopeService(config, new PayerOrgsRepository(client.db));
      profilesRepo = new PayerCompanyProfileRepository(client.db);
      account = new PayerAccountService(payers, eventsSvc, tenancy, profilesRepo);
      companyProfile = new PayerCompanyProfileService(payers, profilesRepo, pii, eventsSvc);
      // The gate switched on for everyone: the rollout is the only stub.
      const rollout = { stateForPayer: async () => "on" } as unknown as FeatureRolloutService;
      guard = new PayerCompanyProfileGuard(tenancy, profilesRepo, rollout);
    }, 60_000);

    afterAll(async () => {
      if (!client) return;
      const { sql } = client;
      try {
        const rows = await sql<{ target_id: string }[]>`
        SELECT r.target_id FROM company_import_rows r
          JOIN company_import_batches b ON b.id = r.batch_id
         WHERE b.batch_key = ANY(${BATCH_KEYS}::text[]) AND r.kind = 'company' AND r.target_id IS NOT NULL`;
        const ids = [...new Set([...rows.map((r) => r.target_id), ...extraPayers])];
        await sql`
        DELETE FROM company_import_rows
         WHERE batch_id IN (SELECT id FROM company_import_batches WHERE batch_key = ANY(${BATCH_KEYS}::text[]))`;
        await sql`DELETE FROM company_import_batches WHERE batch_key = ANY(${BATCH_KEYS}::text[])`;
        await sql`DELETE FROM events WHERE subject_type = 'payer' AND subject_id = ANY(${ids}::uuid[])`;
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

    function bundleOf(seed: string, phones?: string[]): CampusBundle {
      const { manifest, texts } = buildSyntheticBundle({ companies: 1, seed, phones });
      const files = new Map<string, Buffer>([
        [join("/b", "manifest.json"), Buffer.from(JSON.stringify(manifest))],
        ...Object.entries(texts).map(
          ([n, t]) => [join("/b", n), Buffer.from(t)] as [string, Buffer],
        ),
      ]);
      return readCampusBundle("/b", (p) => {
        const bytes = files.get(p);
        if (!bytes) throw new Error("ENOENT");
        return bytes;
      });
    }

    /** One Campus company (no GSTIN) through the real import; returns the account and outcome. */
    async function moveOneCompany(
      batchKey: string,
      phones?: string[],
    ): Promise<{ payerId: string; created: number; matched: number }> {
      const bundle = bundleOf(`${batchKey}`, phones);
      expect(bundle.companies[0]?.gst?.gstin ?? null).toBeNull();
      const batch = await openBatch(client.db, {
        batchKey,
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
          events: eventsSvc,
          orgs: new PayerOrgsRepository(client.db),
        },
        batch,
        bundle,
        { agentSourceIds: new Set<string>(), testReason: "pilot_test" },
      );
      const [payerId] = [...summary.placed.values()];
      return { payerId: payerId!, created: summary.created, matched: summary.matched };
    }

    let created!: string;

    it("a company CREATED by the import, without a GSTIN, passes the gate and is asked only for what it lacks", async () => {
      const moved = await moveOneCompany(BATCH_KEYS[0]!);
      expect(moved.created).toBe(1);
      created = moved.payerId;
      const [record] = await client.db
        .select({ gst: employerProfiles.gstNumberEnc, hqCity: employerProfiles.hqCity })
        .from(employerProfiles)
        .where(eq(employerProfiles.payerId, created));
      expect(record).toEqual({ gst: null, hqCity: null });

      await expect(gate(created)).resolves.toBe(true);
      const me = await account.getOwnAccount(created);
      expect(me).toMatchObject({
        registration_complete: true,
        moved_from_campus: true,
        gstin_missing: true,
        profile_missing_fields: ["gst_number", "hq_city", "hq_state", "terms_accepted"],
      });
    });

    it("filling the GSTIN clears only the GSTIN reminder", async () => {
      const gstin = `27AAAPL${TAG.replace(/[^0-9]/g, "0")
        .slice(0, 4)
        .padEnd(4, "0")}C1Z5`;
      await companyProfile.updateOwnProfile(created, { gst_number: gstin }, CTX);

      await expect(gate(created)).resolves.toBe(true);
      const me = await account.getOwnAccount(created);
      expect(me.gstin_missing).toBe(false);
      expect(me.profile_missing_fields).toEqual(["hq_city", "hq_state", "terms_accepted"]);
    });

    it("a company MATCHED onto an account that never registered has no record, passes the gate, and is asked for everything", async () => {
      const digits = `6${String(Date.now()).slice(-9)}`;
      const existing = await payers.create({
        role: "employer",
        orgName: `Earlier Co ${TAG}`,
        phone: `+91${digits}`,
      });
      extraPayers.push(existing.id);

      const moved = await moveOneCompany(BATCH_KEYS[1]!, [digits]);
      expect(moved).toMatchObject({ payerId: existing.id, created: 0, matched: 1 });
      expect(await profilesRepo.hasProfileFor(existing.id)).toBe(false);

      await expect(gate(existing.id)).resolves.toBe(true);
      const me = await account.getOwnAccount(existing.id);
      expect(me).toMatchObject({
        registration_complete: true,
        moved_from_campus: true,
        gstin_missing: true,
        profile_missing_fields: [
          "gst_number",
          "phone",
          "contact_person",
          "hq_city",
          "hq_state",
          "industry",
          "company_size",
          "terms_accepted",
        ],
      });

      // Its first edit creates the record (one field at a time), and the terms clear that item.
      await companyProfile.updateOwnProfile(existing.id, { hq_city: "Faridabad" }, CTX);
      await companyProfile.acceptTerms(existing.id, CTX);
      await companyProfile.acceptTerms(existing.id, CTX); // idempotent: one event per company
      expect(await profilesRepo.hasProfileFor(existing.id)).toBe(true);
      const after = await account.getOwnAccount(existing.id);
      expect(after.profile_missing_fields).toEqual([
        "gst_number",
        "phone",
        "contact_person",
        "hq_state",
        "industry",
        "company_size",
      ]);
      const terms = await client.db
        .select({ id: events.id })
        .from(events)
        .where(eq(events.idempotencyKey, `payer.terms_accepted:${existing.id}`));
      expect(terms).toHaveLength(1);
    });

    it("a brand-new BadaBhai company (no record, not moved) is still held and lists nothing", async () => {
      const { id } = await payers.create({ role: "employer", orgName: `New Co ${TAG}` });
      extraPayers.push(id);

      const err = await gate(id).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as ForbiddenException).getResponse()).toMatchObject({
        code: "COMPANY_PROFILE_INCOMPLETE",
      });
      const me = await account.getOwnAccount(id);
      expect(me).toMatchObject({
        registration_complete: false,
        moved_from_campus: false,
        gstin_missing: false,
        profile_missing_fields: [],
      });
      // And it may not slip a partial record in through the edit route.
      await expect(
        companyProfile.updateOwnProfile(id, { hq_city: "Pune" }, CTX),
      ).rejects.toMatchObject({ status: 409 });
    });

    it("a registration made before the terms event existed counts as accepted; an edit does not", async () => {
      const registered = await payers.create({ role: "employer", orgName: `Old Reg ${TAG}` });
      const edited = await payers.create({ role: "employer", orgName: `Old Edit ${TAG}` });
      extraPayers.push(registered.id, edited.id);
      const before = new Date(TERMS_EVENT_SINCE.getTime() - 60_000);
      const legacy = (payerId: string, changed: string[]) => ({
        eventName: "payer.company_profile_completed",
        eventVersion: 1,
        occurredAt: before,
        actorType: "payer",
        actorId: payerId,
        subjectType: "payer",
        subjectId: payerId,
        correlationId: randomUUID(),
        payload: { payer_id: payerId, changed_fields: changed },
      });
      await client.db
        .insert(events)
        .values([
          legacy(registered.id, [
            "gst_number",
            "phone",
            "contact_person",
            "hq_city",
            "hq_state",
            "industry",
            "company_size",
            "hiring_locations",
          ]),
          legacy(edited.id, ["hq_city"]),
        ]);
      expect(await profilesRepo.termsAccepted(registered.id)).toBe(true);
      expect(await profilesRepo.termsAccepted(edited.id)).toBe(false);
    });
  },
);
