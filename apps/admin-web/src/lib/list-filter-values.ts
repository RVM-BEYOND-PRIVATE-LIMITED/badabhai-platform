/**
 * The values a list filter can take, where no shared package admin-web depends on exports them —
 * copied from the admin API's query DTOs (apps/api/src/admin/*.dto.ts) and PINNED to them by
 * list-filter-values.test.ts, which reads the DTO source and fails when the two drift. Read by the
 * list pages to tell a filter the server could have refused from one it could not
 * (`lib/read-refusal.ts`): with only valid filters in the address, a 400 is the page cursor's,
 * never "that filter".
 *
 * The worker, posting and verification statuses and the feedback tags come from
 * `@badabhai/types`; the AI task types are `AI_TASK_TYPES` in `lib/ai-cost.ts` (pinned the same
 * way); the admin roles are `ADMIN_ROLES` (`lib/auth/capabilities.ts`).
 */

/** `AdminPayersQuerySchema.status` — Companies and Agencies. */
// #2564 — `archived` (the company archive) is a filterable payer status on the server.
export const PAYER_STATUSES = ["pending", "active", "suspended", "archived"] as const;

/**
 * `AdminLedgerQuerySchema.reason` — the credit ledger's reason chips, in the chips' order.
 * `expired` (#2749): a lot's unspent credits removed at its date. `welcome` (#2750): a verified
 * company's welcome credits, once. `waived` (#2750): an open the placement team's waiver paid for
 * (a zero-credit line). `campus_conversion` (#2754): a moved company's unused Campus balance;
 * `campus_conversion_reversed` (#2754 item 14): a batch rollback took it back unspent.
 * `pack_return` (#2750 item 9): credits that expired on an earlier paid pack, given back with the
 * next one. `pack_refund` (#2750 item 10): an admin refund took the pack's credits back.
 */
export const LEDGER_REASONS = [
  "pack_purchase",
  "grant",
  "unlock_debit",
  "refund",
  "expired",
  "welcome",
  "waived",
  "campus_conversion",
  "returned",
  // #2750 item 11 — an admin grant under the credit rules.
  "goodwill",
  "correction",
  "campus_conversion_reversed",
  // #2750 item 9 — credits returned with the next real paid pack.
  "pack_return",
  // #2750 item 10 — an admin refund took the pack's credits back.
  "pack_refund",
] as const;

/**
 * `AdminOrdersQuerySchema.status` — the Payment orders status chips, in the chips' order.
 * `held` (#2749): a capture of the wrong amount, nothing granted, waiting on ops.
 */
export const ORDER_STATUSES = ["created", "paid", "failed", "held"] as const;

/** `AdminAiTracesQuerySchema.success`, as the address carries it. */
export const AI_CALL_OUTCOMES = ["true", "false"] as const;

/** `AdminEventsQuerySchema`: free text, accepted up to these lengths. */
export const EVENT_FILTER_MAX_LENGTH = { eventName: 128, actorType: 64, subjectType: 64 } as const;

/**
 * The actor and subject types an event can carry — `ACTOR_TYPES` and `SUBJECT_TYPES` in
 * @badabhai/event-schema (the envelope validates every event against them), which admin-web takes
 * no dependency on: copied here and pinned to that source by list-filter-values.test.ts. They make
 * the Events filter bar's two type fields SELECTS (A4, #2574). The API itself takes any string up
 * to 64 characters (`EVENT_FILTER_MAX_LENGTH`), so a value outside these is still forwarded and
 * still matches nothing; the select shows it as it stands rather than pretending it is "Any".
 */
export const EVENT_ACTOR_TYPES = [
  "worker",
  "payer",
  "agent",
  "ops",
  "system",
  "ai_service",
  "admin",
] as const;

export const EVENT_SUBJECT_TYPES = [
  "worker",
  "consent",
  "chat_session",
  "chat_message",
  "voice_note",
  "profile",
  "resume",
  "interview_kit",
  "ai_job",
  "job",
  "job_posting",
  "unlock",
  "pricing_plan",
  "posting_plan",
  "invite",
  "payer",
  "agency_invite",
  "agency_payout_request",
  "admin_session",
  "kill_switch",
  "skill_phrase",
  "occupation_phrase",
  "payer_job_posting_chat_session",
  "payer_job_posting_chat_message",
  "referral_bonus",
  "referral_link",
  "skill_candidate",
  // #2750 — a revision of the credit rules settings (the target of `credit_rules_changed`).
  "credit_rules_config",
  // #2751 — a Managed Hiring order (the target of the `managed_hiring.*` order and tracker events).
  "managed_hiring_order",
  // #3227 — an online interview with a Campus student (the target of the `online_interview.*` events).
  "online_interview",
] as const;
