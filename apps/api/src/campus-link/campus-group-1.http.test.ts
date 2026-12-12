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
import { CampusCallAuditRepository } from "./campus-call-audit.repository";
import { CampusRefusal } from "./campus-errors";
import { CampusErrorBodySchema, CampusGroup1PageSchema } from "./campus-link.contract";
import * as examples from "./campus-link.examples";
import { CampusGroup1Controller } from "./campus-group-1.controller";
import { CampusGroup1Service } from "./campus-group-1.service";
import { CampusServiceGuard } from "./campus-service.guard";

/**
 * #3204 B5 — the Group 1 route over HTTP: the real controller, the real guard and the api's
 * exception filter, with a stand-in `CampusGroup1Service`. The vitest setup emits no
 * `design:paramtypes`, so the harness declares the constructor types `nest build` emits.
 */
describe("GET job-postings/:id/group-1-students over HTTP (#3204 B5)", () => {
  const TOKEN = "campus-group-1-http-token-0123456789";
  const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
  const KNOWN = examples.GROUP_1_PAGE_EXAMPLE.job_posting_id;
  const CLOSED = "9d1e2f3a-4b5c-4d6e-8f70-81a2b3c4d5e6";
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function boot(linkEnabled = true) {
    const config = {
      NODE_ENV: "test",
      CAMPUS_LINK_ENABLED: linkEnabled,
      CAMPUS_SERVICE_TOKEN_SHA256S: [sha256(TOKEN)],
      CAMPUS_SERVICE_ALLOWED_IPS: ["127.0.0.1"],
      CAMPUS_SERVICE_MAX_PER_MINUTE: 600,
    } as ServerConfig;
    const calls: { id: string; query: unknown }[] = [];
    const group1 = {
      list: async (id: string, query: unknown) => {
        calls.push({ id, query });
        if (id === CLOSED) throw new CampusRefusal("POSTING_NOT_OPEN", 409);
        if (id !== KNOWN) throw new CampusRefusal("POSTING_NOT_OPEN", 404);
        return examples.GROUP_1_PAGE_EXAMPLE;
      },
    } as unknown as CampusGroup1Service;

    Reflect.defineMetadata(
      "design:paramtypes",
      [Object, CampusCallAuditRepository, SubjectRateLimit],
      CampusServiceGuard,
    );
    Reflect.defineMetadata("design:paramtypes", [CampusGroup1Service], CampusGroup1Controller);

    @Module({
      controllers: [CampusGroup1Controller],
      providers: [
        { provide: SERVER_CONFIG, useValue: config },
        { provide: CampusCallAuditRepository, useValue: { record: async () => undefined } },
        { provide: SubjectRateLimit, useValue: { assertWithinMinuteCap: async () => {} } },
        { provide: CampusGroup1Service, useValue: group1 },
      ],
    })
    class HarnessModule {}

    app = await NestFactory.create(HarnessModule, { logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0, "127.0.0.1");
    const { port } = app.getHttpServer().address() as AddressInfo;
    return { base: `http://127.0.0.1:${port}/internal/campus/v1/job-postings`, calls };
  }

  const headers = { "x-service-token": TOKEN };

  it("answers the page: student_refs only, and the limit defaults to 500", async () => {
    const { base, calls } = await boot();
    const res = await fetch(`${base}/${KNOWN}/group-1-students`, { headers });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(CampusGroup1PageSchema.strict().safeParse(body).success).toBe(true);
    expect(body).toEqual(examples.GROUP_1_PAGE_EXAMPLE);
    expect(calls).toEqual([{ id: KNOWN, query: { limit: 500 } }]);
  });

  it("refuses a bad id, a limit past 1000 and an unknown query key with 400, before the service", async () => {
    const { base, calls } = await boot();
    for (const path of [
      "not-a-uuid/group-1-students",
      `${KNOWN}/group-1-students?limit=1001`,
      `${KNOWN}/group-1-students?limit=0`,
      `${KNOWN}/group-1-students?branch_id=4`,
    ]) {
      const res = await fetch(`${base}/${path}`, { headers });
      expect(res.status, path).toBe(400);
      expect(CampusErrorBodySchema.parse(await res.json()).error.code).toBe("VALIDATION_FAILED");
    }
    expect(calls).toEqual([]);
  });

  it("a job that is not open is 409 with its code; an unknown or BadaBhai-only job a bare 404", async () => {
    const { base } = await boot();
    const closed = await fetch(`${base}/${CLOSED}/group-1-students`, { headers });
    expect(closed.status).toBe(409);
    expect(CampusErrorBodySchema.parse(await closed.json()).error.code).toBe("POSTING_NOT_OPEN");
    const unknown = await fetch(`${base}/1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d/group-1-students`, {
      headers,
    });
    expect(unknown.status).toBe(404);
    expect(CampusErrorBodySchema.parse(await unknown.json()).error.code).toBeUndefined();
  });

  it("refuses a wrong token with 401, and is a neutral 404 while the link is off", async () => {
    const on = await boot();
    const res = await fetch(`${on.base}/${KNOWN}/group-1-students`, {
      headers: { "x-service-token": "not-the-campus-token-0000000000" },
    });
    expect(res.status).toBe(401);
    expect(on.calls).toEqual([]);
    await app?.close();
    const off = await boot(false);
    expect((await fetch(`${off.base}/${KNOWN}/group-1-students`, { headers })).status).toBe(404);
    expect(off.calls).toEqual([]);
  });
});
