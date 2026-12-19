/**
 * The closed set of admin action CODES recorded on the spine (`admin.action_performed.action_code`).
 * One per route outcome; a CODE only — the action_code is the WHAT, never the value (the new
 * status, the amount, the reason). Pinned here so a typo can't drift the audited code.
 *
 * Kept in its own module (not `admin-actions.service.ts`) so a repository — including a
 * security gate like the PIN-reset watermark query — can import the constant without pulling in
 * the whole admin service and creating a runtime cycle.
 */
export const ADMIN_ACTION_CODES = {
  payer_suspended: "payer_suspended",
  payer_reinstated: "payer_reinstated",
  credits_granted: "credits_granted",
  posting_force_closed: "posting_force_closed",
  worker_flagged: "worker_flagged",
  worker_unflagged: "worker_unflagged",
  admin_invited: "admin_invited",
  // The invitee redeeming their accept link (pending → active). Recorded as its own code, and
  // with the accepting admin as BOTH actor and target: they are the only principal in the
  // request (the accept is unauthenticated — the token is the proof), and an audit trail that
  // attributed the activation to the original inviter would misstate who acted and when.
  admin_invite_accepted: "admin_invite_accepted",
  admin_role_changed: "admin_role_changed",
  admin_suspended: "admin_suspended",
  admin_mfa_reset: "admin_mfa_reset",
  // ── Migration 0144 — admin password sign-in + optional two-step (owner 2026-11-03) ──────────
  // Every one targets an ADMIN (subject/target `admin_session`). The password, the code, the
  // device token and the email NEVER ride the event — the code names WHAT happened, nothing else.
  //   admin_created        — a super_admin created an ACTIVE admin directly with a temporary
  //                          password (actor = creator, target = the new admin).
  //   admin_password_set   — a password was set or changed by its owner: the must-change step
  //                          on first sign-in, or the Account page (actor = target = self).
  //   admin_password_reset — a forgot-password code was redeemed (actor = target = the admin;
  //                          the request is unauthenticated, the emailed code is the proof).
  //   admin_device_trusted — a browser was trusted to skip the two-step step for N days.
  //   admin_mfa_enabled    — the admin switched their own two-step ON (code confirmed).
  //   admin_mfa_disabled   — the admin switched their own two-step OFF (current code proven).
  admin_created: "admin_created",
  admin_password_set: "admin_password_set",
  admin_password_reset: "admin_password_reset",
  admin_device_trusted: "admin_device_trusted",
  admin_mfa_enabled: "admin_mfa_enabled",
  admin_mfa_disabled: "admin_mfa_disabled",
  // ── Migration 0093 — skill-candidate review decisions ────────────────────────────────────
  // FIVE codes, not one `skill_candidate_reviewed` plus a payload field, because the spine is
  // VALUE-FREE: which way a reviewer decided IS the value, and the only free-form string the
  // spine carries is the action code. Collapsing them would either lose the decision from the
  // audit trail entirely or smuggle it back as a payload key that `.strict()` rejects.
  //
  // Each code is named for the SoR STATUS it records, not for the wire word the console sends
  // (the request body says `alias`/`hold`, the ladder says `approved_map`/`deferred` — see the
  // decision DTO). That is deliberate: the code is then a total function of
  // `statusForDecision(...)`, so an auditor reconciling the spine against a `skill_candidate`
  // row needs no translation table, and a mismatch between the two is visible rather than
  // arguable. The reason text, the proposed label, the target skill id and the confidence band
  // stay on the row — none of them may ride an event.
  skill_candidate_approved_create: "skill_candidate_approved_create",
  skill_candidate_approved_map: "skill_candidate_approved_map",
  skill_candidate_approved_merge: "skill_candidate_approved_merge",
  skill_candidate_rejected: "skill_candidate_rejected",
  skill_candidate_deferred: "skill_candidate_deferred",
  // ── #2563 — payer login management ──────────────────────────────────────────────────────
  // Three codes, each targeting a PAYER. The temporary password, its hash and the login ID
  // never ride the event; the reason code/text lives on the `audit_logs` row written in the
  // same transaction, because `admin.action_performed` is `.strict()` and value-free.
  payer_login_created: "payer_login_created",
  payer_login_create_conflict: "payer_login_create_conflict",
  payer_password_issued: "payer_password_issued",
  payer_password_revoked: "payer_password_revoked",
  // ── #2562 — worker account actions ──────────────────────────────────────────────────────
  worker_signed_out_all: "worker_signed_out_all",
  worker_pin_reset: "worker_pin_reset",
  worker_suspended: "worker_suspended",
  worker_reinstated: "worker_reinstated",
  // ── #2566 — admin posting control ───────────────────────────────────────────────────────
  // One code per ACT, shared by company postings and agency jobs: `target_type` on the event
  // says which entity moved (`job_posting` | `job`). The reason, the old/new values and the
  // hidden-by admin live on the SoR row + `audit_logs`; the spine carries the CODE only.
  posting_edited: "posting_edited",
  posting_paused: "posting_paused",
  posting_resumed: "posting_resumed",
  posting_closed: "posting_closed",
  posting_hidden: "posting_hidden",
  posting_unhidden: "posting_unhidden",
  posting_verified: "posting_verified",
  posting_rejected: "posting_rejected",
  // ── #2891 — BadaBhai worker visibility of a Campus-origin posting ──────────────────────
  // Target = the posting (`target_type: "job_posting"`). The reason, the state before and after,
  // and whether it was the first decision live on the `audit_logs` row; the spine carries the CODE.
  posting_worker_visibility_on: "posting_worker_visibility_on",
  posting_worker_visibility_off: "posting_worker_visibility_off",
  // ── #2956 — an admin decides where a posting shows (Campus only, both, BadaBhai only) ────────
  // Target = the posting (`target_type: "job_posting"`). The reason, the audience and targeting
  // before and after, the Campus hold and the RVM review live on the `audit_logs` row; the spine
  // carries the CODE (and `job_posting.audience_set`, with the admin as actor, the audience).
  posting_audience_set: "posting_audience_set",
  // #3117 — staff created a job as a DRAFT in a company's account (the company publishes it).
  // Target = the new posting; the company id and the reason live on the `audit_logs` row.
  posting_created_for_company: "posting_created_for_company",
  // #3266 (owner ruling 16 Dec 2026) — an admin PUBLISHED a staff draft for the company. Target =
  // the posting; the company id and the reason live on the `audit_logs` row.
  posting_published_for_company: "posting_published_for_company",
  // #2957 — the Campus trade list replaced. Target = the list (`target_type: "campus_trades"`,
  // one fixed id); the reason and the trades added and removed live on the `audit_logs` row.
  campus_trades_set: "campus_trades_set",
  // ── #2564 — company records ─────────────────────────────────────────────────────────────
  // Target = the org's ROOT payer (`target_type: "payer"`). The reason, the edited values and
  // the archived member logins live on `audit_logs` and the lifecycle events; the spine's
  // `admin.action_performed` carries the CODE only. Creating a company ALSO records
  // `payer_login_created` for its first login (that path is reused, not copied).
  company_created: "company_created",
  company_updated: "company_updated",
  company_archived: "company_archived",
  company_restored: "company_restored",
  // ── #2561 — admin profile corrections (ADR-0062 §3.9) ──────────────────────────────────
  // Target = the worker. The fact key is on the domain event; the value and the reason are on
  // the encrypted override row / `audit_logs`, never on the spine.
  candidate_field_corrected: "candidate_field_corrected",
  candidate_field_reverted: "candidate_field_reverted",
  // ── #2753 item 11 — the pay-on-joining pilot's hire record ─────────────────────────────
  // Target = the hire record (`target_type: "pay_on_joining_hire"`). The fee, the share and the
  // state ride `pay_on_joining.recorded`; the note lives on the row alone.
  pay_on_joining_hire_created: "pay_on_joining_hire_created",
  pay_on_joining_hire_updated: "pay_on_joining_hire_updated",
  // ── #2755 item 2 — a test company marked or unmarked ───────────────────────────────────
  // Target = the payer (`target_type: "payer"`). The reason code rides
  // `admin.payer_test_account_marked`; the spine's `admin.action_performed` carries the CODE only.
  payer_test_account_marked: "payer_test_account_marked",
  payer_test_account_unmarked: "payer_test_account_unmarked",
  // ── #2755 item 8 — a call to a company whose credits ran out, logged ─────────────────────
  // Target = the payer (`target_type: "payer"`). The closed result code rides
  // `admin.credit_call_logged`; the spine's `admin.action_performed` carries the CODE only.
  credit_call_logged: "credit_call_logged",
  // ── #2750 item 1 — the credit rules' settings ──────────────────────────────────────────
  // Target = the new revision (`target_type: "credit_rules_config"`). The keys that moved, their
  // old and new values and the admin's reason live on the `audit_logs` row; the spine carries the
  // CODE only.
  credit_rules_changed: "credit_rules_changed",
  // ── #2755 item 9 — launch test A: a factory recorded, or its record changed ────────────
  // Target = the factory row (`target_type: "launch_test_cohort"`). The counts and closed codes
  // ride `admin.launch_test_factory_recorded|updated`; never the name, phone or link text.
  launch_test_factory_recorded: "launch_test_factory_recorded",
  launch_test_factory_updated: "launch_test_factory_updated",
  // ── #2750 item 5 — a placement-team waiver set or cleared from the admin console ───────
  // The `audit_logs` row (entity `rvm_applicant_waiver`) carries the change, the scope and the
  // admin's reason; the spine records it as `payer.rvm_waiver_set|cleared` (actor = the admin),
  // ids and codes only.
  rvm_waiver_changed: "rvm_waiver_changed",
  // ── #2750 item 7 — the worker desk: a call attempt logged, a couldn't-reach case closed ─
  // The `audit_logs` row (entity `contact_reach_case`) carries the attempt's result code, or the
  // outcome, the credits returned and the admin's reason; the spine records the close as
  // `payer.contact_reach_resolved` (actor = the admin), ids and codes only.
  reach_case_attempt_logged: "reach_case_attempt_logged",
  reach_case_resolved: "reach_case_resolved",
  // ── #2887 — a moved RVM student's visibility turned on or off ──────────────────────────
  // One student: target the worker (`entity_type: "worker"`); a bulk call (one import run, branch
  // or course): its own operation id (`entity_type: "student_visibility_bulk"`). The reason and
  // the selector live on the `audit_logs` row; the spine records `admin.student_visibility_*`.
  student_visibility_changed: "student_visibility_changed",
  student_visibility_bulk_changed: "student_visibility_bulk_changed",
  // ── #2750 item 10 — a real paid pack refunded, or a failed refund sent again ───────────
  // The `audit_logs` row (entity `payment_refund`) carries the order, the rule, the amount, the
  // credits removed and the admin's reason; the spine records `payment.refund_requested` (actor =
  // the admin) and each `payment.refund_status_changed`, ids and codes only.
  payment_refund_requested: "payment_refund_requested",
  payment_refund_retried: "payment_refund_retried",
  // ── Play launch PL-K21 (P-44) — a real order settled by an admin on a Razorpay payment ─────
  // The `audit_logs` row (entity `payment_order`) carries the payment id, the amount, the status
  // it left (`created`, `failed` or `held`), whether a hold was released and the admin's reason;
  // the spine records the settle's own `payment.captured`, exactly as a webhook settle does.
  payment_order_settled: "payment_order_settled",
  // ── #2751 items 8 and 12 — the Managed Hiring desk: a tracker worker added or removed ───
  // The `audit_logs` row (entity `managed_hiring_order`) carries the worker, the staff note (add) or
  // the reason (remove); the spine records `managed_hiring.interest_added|removed` (actor = the
  // admin), ids and counts only.
  managed_hiring_interest_added: "managed_hiring_interest_added",
  managed_hiring_interest_removed: "managed_hiring_interest_removed",
  // #2991 — an admin erased the contact person on one campus-drive request (DPDP, at the contact's
  // own request). The `audit_logs` row (entity `campus_drive_request`) carries the reason and the
  // company id, never the erased name or phone; the spine records `campus_drive.contact_erased`.
  campus_drive_contact_erased: "campus_drive_contact_erased",
  // ── #2770 — a dead outbound signal put back on the sender's work list ──────────────────
  // Target = the signal (`target_type: "outbound_signal"`). The admin's reason, the failure and the
  // attempt count it died with live on the `audit_logs` row; the spine carries the CODE only.
  outbound_signal_replayed: "outbound_signal_replayed",
  // ── #3240 / ADR-0074 — Campus admin single sign-on ─────────────────────────────────────
  // Target = the BadaBhai admin (`target_type: "admin_session"`, as every admin-account action).
  // Campus-driven changes (a first Campus sign-in, an event) use actor `{system, null}` and the
  // target as `admin_id`; a link/unlink is the admin themself; an approval is the super_admin.
  admin_sso_created: "admin_sso_created",
  admin_sso_linked: "admin_sso_linked",
  admin_sso_unlinked: "admin_sso_unlinked",
  admin_campus_approved: "admin_campus_approved",
  admin_role_synced_from_campus: "admin_role_synced_from_campus",
  admin_suspended_by_campus: "admin_suspended_by_campus",
  admin_reactivated_by_campus: "admin_reactivated_by_campus",
  admin_campus_sessions_ended: "admin_campus_sessions_ended",
  // ── #3243 — a Campus-created admin's name and email erased on a DPDP request ───────────
  // Actor = the super_admin; target = the erased admin (`target_type: "admin_session"`). The
  // reason lives on `audit_logs`; the erased name and email go nowhere: not the event, not the
  // audit row, not a log line.
  admin_details_erased: "admin_details_erased",
  // #3242 / ADR-0075 — one Campus assignment snapshot applied to a Job Admin's scope (created or
  // replaced). Actor = `{system, null}`, target = the admin (`target_type: "admin_session"`, as
  // every admin-account action). The counts and ignored ids live on `audit_logs`; the spine
  // carries the CODE only (no PII).
  admin_scope_synced: "admin_scope_synced",
} as const;

export type AdminActionCode = (typeof ADMIN_ACTION_CODES)[keyof typeof ADMIN_ACTION_CODES];
