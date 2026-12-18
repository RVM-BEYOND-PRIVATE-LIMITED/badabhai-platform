import { describe, expect, it, vi } from "vitest";
import type { PayerTenantScope } from "../payers/payer-tenant-scope";
import { CampusPostForCompanyBodySchema } from "./campus-link.contract";
import { POST_FOR_COMPANY_BODY_EXAMPLE } from "./campus-link.examples";
import { CampusPostingsService } from "./campus-postings.service";

/**
 * #3285 step 2 (owner, 17 Dec 2026) — THE POST'S ANSWER CARRIES THE POSTING'S REAL REVIEW STATE.
 * The controller used to stamp `approved` on every answer. The service now reads the state the way
 * the feed reads it (`rvmReviewStateFor`), so a new posting says `pending`, and Campus's copy and
 * its next pull agree. Anything unreadable answers `pending` (fail closed, never `approved`).
 */

const COMPANY = "aaaaaaaa-0000-4000-8000-000000000001";
const POSTING = "bbbbbbbb-0000-4000-8000-000000000002";
const CTX = { correlationId: "c-1", requestId: "r-1" } as never;

type Read = { audience: string; reviewStateNow: string | null } | undefined;

function harness(read: Read) {
  const scope: PayerTenantScope = {
    actorPayerId: COMPANY,
    tenantKey: COMPANY as PayerTenantScope["tenantKey"],
    orgId: null,
    orgRole: null,
    mode: "on",
  };
  const reviewStateOf = vi.fn(async (_id: string) => read);
  const repo = {
    withTransaction: async <T>(work: (tx: unknown) => Promise<T>) => work({}),
    markCampusCompany: async () => undefined,
    recordCampusCreated: async () => undefined,
    reviewStateOf,
  };
  const service = new CampusPostingsService(
    repo as never,
    { createOrGet: async () => ({ id: COMPANY, created: true }) } as never,
    { resolveReadOnly: async () => scope, resolve: async () => scope } as never,
    { createForCampus: async () => ({ id: POSTING }) } as never,
    {} as never,
    { emit: async () => undefined } as never,
  );
  const body = CampusPostForCompanyBodySchema.parse(POST_FOR_COMPANY_BODY_EXAMPLE);
  return { service, body, reviewStateOf };
}

describe("CampusPostingsService.postForCompany — review_state is the real one (#3285 step 2)", () => {
  it("answers pending for a new posting (an RVM audience with no review row yet)", async () => {
    const h = harness({ audience: "both", reviewStateNow: null });
    const out = await h.service.postForCompany(h.body, CTX);
    expect(out.review_state).toBe("pending");
    expect(h.reviewStateOf).toHaveBeenCalledWith(POSTING);
  });

  it.each(["pending", "approved", "rejected"] as const)(
    "passes a stored %s state through unchanged",
    async (state) => {
      const h = harness({ audience: "both", reviewStateNow: state });
      const out = await h.service.postForCompany(h.body, CTX);
      expect(out.review_state).toBe(state);
    },
  );

  it("fails closed to pending when the posting cannot be read back", async () => {
    const h = harness(undefined);
    const out = await h.service.postForCompany(h.body, CTX);
    expect(out.review_state).toBe("pending");
  });

  it("fails closed to pending when the audience has no RVM part", async () => {
    const h = harness({ audience: "badabhai_workers", reviewStateNow: "approved" });
    const out = await h.service.postForCompany(h.body, CTX);
    expect(out.review_state).toBe("pending");
  });
});
