import { describe, expect, it } from "vitest";
import {
  CampusApplicationPageSchema,
  CampusApplicationSchema,
  CampusApplicationsCheckResponseSchema,
  CampusErrorBodySchema,
  CampusGroup1PageSchema,
  CampusMatchSkillsSchema,
  CampusPostingPageSchema,
  CampusReviewResponseSchema,
  CampusTargetingOptionsResponseSchema,
  CampusTradeCatalogueSchema,
  CampusTradeFormSchema,
} from "../campus-link.contract";
import {
  APPLICATIONS_CHECK_BODY_EXAMPLE,
  APPLY_BODY_EXAMPLE,
  GROUP_1_PAGE_EXAMPLE,
  MATCH_SKILLS_EXAMPLE,
  POSTING_EXAMPLE,
  REVIEW_BODY_EXAMPLE,
  TARGETING_OPTIONS_BODY_EXAMPLE,
  TRADE_FORM_EXAMPLE,
} from "../campus-link.examples";
import { createCampusLinkMock, type MockRequest } from "./campus-link-mock";

const TOKEN = "mock-token-for-tests";
const BASE = "/internal/campus/v1";

function request(
  method: string,
  path: string,
  init: { body?: unknown; key?: string | null; token?: string | null } = {},
): MockRequest {
  const headers: Record<string, string | undefined> = {};
  if (init.token !== null) headers["x-service-token"] = init.token ?? TOKEN;
  if (init.key !== null && method !== "GET") headers["idempotency-key"] = init.key ?? "outbox:0001";
  return {
    method,
    url: `${BASE}/${path}`,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  };
}

