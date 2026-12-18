import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { validateEvent } from "@badabhai/event-schema";
import { describe, expect, it } from "vitest";
import type { EventsService } from "../events/events.service";
import type { CompanyApprovalRepository } from "./company-approval.repository";
import { CompanyApprovalService, type PublishAttempt } from "./company-approval.service";
import { approvalHarness } from "./company-approval.test-support";
import { COMPANY_NOT_APPROVED_MESSAGE, COMPANY_NOT_APPROVED_REASON } from "./company-not-approved";

const COMPANY = "11111111-1111-4111-8111-111111111111";
const POSTING = "22222222-2222-4222-8222-222222222222";
const LOGIN = "33333333-3333-4333-8333-333333333333";
const CTX = { requestId: "req-1", correlationId: "44444444-4444-4444-8444-444444444444" };

const ATTEMPT: PublishAttempt = {
  payerId: COMPANY,
  action: "company_publish",
  target: { type: "job_posting", id: POSTING },
  actor: { actor_type: "payer", actor_id: LOGIN },
};

/** The 403 a refused publish throws, as its body. */
async function refusal(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ForbiddenException);
  return (err as ForbiddenException).getResponse() as Record<string, unknown>;
}

describe("CompanyApprovalService — the switch", () => {
  it("OFF: never reads the company, never emits, never refuses (today exactly)", async () => {
    const h = approvalHarness({
      enabled: false,
      company: { role: "employer", verificationStatus: "rejected" },
    });
    await expect(h.service.assertMayPublish(ATTEMPT, CTX)).resolves.toBeUndefined();
    expect(h.find).not.toHaveBeenCalled();
    expect(h.events.emit).not.toHaveBeenCalled();
    expect(h.service.enabled()).toBe(false);
    expect(h.service.jobsVisibility()).toEqual({ hideUnapprovedCompanies: false });
  });

  it("a missing config object reads as off", () => {
    const service = new CompanyApprovalService(
      undefined as never,
      {} as CompanyApprovalRepository,
      {} as EventsService,
    );
    expect(service.enabled()).toBe(false);
  });

  it("ON: reads hide the jobs of rejected and suspended companies", () => {
    const h = approvalHarness({ enabled: true });
    expect(h.service.enabled()).toBe(true);
    expect(h.service.jobsVisibility()).toEqual({ hideUnapprovedCompanies: true });
  });
});

describe("CompanyApprovalService.assertMayPublish — switch ON", () => {
  it("a VERIFIED employer publishes: no event, no refusal", async () => {
    const h = approvalHarness({
      enabled: true,
      company: { role: "employer", verificationStatus: "verified" },
    });
    await expect(h.service.assertMayPublish(ATTEMPT, CTX)).resolves.toBeUndefined();
    expect(h.find).toHaveBeenCalledWith(COMPANY);
    expect(h.events.emit).not.toHaveBeenCalled();
  });

  it.each(["pending", "rejected", "suspended"] as const)(
    "a %s employer is refused with 403 company_not_approved and one validated event",
    async (status) => {
      const h = approvalHarness({
        enabled: true,
        company: { role: "employer", verificationStatus: status },
      });
      const body = await refusal(h.service.assertMayPublish(ATTEMPT, CTX));
      expect(body).toEqual({
        statusCode: 403,
        error: "Forbidden",
        message: COMPANY_NOT_APPROVED_MESSAGE,
        reason: COMPANY_NOT_APPROVED_REASON,
        company_status: status,
      });
      expect(h.emitted).toHaveLength(1);
      const [event] = h.emitted;
      expect(event).toMatchObject({
        event_name: "payer.publish_refused_unapproved",
        actor: { actor_type: "payer", actor_id: LOGIN },
        subject: { subject_type: "payer", subject_id: COMPANY },
        payload: {
          payer_id: COMPANY,
          company_kind: "employer",
          verification_status: status,
          action: "company_publish",
          target_type: "job_posting",
          target_id: POSTING,
        },
      });
    },
  );

  it("keys the refusal per company, action, job and India day, so a loop cannot flood the spine", async () => {
    const h = approvalHarness({
      enabled: true,
      company: { role: "employer", verificationStatus: "pending" },
    });
    await refusal(h.service.assertMayPublish(ATTEMPT, CTX));
    expect(h.emitted[0]!.idempotencyKey).toMatch(
      new RegExp(
        `^payer\\.publish_refused_unapproved:${COMPANY}:company_publish:${POSTING}:\\d{4}-\\d{2}-\\d{2}$`,
      ),
    );
  });

  it("an AGENCY is judged on its own record, and the event says agency", async () => {
    const h = approvalHarness({
      enabled: true,
      company: { role: "agent", verificationStatus: "pending" },
    });
    const attempt: PublishAttempt = {
      payerId: COMPANY,
      action: "agency_job_create",
      target: { type: "job", id: null },
      actor: { actor_type: "payer", actor_id: LOGIN },
    };
    await refusal(h.service.assertMayPublish(attempt, CTX));
    expect(h.emitted[0]!.payload).toEqual({
      payer_id: COMPANY,
      company_kind: "agency",
      verification_status: "pending",
      action: "agency_job_create",
      target_type: "job",
      target_id: null,
    });
  });

  it("an admin's attempt names the admin as the actor", async () => {
    const h = approvalHarness({
      enabled: true,
      company: { role: "employer", verificationStatus: "pending" },
    });
    await refusal(
      h.service.assertMayPublish(
        { ...ATTEMPT, action: "staff_publish", actor: { actor_type: "admin", actor_id: LOGIN } },
        CTX,
      ),
    );
    expect(h.emitted[0]).toMatchObject({
      actor: { actor_type: "admin", actor_id: LOGIN },
      payload: { action: "staff_publish" },
    });
  });

  it("an unknown company is a 404 and emits nothing", async () => {
    const h = approvalHarness({ enabled: true, company: undefined });
    await expect(h.service.assertMayPublish(ATTEMPT, CTX)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(h.events.emit).not.toHaveBeenCalled();
  });

  it("every refusal payload validates against the registry", async () => {
    for (const status of ["pending", "rejected", "suspended"] as const) {
      const h = approvalHarness({
        enabled: true,
        company: { role: "employer", verificationStatus: status },
      });
      await refusal(h.service.assertMayPublish(ATTEMPT, CTX));
      const e = h.emitted[0]!;
      const envelope = {
        event_id: "55555555-5555-4555-8555-555555555555",
        event_name: e.event_name,
        event_version: 1,
        occurred_at: "2026-12-17T10:00:00.000Z",
        actor: e.actor,
        subject: e.subject,
        source: "api",
        correlation_id: CTX.correlationId,
        causation_id: null,
        payload: e.payload,
        metadata: { environment: "test", service: "api" },
      };
      expect(validateEvent(envelope).success).toBe(true);
    }
  });

  it("a failed emit still refuses (fail closed): nothing is published either way", async () => {
    const h = approvalHarness({
      enabled: true,
      company: { role: "employer", verificationStatus: "pending" },
    });
    h.events.emit.mockRejectedValueOnce(new Error("events table unreachable"));
    await expect(h.service.assertMayPublish(ATTEMPT, CTX)).rejects.toThrow();
  });
});
