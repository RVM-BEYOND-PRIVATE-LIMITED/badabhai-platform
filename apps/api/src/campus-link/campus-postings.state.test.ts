import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import type { PayerTenantScope } from "../payers/payer-tenant-scope";
import { CampusPostForCompanyBodySchema } from "./campus-link.contract";
import { POST_FOR_COMPANY_BODY_EXAMPLE } from "./campus-link.examples";
import { CampusPostingsService } from "./campus-postings.service";

/**
 * #3276 (owner, 17 Dec 2026: store it) — THE CAMPUS POST'S `state` REACHES THE CREATE. The company
 * form has no `state`, so its parse stripped the field and every Campus job read null. The route
 * now screens it as a place (the screen `city` runs) and hands it to `createForCampus`; a refused
 * value is the same 400 as any other field, before any company is created.
 */

const COMPANY = "aaaaaaaa-0000-4000-8000-000000000001";
const POSTING = "bbbbbbbb-0000-4000-8000-000000000002";
const CTX = { correlationId: "c-1", requestId: "r-1" } as never;

function harness() {
  const scope: PayerTenantScope = {
    actorPayerId: COMPANY,
    tenantKey: COMPANY as PayerTenantScope["tenantKey"],
    orgId: null,
    orgRole: null,
    mode: "on",
  };
  const createForCampus = vi.fn(
    async (..._args: [PayerTenantScope, object, object, unknown, { state?: string }]) => ({
      id: POSTING,
    }),
  );
  const createOrGet = vi.fn(async () => ({ id: COMPANY, created: true }));
  const repo = {
    withTransaction: async <T>(work: (tx: unknown) => Promise<T>) => work({}),
    markCampusCompany: async () => undefined,
    recordCampusCreated: async () => undefined,
    // #3285 step 2 — a new Campus posting has no review row yet.
    reviewStateOf: async () => ({ audience: "both", reviewStateNow: null }),
  };
  const service = new CampusPostingsService(
    repo as never,
    { createOrGet } as never,
    { resolveReadOnly: async () => scope, resolve: async () => scope } as never,
    { createForCampus } as never,
    {} as never,
    { emit: async () => undefined } as never,
  );
  return { service, createForCampus, createOrGet };
}

const bodyWith = (state: string | undefined) =>
  CampusPostForCompanyBodySchema.parse({ ...POST_FOR_COMPANY_BODY_EXAMPLE, state });

describe("CampusPostingsService.postForCompany — the job's state (#3276)", () => {
  it("passes the state to the create, trimmed", async () => {
    const h = harness();
    await h.service.postForCompany(bodyWith("  Haryana "), CTX);
    expect(h.createForCampus).toHaveBeenCalledTimes(1);
    expect(h.createForCampus.mock.calls[0]?.[4]).toEqual({ state: "Haryana" });
    // The company form's DTO never carries it.
    expect(h.createForCampus.mock.calls[0]?.[1]).not.toHaveProperty("state");
  });

  it("passes no state when the body has none (the column stays NULL)", async () => {
    const h = harness();
    await h.service.postForCompany(bodyWith(undefined), CTX);
    expect(h.createForCampus.mock.calls[0]?.[4]).toEqual({ state: undefined });
  });

  it.each([
    ["contact details", "Call 98765 43210", "remove contact details from the state"],
    ["a company name", "Acme Pvt Ltd", "state must not contain a company name"],
    ["a link", "acme.in", "state must not contain links"],
  ])("refuses a state with %s, before any company or posting is made", async (_k, state, msg) => {
    const h = harness();
    const err = await h.service.postForCompany(bodyWith(state), CTX).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({
      code: "VALIDATION_FAILED",
      issues: [{ path: "state", message: msg }],
    });
    expect(h.createOrGet).not.toHaveBeenCalled();
    expect(h.createForCampus).not.toHaveBeenCalled();
  });

  it("reports a refused state beside the form's own refusals", async () => {
    const h = harness();
    const body = CampusPostForCompanyBodySchema.parse({
      ...POST_FOR_COMPANY_BODY_EXAMPLE,
      city: "Call 98765 43210",
      state: "acme.in",
    });
    const err = (await h.service.postForCompany(body, CTX).catch((e: unknown) => e)) as
      | BadRequestException
      | undefined;
    const paths = (err?.getResponse() as { issues: { path: string }[] }).issues.map((i) => i.path);
    expect(paths).toEqual(["city", "state"]);
  });
});
