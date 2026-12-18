import "reflect-metadata";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { type INestApplication, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterEach, describe, expect, it } from "vitest";
import type { ServerConfig } from "@badabhai/config";
import { AllExceptionsFilter } from "../common/filters/all-exceptions.filter";
import { SubjectRateLimit } from "../common/rate-limit/subject-rate-limit.service";
import { SERVER_CONFIG } from "../config/config.module";
import { PostingTradesService } from "../posting-trades/posting-trades.service";
import { CampusCallAuditRepository } from "./campus-call-audit.repository";
import {
  CampusMatchSkillsSchema,
  CampusTradeCatalogueSchema,
  CampusTradeFormSchema,
} from "./campus-link.contract";
import { CampusServiceGuard } from "./campus-service.guard";
import { CampusTradesController } from "./campus-trades.controller";
import { toCampusMatchSkills } from "./campus-match-skills.mapper";
import * as examples from "./campus-link.examples";

/**
 * #3204 B1 — the trade catalogue on the Campus link over HTTP: the real controller, the real guard
 * and the api's exception filter, with a stand-in `PostingTradesService`. The vitest setup emits
 * no `design:paramtypes`, so the harness declares the constructor types `nest build` emits.
 */
describe("the Campus trade catalogue routes over HTTP (#3204 B1)", () => {
  const TOKEN = "campus-trades-http-token-0123456789";
  const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  /** The released trades the stand-in serves: `cnc_turner` on, `vmc_milling` declared but off. */
  const RELEASED = new Set(["cnc_turner"]);

  async function boot(linkEnabled = true) {
    const config = {
      NODE_ENV: "test",
      CAMPUS_LINK_ENABLED: linkEnabled,
      CAMPUS_SERVICE_TOKEN_SHA256S: [sha256(TOKEN)],
      CAMPUS_SERVICE_ALLOWED_IPS: ["127.0.0.1"],
      CAMPUS_SERVICE_MAX_PER_MINUTE: 600,
    } as ServerConfig;
    const calls: string[] = [];
    const trades = {
      catalogue: async () => {
        calls.push("catalogue");
        return examples.TRADE_CATALOGUE_EXAMPLE.trades;
      },
      detail: async (roleKind: string) => {
        calls.push(`detail:${roleKind}`);
        if (!RELEASED.has(roleKind)) return null;
        const { form_version: _v, ladder, ...rest } = examples.TRADE_FORM_EXAMPLE;
        return {
          ...rest,
          pack_id: "qp_cnc_turning",
          ladder: ladder.map((r) => ({
            rung: r.rung,
            monthsFloor: r.months_floor,
            evidence: r.evidence,
            confirmed: r.confirmed,
            priceTier: "lower",
          })),
        };
      },
    } as unknown as PostingTradesService;

    Reflect.defineMetadata(
      "design:paramtypes",
      [Object, CampusCallAuditRepository, SubjectRateLimit],
      CampusServiceGuard,
    );
    Reflect.defineMetadata("design:paramtypes", [PostingTradesService], CampusTradesController);

    @Module({
      controllers: [CampusTradesController],
      providers: [
        { provide: SERVER_CONFIG, useValue: config },
        { provide: CampusCallAuditRepository, useValue: { record: async () => undefined } },
        { provide: SubjectRateLimit, useValue: { assertWithinMinuteCap: async () => {} } },
        { provide: PostingTradesService, useValue: trades },
      ],
    })
    class HarnessModule {}

    app = await NestFactory.create(HarnessModule, { logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0, "127.0.0.1");
    const { port } = app.getHttpServer().address() as AddressInfo;
    return { base: `http://127.0.0.1:${port}/internal/campus/v1`, calls };
  }

  const headers = { "x-service-token": TOKEN };

  it("serves the catalogue exactly as the published example, version included", async () => {
    const { base, calls } = await boot();
    const res = await fetch(`${base}/trades/catalogue`, { headers });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(CampusTradeCatalogueSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual(examples.TRADE_CATALOGUE_EXAMPLE);
    // "catalogue" is the route, never a role kind.
    expect(calls).toEqual(["catalogue"]);
  });

  it("serves the matching taxonomy from the single source (#3301)", async () => {
    const { base, calls } = await boot();
    const res = await fetch(`${base}/match-skills`, { headers });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(CampusMatchSkillsSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual(toCampusMatchSkills());
    expect(calls).toEqual([]);
  });

  it("refuses a wrong token before serving match-skills (#3301)", async () => {
    const { base } = await boot();
    const res = await fetch(`${base}/match-skills`, {
      headers: { "x-service-token": "not-the-campus-token-0000000000" },
    });
    expect(res.status).toBe(401);
  });

  it("serves one released trade's form, without the price tier, as the published example", async () => {
    const { base } = await boot();
    const res = await fetch(`${base}/trades/cnc_turner`, { headers });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(CampusTradeFormSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual(examples.TRADE_FORM_EXAMPLE);
  });

  it("answers 404 for a trade switched off, an unknown one and a malformed one", async () => {
    const { base, calls } = await boot();
    expect((await fetch(`${base}/trades/vmc_milling`, { headers })).status).toBe(404);
    expect((await fetch(`${base}/trades/no_such_trade`, { headers })).status).toBe(404);
    expect((await fetch(`${base}/trades/CNC-Turner`, { headers })).status).toBe(404);
    // The malformed kind never reaches the service.
    expect(calls).toEqual(["detail:vmc_milling", "detail:no_such_trade"]);
  });

  it("refuses a wrong token with 401 before the service runs", async () => {
    const { base, calls } = await boot();
    const res = await fetch(`${base}/trades/catalogue`, {
      headers: { "x-service-token": "not-the-campus-token-0000000000" },
    });
    expect(res.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("is a neutral 404 while the Campus link is off", async () => {
    const { base, calls } = await boot(false);
    expect((await fetch(`${base}/trades/catalogue`, { headers })).status).toBe(404);
    expect((await fetch(`${base}/trades/cnc_turner`, { headers })).status).toBe(404);
    expect((await fetch(`${base}/match-skills`, { headers })).status).toBe(404);
    expect(calls).toEqual([]);
  });
});
