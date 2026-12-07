import { describe, it, expect } from "vitest";
import {
  ADMIN_CAPABILITIES,
  CAPABILITY_LABELS,
  ROLE_LABELS,
  ADMIN_ROLES,
  can,
  canAll,
  canAny,
  isAdminCapability,
  isAdminRole,
  type AdminCapability,
} from "./capabilities";

/**
 * The portal's capability layer.
 *
 * The property that matters is FAIL-CLOSED: every malformed, missing or unknown input
 * must grant nothing. A permissive default here would render privileged controls to an
 * operator the server will refuse — which is a broken screen at best, and at worst
 * teaches an analyst that a suspend button exists for them.
 */

describe("can() — fails closed on every non-list input", () => {
  it("grants nothing for null / undefined", () => {
    for (const cap of ADMIN_CAPABILITIES) {
      expect(can(null, cap)).toBe(false);
      expect(can(undefined, cap)).toBe(false);
    }
  });

  it("grants nothing for an empty list", () => {
    for (const cap of ADMIN_CAPABILITIES) {
      expect(can([], cap)).toBe(false);
    }
  });

  it("grants nothing when handed a non-array (a malformed /admin/me)", () => {
    const junk = ["nope", 7, {}, true] as unknown as AdminCapability[];
    // Deliberately bypassing the type system: this models a server response that parsed
    // into the wrong shape, which is exactly when a UI must not start guessing.
    expect(can(junk as never, "manage_admins")).toBe(false);
  });

  it("grants ONLY what is present", () => {
    const granted: AdminCapability[] = ["read_events", "export"];
    expect(can(granted, "read_events")).toBe(true);
    expect(can(granted, "export")).toBe(true);
    expect(can(granted, "manage_admins")).toBe(false);
    expect(can(granted, "reveal_pii")).toBe(false);
  });
});

describe("canAll / canAny", () => {
  const granted: AdminCapability[] = ["read_events", "export"];

  it("canAll requires every one", () => {
    expect(canAll(granted, ["read_events", "export"])).toBe(true);
    expect(canAll(granted, ["read_events", "manage_admins"])).toBe(false);
  });

  it("canAny requires at least one", () => {
    expect(canAny(granted, ["manage_admins", "export"])).toBe(true);
    expect(canAny(granted, ["manage_admins", "reveal_pii"])).toBe(false);
  });

  it("the empty-list edge cases go the SAFE way in each direction", () => {
    // Nothing was asked for, so nothing is missing.
    expect(canAll(granted, [])).toBe(true);
    // Nothing was asked for, so nothing can satisfy it — never a blanket yes.
    expect(canAny(granted, [])).toBe(false);
    // And a null grant list still refuses even the empty "any".
    expect(canAny(null, [])).toBe(false);
  });
});

describe("narrowing — unknown strings are dropped, never trusted", () => {
  it("isAdminCapability accepts only the known vocabulary", () => {
    expect(isAdminCapability("manage_admins")).toBe(true);
    expect(isAdminCapability("delete_everything")).toBe(false);
    expect(isAdminCapability("")).toBe(false);
    expect(isAdminCapability(undefined)).toBe(false);
    expect(isAdminCapability(123)).toBe(false);
  });

  it("isAdminRole accepts only the four roles", () => {
    expect(isAdminRole("super_admin")).toBe(true);
    expect(isAdminRole("root")).toBe(false);
    expect(isAdminRole(null)).toBe(false);
  });

  it("a future server capability this build has never heard of is filtered out", () => {
    const fromServer = ["read_events", "quantum_override"];
    expect(fromServer.filter(isAdminCapability)).toEqual(["read_events"]);
  });
});

describe("labels stay in lockstep with the vocabulary", () => {
  it("every capability has a label (a missing one renders `undefined` in the UI)", () => {
    for (const cap of ADMIN_CAPABILITIES) {
      expect(CAPABILITY_LABELS[cap]).toBeTruthy();
    }
    expect(Object.keys(CAPABILITY_LABELS).sort()).toEqual([...ADMIN_CAPABILITIES].sort());
  });

  it("every role has a label", () => {
    for (const role of ADMIN_ROLES) {
      expect(ROLE_LABELS[role]).toBeTruthy();
    }
    expect(Object.keys(ROLE_LABELS).sort()).toEqual([...ADMIN_ROLES].sort());
  });

  it("the vocabulary matches the server's twenty-two capabilities", () => {
    // Pinned as a literal: if the API adds one, this fails and someone has to decide how
    // the portal should present it, rather than silently ignoring it. It did exactly that
    // when BP-1 implemented `read_entities`, again when `read_identity` split names off
    // the read floor, again when migration 0083 added `read_ai_traces`, and again for
    // `review_skill_candidates` (migration 0093, #1260), and again for
    // `manage_agency_match_skills` (#2144 — the agency match-skill write), `read_candidates`
    // (#2560 — the full candidate record read), `manage_payer_credentials` (#2563) and
    // `manage_worker_account` (#2562 — worker sign-out/PIN/suspension) and `manage_postings`
    // (#2566 — admin posting control) and `manage_companies` (#2564 — company records), and
    // `read_business_numbers` (#2755 — the business numbers screen), and `manage_credit_rules`
    // (#2750 — the credit rules settings), and `manage_waivers` (#2750 — the placement team's
    // waivers), and `work_reach_desk` (#2750 — the couldn't-reach desk).
    // waivers), and `manage_student_visibility` (#2887 — the moved students' visibility), and
    // `refund_payments` (#2750 — refunds of real paid packs), and `work_managed_hiring` (#2751 —
    // the Managed Hiring desk), and `manage_campus_trades` (#2957 — the Campus trade list), and
    // `manage_trade_release` (#3002 — the per-trade release switch) and
    // `manage_app_release_policy` (#3058 — the minimum supported app build).
    expect([...ADMIN_CAPABILITIES].sort()).toEqual(
      [
        "export",
        "flag_worker",
        "force_close_posting",
        "grant_credits",
        "manage_admins",
        "manage_agency_match_skills",
        "edit_candidates",
        "manage_companies",
        "manage_credit_rules",
        "manage_payer_credentials",
        "manage_postings",
        "manage_student_visibility",
        "manage_waivers",
        "manage_worker_account",
        "read_ai_traces",
        "read_business_numbers",
        "read_candidates",
        "read_entities",
        "read_events",
        "read_identity",
        "refund_payments",
        "review_skill_candidates",
        "reveal_pii",
        "manage_campus_trades",
        "manage_trade_release",
        "manage_app_release_policy",
        "replay_outbound_signals",
        "suspend_payer",
        "toggle_kill_switch",
        "work_managed_hiring",
        "work_reach_desk",
      ].sort(),
    );
  });
});

describe("owner label ruling (#1900) — labels only, keys unchanged", () => {
  it('the kill-switch capability reads "View kill switch": the portal never toggles one', () => {
    expect(CAPABILITY_LABELS.toggle_kill_switch).toBe("View kill switch");
    expect(Object.values(CAPABILITY_LABELS)).not.toContain("Toggle kill switch");
    expect(ADMIN_CAPABILITIES).toContain("toggle_kill_switch");
  });
});
