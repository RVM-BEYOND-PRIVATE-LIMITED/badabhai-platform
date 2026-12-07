/**
 * The admin capability vocabulary, as the SERVER reports it.
 *
 * ── WHY THIS FILE IS NOT A COPY OF THE MATRIX ───────────────────────────────────────
 * `ADMIN_CAPABILITY_MATRIX` (capability → allowed roles) lives in `apps/api` and is the
 * single source of truth. A sibling app cannot import it, and duplicating it here would
 * create a second authorization table that drifts the first time a row changes — exactly
 * what CLAUDE.md invariant #9 forbids ("never re-implement a server authority as a second
 * copy").
 *
 * So this file carries **no role→capability mapping at all**. It only names the closed
 * vocabulary so TypeScript can catch a typo'd capability string at compile time, and the
 * server tells us which of them the current admin actually holds, via
 * `GET /admin/me → capabilities`.
 *
 * ── AND IT IS NOT ENFORCEMENT ───────────────────────────────────────────────────────
 * Hiding a control the operator cannot use is a UX act, not a security boundary. Every
 * route re-checks `@RequireAdminRole` server-side on every request, so a client that
 * forged a longer list would earn 403s, not access. Never let a UI capability check be the
 * only thing standing between a user and an action.
 */

export const ADMIN_CAPABILITIES = [
  "read_events",
  "read_entities",
  // The NAMES behind the ids (owner ruling 2026-08-18). Held by super_admin/ops_admin/support;
  // `analyst` is denied. Deliberately distinct from `read_entities`: a role without it gets the
  // same rows with the name field simply absent, never an error — so the portal decides what to
  // render from THIS capability, not from a null name (a null name also means "this person has
  // not given us one", which is a different fact).
  "read_identity",
  // AI call traces (migration 0083): the trace LIST and the step that DECRYPTS a stored
  // prompt/completion both sit on this capability (super_admin only, behind a default-off flag,
  // per the owner ruling — the list too, because walked end to end it is an index of which
  // worker spoke, when, and how much). Without it in this vocabulary `currentSession()` would
  // filter the capability out of the session as an unknown string and `can(...)` would answer
  // false for an admin the server had actually granted it — the portal would render no door
  // for a read the API would happily serve.
  "read_ai_traces",
  "export",
  "suspend_payer",
  "grant_credits",
  "force_close_posting",
  "flag_worker",
  // RECORD a human review decision on one skill_candidate row (migration 0093, #1260):
  // approve it as a new canonical skill, an alias, a merge target, reject it, or hold it.
  // `super_admin` + `ops_admin` on the server. Distinct from `read_entities`, which is what
  // the queue/detail/metrics READS sit on — this gates only the write that turns a queue row
  // into a recorded decision, mirroring the `read_ai_traces` vs list split one row up.
  "review_skill_candidates",
  // SET the demand-match skills on one agency job (#2144 / #2192). `super_admin` only on the
  // server until an owner widens the grant, and deliberately distinct from `read_entities`:
  // that is what the agency-job READS sit on, while this gates only the PUT that changes which
  // workers a posting can reach — the same read/write split `review_skill_candidates` makes.
  "manage_agency_match_skills",
  // #2563 — payer credential administration (create/issue/revoke, User accounts list).
  // Vocabulary only: this file carries no role mapping. The server tells the portal who holds it.
  "manage_payer_credentials",
  // #2562 — worker account control (sign out everywhere, reset PIN, suspend/unsuspend).
  // Vocabulary only: this file carries no role mapping.
  "manage_worker_account",
  "toggle_kill_switch",
  "reveal_pii",
  "manage_admins",
  // READ one candidate's full record — every profile value and where it came from
  // (`GET /admin/candidates/:id`, ADR-0062, #2560). All four roles on the server; the
  // Candidates tab's read floor (#2577). Distinct from `read_entities` (ids, enums, counts),
  // and names on that response stay behind `read_identity`. Tail-appended, like the API's.
  "read_candidates",
  // #2566 — posting control: edit, pause/resume, close, hide/unhide, verify/reject on company
  // postings and agency jobs. Vocabulary only: this file carries no role mapping.
  "manage_postings",
  // #2564 — company records: create, edit, archive and restore a company or agency.
  // Vocabulary only: this file carries no role mapping.
  "manage_companies",
  // #2561 — edit a candidate's profile facts (correction layer with revert).
  "edit_candidates",
  // #2755 — the business numbers screen (weekly figures, call list, launch tests) and its
  // test-company marks. Vocabulary only: this file carries no role mapping.
  "read_business_numbers",
  // #2750 — the credit rules settings (what a contact costs, the limits, welcome credits and the
  // other credit numbers). Vocabulary only: this file carries no role mapping.
  "manage_credit_rules",
  // #2750 — the placement team's waivers (free RVM applicants for one company or one job).
  // Vocabulary only: this file carries no role mapping.
  "manage_waivers",
  // #2750 — the worker desk (the couldn't-reach queue). Vocabulary only: no role mapping here.
  "work_reach_desk",
  // #2887 — the moved RVM students' visibility switch (one student or in bulk).
  // Vocabulary only: this file carries no role mapping.
  "manage_student_visibility",
  // #2750 — refunds of real paid packs. Vocabulary only: this file carries no role mapping.
  "refund_payments",
  // #2751 — the Managed Hiring desk (orders and the confirmed-interest tracker).
  // Vocabulary only: this file carries no role mapping.
  "work_managed_hiring",
  // #2957 — the trades RVM trains (only these may be sent to Campus).
  // Vocabulary only: this file carries no role mapping.
  "manage_campus_trades",
  // #3002 — the per-trade release switch (`/admin/trade-release`), super_admin on the server.
  // Named here so the server's list is not filtered short; the Trades screen's own gate is
  // unchanged by this entry. Vocabulary only: this file carries no role mapping.
  "manage_trade_release",
  // #3058 — the minimum supported app build per app and platform (Settings → App versions).
  // Vocabulary only: this file carries no role mapping.
  "manage_app_release_policy",
  // #3155 — send one failed outbound signal to RVM again. `super_admin` + `ops_admin` on the
  // server (owner ruling 2026-12-07). The failed-signals LIST sits on `read_entities`, which all
  // four roles hold; this gates only the replay write, mirroring the read/write split every
  // other governed action makes. Vocabulary only: no role mapping here.
  "replay_outbound_signals",
] as const;

