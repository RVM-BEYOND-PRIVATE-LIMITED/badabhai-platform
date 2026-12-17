import { vi } from "vitest";
import type { EventName } from "@badabhai/event-schema";
import type { EventsService } from "../events/events.service";
import type { CompanyApprovalRepository, CompanyApprovalRow } from "./company-approval.repository";
import { CompanyApprovalService } from "./company-approval.service";

/** One event the fake spine recorded. */
export interface RecordedEvent {
  event_name: EventName;
  payload: unknown;
  actor: unknown;
  subject: unknown;
  idempotencyKey?: string;
}

/**
 * #3285 — the REAL `CompanyApprovalService` over a fake repository and a fake event spine, for the
 * gate's own tests and for every gated path's tests (switch off and on).
 */
export function approvalHarness(opts: {
  enabled: boolean;
  company?: CompanyApprovalRow | undefined;
}) {
  const find = vi.fn(async (_payerId: string) => opts.company);
  const emitted: RecordedEvent[] = [];
  const events = {
    emit: vi.fn(async (params: RecordedEvent) => {
      emitted.push(params);
      return {};
    }),
  };
  const service = new CompanyApprovalService(
    { COMPANY_APPROVAL_GATE_ENABLED: opts.enabled },
    { find } as unknown as CompanyApprovalRepository,
    events as unknown as EventsService,
  );
  return { service, find, events, emitted };
}
