import { describe, expect, it } from "vitest";

import {
  COMPANY_APPROVAL_REFUSED_ACTIONS,
  EVENT_REGISTRY,
  isEventName,
  validateEvent,
} from "./index";

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const UUID_C = "33333333-3333-4333-8333-333333333333";
const UUID_D = "44444444-4444-4444-8444-444444444444";

/**
 * `payer.publish_refused_unapproved` (#3285). The contract under test: the company key, its kind,
 * its approval state (never `verified`: a verified company is not refused), the closed action, the
 * target, `.strict()` — ids and enums only, so no company name, GSTIN or job text can ride along.
 */
function refusedEvent(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event_id: UUID_A,
    event_name: "payer.publish_refused_unapproved",
    event_version: 1,
    occurred_at: "2026-12-17T10:00:00.000Z",
    actor: { actor_type: "payer", actor_id: UUID_B },
    subject: { subject_type: "payer", subject_id: UUID_B },
    source: "api",
    correlation_id: UUID_D,
    causation_id: null,
    payload: {
      payer_id: UUID_B,
      company_kind: "employer",
      verification_status: "pending",
      action: "company_publish",
      target_type: "job_posting",
      target_id: UUID_C,
      ...over,
    },
    metadata: { environment: "test", service: "api" },
  };
}

describe("payer.publish_refused_unapproved", () => {
  it("is registered as a version-1 event in the payer domain", () => {
    expect(isEventName("payer.publish_refused_unapproved")).toBe(true);
    expect(EVENT_REGISTRY["payer.publish_refused_unapproved"]).toMatchObject({
      version: 1,
      domain: "payer",
    });
  });

  it("the actions are exactly the eight gated paths", () => {
    expect([...COMPANY_APPROVAL_REFUSED_ACTIONS]).toEqual([
      "company_publish",
      "staff_publish",
      "company_resume",
      "admin_resume",
      "agency_job_create",
      "agency_job_resume",
      "managed_hiring_order",
      "ops_publish",
    ]);
  });

  it("accepts every action, both kinds and each refused state", () => {
    for (const action of COMPANY_APPROVAL_REFUSED_ACTIONS) {
      expect(validateEvent(refusedEvent({ action })).success).toBe(true);
    }
    for (const status of ["pending", "rejected", "suspended"]) {
      expect(validateEvent(refusedEvent({ verification_status: status })).success).toBe(true);
    }
    expect(
      validateEvent(
        refusedEvent({
          company_kind: "agency",
          target_type: "job",
          action: "agency_job_create",
          target_id: null,
        }),
      ).success,
    ).toBe(true);
  });

  it("refuses `verified` (an approved company is never refused) and unknown values", () => {
    expect(validateEvent(refusedEvent({ verification_status: "verified" })).success).toBe(false);
    expect(validateEvent(refusedEvent({ action: "campus_post" })).success).toBe(false);
    expect(validateEvent(refusedEvent({ company_kind: "worker" })).success).toBe(false);
    expect(validateEvent(refusedEvent({ target_type: "application" })).success).toBe(false);
    expect(validateEvent(refusedEvent({ target_id: "not-a-uuid" })).success).toBe(false);
  });

  it("is strict: no extra field (a name, a reason text) can ride along", () => {
    expect(validateEvent(refusedEvent({ org_name: "Acme Tools" })).success).toBe(false);
    const { target_id: _omitted, ...withoutTarget } = refusedEvent().payload as Record<
      string,
      unknown
    >;
    expect(validateEvent({ ...refusedEvent(), payload: withoutTarget }).success).toBe(false);
  });
});
