import { describe, expect, it } from "vitest";

import { createEvent, EVENT_REGISTRY, isEventName, validateEvent } from "./index";

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const UUID_C = "33333333-3333-4333-8333-333333333333";
const UUID_D = "44444444-4444-4444-8444-444444444444";

/**
 * `unlock.company_daily_limit_reached` (DV-04). The contract under test: the tenant key and the
 * positive limit in force, `.strict()` — no worker, count, name or reason can ride along.
 */
function limitEvent(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event_id: UUID_A,
    event_name: "unlock.company_daily_limit_reached",
    event_version: 1,
    occurred_at: "2026-12-10T10:00:00.000Z",
    actor: { actor_type: "payer", actor_id: UUID_B },
    subject: { subject_type: "payer", subject_id: UUID_C },
    source: "api",
    correlation_id: UUID_D,
    causation_id: null,
    payload: { payer_id: UUID_C, max: 40, ...over },
    metadata: { environment: "test", service: "api" },
  };
}

describe("unlock.company_daily_limit_reached", () => {
  it("is registered as a version-1 event in the unlock domain", () => {
    expect(isEventName("unlock.company_daily_limit_reached")).toBe(true);
    expect(EVENT_REGISTRY["unlock.company_daily_limit_reached"]).toMatchObject({
      version: 1,
      domain: "unlock",
    });
  });

  it("accepts the tenant key with the limit in force", () => {
    expect(validateEvent(limitEvent()).success).toBe(true);
  });

  it.each([
    ["a worker riding along", { worker_id: UUID_A }],
    ["a zero limit", { max: 0 }],
    ["a fractional limit", { max: 1.5 }],
    ["a count riding along", { count: 41 }],
    ["a non-uuid company", { payer_id: "9876543210" }],
  ])("refuses %s", (_label, over) => {
    expect(validateEvent(limitEvent(over)).success).toBe(false);
  });

  it("createEvent keeps the payload whole, and the shape is pinned", () => {
    expect(createEvent(limitEvent() as never).payload).toEqual({ payer_id: UUID_C, max: 40 });
    expect(
      Object.keys(EVENT_REGISTRY["unlock.company_daily_limit_reached"].payload.shape).sort(),
    ).toEqual(["max", "payer_id"]);
  });
});