export type AdminCapability = (typeof ADMIN_CAPABILITIES)[number];

/** The four admin roles (ADR-0025). Displayed; never used to derive permissions. */
export const ADMIN_ROLES = ["super_admin", "ops_admin", "support", "analyst"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

/** Human labels. Roles are shown in the UI; capabilities appear in permission views. */
export const ROLE_LABELS: Record<AdminRole, string> = {
  super_admin: "Super admin",
  ops_admin: "Ops admin",
  support: "Support",
  analyst: "Analyst",
};

export const CAPABILITY_LABELS: Record<AdminCapability, string> = {
  read_events: "Read events",
  read_entities: "Read workers, companies, agencies and postings",
  read_identity: "See names on worker, company, agency and admin records, and read worker feedback",
  // Says what it DISCLOSES, not what it unlocks. "Read AI traces" would read as telemetry to
  // an operator scanning the Roles screen; what the capability actually permits is reading the
  // text of a call, which for a worker surface is the worker speaking.
  read_ai_traces: "Read the text of an AI call — what was sent and what came back",
  export: "Export data",
  suspend_payer: "Suspend customers",
  grant_credits: "Grant credits",
  force_close_posting: "Force-close postings",
  flag_worker: "Flag workers",
  review_skill_candidates: "Decide skill candidates",
  // Says what it CHANGES, not where it lives: the selection decides which workers an agency
  // posting reaches, which is the thing an operator is accountable for.
  manage_agency_match_skills: "Set agency job match skills",
  manage_payer_credentials: "Manage customer logins",
  manage_worker_account: "Manage worker accounts",
  // "View", not "Toggle" (owner ruling, #1900): the portal UI only ever READS switch state —
  // flipping one is an env/deploy action, never a portal control. (The same capability also
  // gates the API's audit-only `POST /admin/kill-switch/pause-request`, which this portal does
  // not call.) The capability KEY keeps its name; only what the Roles screen calls it changes.
  toggle_kill_switch: "View kill switch",
  reveal_pii: "Reveal contact details",
  manage_admins: "Manage admins",
  read_candidates: "Read candidate records — every profile field and where it came from",
  manage_postings: "Edit, pause, close, hide and verify postings",
  manage_companies: "Create, edit, archive and restore companies",
  edit_candidates: "Correct candidate profile fields",
  read_business_numbers: "Read the business numbers and mark test companies",
  manage_credit_rules: "Edit the credit rules (contact cost, limits, welcome credits)",
  manage_waivers: "Set or clear the placement team's waivers for RVM applicants",
  work_reach_desk: "Work the couldn't-reach desk queue",
  manage_student_visibility: "Turn moved RVM students' visibility on or off",
  refund_payments: "Refund a company's paid credit pack",
  work_managed_hiring: "Work the Managed Hiring desk",
  manage_campus_trades: "Choose the trades that can be sent to Campus",
  manage_trade_release: "Turn a trade's posting and form switches on or off",
  manage_app_release_policy: "Set the oldest app build that may still write",
  replay_outbound_signals: "Send a failed RVM signal again",
};

/** Narrow an unknown string to a known capability (anything else is dropped, not trusted). */
export function isAdminCapability(value: unknown): value is AdminCapability {
  return (
    typeof value === "string" && (ADMIN_CAPABILITIES as readonly string[]).includes(value)
  );
}

export function isAdminRole(value: unknown): value is AdminRole {
  return typeof value === "string" && (ADMIN_ROLES as readonly string[]).includes(value);
}

/**
 * Does this session hold `capability`? Reads ONLY the server-supplied list.
 *
 * Fails closed: an absent or malformed list grants nothing, so a `/admin/me` that failed
 * to parse renders a portal with no privileged controls rather than all of them.
 */
export function can(
  granted: readonly AdminCapability[] | null | undefined,
  capability: AdminCapability,
): boolean {
  return Array.isArray(granted) && granted.includes(capability);
}

/** True when the session holds EVERY listed capability. Empty list ⇒ true (nothing asked). */
export function canAll(
  granted: readonly AdminCapability[] | null | undefined,
  capabilities: readonly AdminCapability[],
): boolean {
  return capabilities.every((c) => can(granted, c));
}

/** True when the session holds AT LEAST ONE. Empty list ⇒ false (nothing can satisfy it). */
export function canAny(
  granted: readonly AdminCapability[] | null | undefined,
  capabilities: readonly AdminCapability[],
): boolean {
  return capabilities.some((c) => can(granted, c));
}