describe("Campus contract mock", () => {
  it("answers 401 UNAUTHENTICATED in the contract's envelope without the token", () => {
    const res = createCampusLinkMock({ token: TOKEN })(request("GET", "ping", { token: null }));
    expect(res.status).toBe(401);
    expect(CampusErrorBodySchema.parse(res.body).error.code).toBe("UNAUTHENTICATED");
  });

  it("requires an Idempotency-Key on writes", () => {
    const handle = createCampusLinkMock({ token: TOKEN });
    const res = handle(request("POST", "applications", { body: APPLY_BODY_EXAMPLE, key: null }));
    expect(res.status).toBe(400);
    expect(CampusErrorBodySchema.parse(res.body).error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });

  it("serves the example posting as a page that parses against the contract", () => {
    const res = createCampusLinkMock({ token: TOKEN })(request("GET", "job-postings?limit=10"));
    expect(res.status).toBe(200);
    expect(CampusPostingPageSchema.parse(res.body).postings[0]?.id).toBe(POSTING_EXAMPLE.id);
  });

  it("filters out the posting for a branch it does not target", () => {
    const res = createCampusLinkMock({ token: TOKEN })(request("GET", "job-postings?branch_id=4"));
    expect(CampusPostingPageSchema.parse(res.body).postings).toEqual([]);
  });

  it("applies once per external_ref: a replay answers the same row, a clash is a 409", () => {
    const handle = createCampusLinkMock({ token: TOKEN });

    const first = handle(request("POST", "applications", { body: APPLY_BODY_EXAMPLE }));
    const replay = handle(request("POST", "applications", { body: APPLY_BODY_EXAMPLE }));
    const clash = handle(
      request("POST", "applications", {
        body: { ...APPLY_BODY_EXAMPLE, student_ref: "0f0e0d0c-0b0a-4908-8706-050403020100" },
      }),
    );

    expect(first.status).toBe(201);
    expect(replay.status).toBe(200);
    expect(CampusApplicationSchema.parse(replay.body).application_id).toBe(
      CampusApplicationSchema.parse(first.body).application_id,
    );
    expect(clash.status).toBe(409);
    expect(CampusErrorBodySchema.parse(clash.body).error.code).toBe("EXTERNAL_REF_CONFLICT");
  });

  it("withdraws an application and shows it in the status feed", () => {
    const handle = createCampusLinkMock({ token: TOKEN });
    handle(request("POST", "applications", { body: APPLY_BODY_EXAMPLE }));

    const withdrawn = handle(request("DELETE", `applications/${APPLY_BODY_EXAMPLE.external_ref}`));
    const feed = handle(request("GET", "applications"));

    expect(CampusApplicationSchema.parse(withdrawn.body).stage).toBe("withdrawn");
    expect(CampusApplicationPageSchema.parse(feed.body).applications.map((a) => a.stage)).toEqual([
      "withdrawn",
    ]);
  });

  it("refuses a body with an unknown key, naming the field", () => {
    const res = createCampusLinkMock({ token: TOKEN })(
      request("POST", "applications", { body: { ...APPLY_BODY_EXAMPLE, phone: "9876543210" } }),
    );
    expect(res.status).toBe(400);
    expect(CampusErrorBodySchema.parse(res.body).error.code).toBe("VALIDATION_FAILED");
  });

  it("answers 404 rather than crashing on a malformed escape in the path", () => {
    const res = createCampusLinkMock({ token: TOKEN })(request("DELETE", "applications/%zz"));
    expect(res.status).toBe(404);
  });

  it("answers a neutral 404 for a path outside the contract", () => {
    const res = createCampusLinkMock({ token: TOKEN })(request("GET", "students"));
    expect(res.status).toBe(404);
    expect(CampusErrorBodySchema.parse(res.body).error.code).toBeUndefined();
  });

  it("records a review that echoes the feed's content_hash, and 409s a stale one (#2746)", () => {
    const handle = createCampusLinkMock({ token: TOKEN });
    const path = `job-postings/${POSTING_EXAMPLE.id}/review`;

    const fresh = handle(request("PUT", path, { body: REVIEW_BODY_EXAMPLE }));
    const stale = handle(
      request("PUT", path, {
        body: {
          ...REVIEW_BODY_EXAMPLE,
          content_hash: "0".repeat(64),
          decided_at: "2026-11-13T11:00:00.000+05:30",
        },
      }),
    );
    const noHash = handle(
      request("PUT", path, {
        body: { state: "approved", reviewer_ref: REVIEW_BODY_EXAMPLE.reviewer_ref },
      }),
    );

    expect(fresh.status).toBe(200);
    expect(CampusReviewResponseSchema.parse(fresh.body).review_state).toBe("approved");
    expect(stale.status).toBe(409);
    expect(CampusErrorBodySchema.parse(stale.body).error.code).toBe("POSTING_CHANGED");
    expect(noHash.status).toBe(400);
    expect(CampusErrorBodySchema.parse(noHash.body).error.code).toBe("VALIDATION_FAILED");
  });

  it("keeps the newest decision by decided_at: a replay answers it, an older or clashing one is DECISION_SUPERSEDED (#2746)", () => {
    const handle = createCampusLinkMock({ token: TOKEN });
    const path = "job-postings/" + POSTING_EXAMPLE.id + "/review";
    const approve = { ...REVIEW_BODY_EXAMPLE, decided_at: "2026-11-13T10:00:00.000+05:30" };
    const reject = { ...approve, state: "rejected", decided_at: "2026-11-13T10:05:00.000+05:30" };

    expect(handle(request("PUT", path, { body: approve })).status).toBe(200);
    expect(handle(request("PUT", path, { body: reject })).status).toBe(200);
    const late = handle(request("PUT", path, { body: approve }));
    const clash = handle(request("PUT", path, { body: { ...reject, state: "approved" } }));
    const replay = handle(request("PUT", path, { body: reject }));

    expect(late.status).toBe(409);
    expect(CampusErrorBodySchema.parse(late.body).error.code).toBe("DECISION_SUPERSEDED");
    expect(clash.status).toBe(409);
    expect(replay.status).toBe(200);
    expect(CampusReviewResponseSchema.parse(replay.body)).toMatchObject({
      review_state: "rejected",
      reviewed_at: reject.decided_at,
    });
  });

  it("takes a targeting-options list and answers counts that parse against the contract (#2746)", () => {
    const handle = createCampusLinkMock({ token: TOKEN });

    const res = handle(
      request("PUT", "targeting-options", { body: TARGETING_OPTIONS_BODY_EXAMPLE }),
    );
    const noKey = handle(
      request("PUT", "targeting-options", { body: TARGETING_OPTIONS_BODY_EXAMPLE, key: null }),
    );

    expect(res.status).toBe(200);
    expect(CampusTargetingOptionsResponseSchema.parse(res.body).branches.listed).toBe(
      TARGETING_OPTIONS_BODY_EXAMPLE.branches.length,
    );
    expect(noKey.status).toBe(400);
    expect(CampusErrorBodySchema.parse(noKey.body).error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
  });

  it("records an applications-check report once per Idempotency-Key and refuses an extra field (#2890)", () => {
    const handle = createCampusLinkMock({ token: TOKEN });
    const put = (body: unknown, key = "check:20261120") =>
      handle(request("PUT", "applications-check", { body, key }));

    const first = put(APPLICATIONS_CHECK_BODY_EXAMPLE);
    const replay = put(APPLICATIONS_CHECK_BODY_EXAMPLE);
    const next = put(APPLICATIONS_CHECK_BODY_EXAMPLE, "check:20261121");
    const extra = put({ ...APPLICATIONS_CHECK_BODY_EXAMPLE, findings: [] }, "check:20261122");

    expect(CampusApplicationsCheckResponseSchema.parse(first.body)).toEqual({ recorded: true });
    expect(replay.body).toEqual({ recorded: false });
    expect(next.body).toEqual({ recorded: true });
    expect(extra.status).toBe(400);
    expect(CampusErrorBodySchema.parse(extra.body).error.code).toBe("VALIDATION_FAILED");
  });

  it("serves the trade catalogue and the example trade, and 404s other trades (#3204 B1)", () => {
    const handle = createCampusLinkMock({ token: TOKEN });
    const catalogue = handle(request("GET", "trades/catalogue"));
    expect(catalogue.status).toBe(200);
    expect(CampusTradeCatalogueSchema.parse(catalogue.body).trades[0]?.role_kind).toBe(
      TRADE_FORM_EXAMPLE.role_kind,
    );
    const form = handle(request("GET", `trades/${TRADE_FORM_EXAMPLE.role_kind}`));
    expect(CampusTradeFormSchema.parse(form.body).form_version).toBe(
      TRADE_FORM_EXAMPLE.form_version,
    );
    expect(handle(request("GET", "trades/no_such_trade")).status).toBe(404);
  });

  it("serves the matching taxonomy example (#3301)", () => {
    const handle = createCampusLinkMock({ token: TOKEN });
    const res = handle(request("GET", "match-skills"));
    expect(res.status).toBe(200);
    expect(CampusMatchSkillsSchema.parse(res.body)).toEqual(MATCH_SKILLS_EXAMPLE);
  });

  it("serves the example Group 1 page for the example posting, and 404s others (#3204 B5)", () => {
    const handle = createCampusLinkMock({ token: TOKEN });
    const page = handle(request("GET", `job-postings/${POSTING_EXAMPLE.id}/group-1-students`));
    expect(page.status).toBe(200);
    expect(CampusGroup1PageSchema.parse(page.body).student_refs).toEqual(
      GROUP_1_PAGE_EXAMPLE.student_refs,
    );
    const other = handle(
      request("GET", "job-postings/9d1e2f3a-4b5c-4d6e-8f70-81a2b3c4d5e6/group-1-students"),
    );
    expect(other.status).toBe(404);
    const bad = handle(
      request("GET", `job-postings/${POSTING_EXAMPLE.id}/group-1-students?limit=1001`),
    );
    expect(bad.status).toBe(400);
  });
});
