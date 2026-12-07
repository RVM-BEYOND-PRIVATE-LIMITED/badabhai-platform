import "reflect-metadata";
import { describe, it, expect } from "vitest";
import { ForbiddenException, UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { AdminRole } from "@badabhai/db";
import type { AuthenticatedAdmin } from "./admin-auth.guard";
import { AdminRolesGuard, RequireAdminRole, ADMIN_CAPABILITY_KEY } from "./admin-roles.guard";
import {
  ADMIN_CAPABILITIES,
  ADMIN_CAPABILITY_MATRIX,
  can,
  capabilitiesFor,
  type AdminCapability,
} from "./admin-capabilities";

/** Build an ExecutionContext carrying the given @RequireAdminRole capability (or none) + admin. */
function makeCtx(opts: {
  capability?: AdminCapability;
  admin?: AuthenticatedAdmin | undefined;
}): ExecutionContext {
  const handler = () => undefined;
  if (opts.capability) Reflect.defineMetadata(ADMIN_CAPABILITY_KEY, opts.capability, handler);
  const req = { admin: opts.admin };
  return {
    getHandler: () => handler,
    getClass: () => class TestController {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

const guard = new AdminRolesGuard(new Reflector());
const admin = (role: AdminRole): AuthenticatedAdmin => ({ id: "a", role, sid: "s" });

// ---------------------------------------------------------------------------
// Deny-by-default RBAC enforcement.
// ---------------------------------------------------------------------------
describe("AdminRolesGuard (ADR-0025 Decision 3 — deny-by-default)", () => {
  it("ALLOWS support on a reveal_pii route; REJECTS (403) ops_admin and analyst", () => {
    expect(guard.canActivate(makeCtx({ capability: "reveal_pii", admin: admin("support") }))).toBe(
      true,
    );
    expect(
      guard.canActivate(makeCtx({ capability: "reveal_pii", admin: admin("super_admin") })),
    ).toBe(true);
    expect(() =>
      guard.canActivate(makeCtx({ capability: "reveal_pii", admin: admin("ops_admin") })),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(makeCtx({ capability: "reveal_pii", admin: admin("analyst") })),
    ).toThrow(ForbiddenException);
  });

  it("ALLOWS ops_admin on suspend_payer; REJECTS support and analyst", () => {
    expect(
      guard.canActivate(makeCtx({ capability: "suspend_payer", admin: admin("ops_admin") })),
    ).toBe(true);
    expect(() =>
      guard.canActivate(makeCtx({ capability: "suspend_payer", admin: admin("support") })),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(makeCtx({ capability: "suspend_payer", admin: admin("analyst") })),
    ).toThrow(ForbiddenException);
  });

  it("toggle_kill_switch + manage_admins are super_admin-only (break-glass)", () => {
    for (const cap of ["toggle_kill_switch", "manage_admins"] as const) {
      expect(guard.canActivate(makeCtx({ capability: cap, admin: admin("super_admin") }))).toBe(
        true,
      );
      for (const role of ["ops_admin", "support", "analyst"] as const) {
        expect(() => guard.canActivate(makeCtx({ capability: cap, admin: admin(role) }))).toThrow(
          ForbiddenException,
        );
      }
    }
  });

  it("read_events is the read floor — every role passes", () => {
    for (const role of ["super_admin", "ops_admin", "support", "analyst"] as const) {
      expect(guard.canActivate(makeCtx({ capability: "read_events", admin: admin(role) }))).toBe(
        true,
      );
    }
  });

  // -------------------------------------------------------------------------
  // REGRESSION: a route that mounts this guard and forgets @RequireAdminRole used to
  // return true, exposing a privileged route to all four roles. It must now DENY.
  // -------------------------------------------------------------------------
  it("DENIES (403) a route with NO @RequireAdminRole metadata — for EVERY role, incl. super_admin", () => {
    for (const role of ["super_admin", "ops_admin", "support", "analyst"] as const) {
      expect(() => guard.canActivate(makeCtx({ admin: admin(role) }))).toThrow(ForbiddenException);
    }
  });

  it("the undeclared-capability denial is INDISTINGUISHABLE from a real authz denial (no oracle)", () => {
    // Same exception type and same message, so a caller cannot tell a misconfigured route
    // from one they simply lack the capability for.
    const undeclared = (() => {
      try {
        guard.canActivate(makeCtx({ admin: admin("analyst") }));
      } catch (e) {
        return e as ForbiddenException;
      }
    })();
    const denied = (() => {
      try {
        guard.canActivate(makeCtx({ capability: "manage_admins", admin: admin("analyst") }));
      } catch (e) {
        return e as ForbiddenException;
      }
    })();
    expect(undeclared).toBeInstanceOf(ForbiddenException);
    expect(denied).toBeInstanceOf(ForbiddenException);
    expect(undeclared!.getStatus()).toBe(denied!.getStatus());
    expect(undeclared!.message).toBe(denied!.message);
  });

  it("DENIES an undeclared route even when req.admin is absent (403 before the 401 branch)", () => {
    // The misconfiguration check runs first, so an unauthenticated probe of a mounted-but-
    // undeclared route learns nothing about whether the route declares a capability.
    expect(() => guard.canActivate(makeCtx({ admin: undefined }))).toThrow(ForbiddenException);
  });

  it("REJECTS (401) when req.admin is absent on a DECLARED route (guards misordered — fail closed)", () => {
    expect(() =>
      guard.canActivate(makeCtx({ capability: "read_events", admin: undefined })),
    ).toThrow(UnauthorizedException);
  });

  it("@RequireAdminRole attaches the capability as reflector metadata", () => {
    class C {
      handler() {
        /* no-op */
      }
    }
    RequireAdminRole("export")(
      C.prototype,
      "handler",
      Object.getOwnPropertyDescriptor(C.prototype, "handler")!,
    );
    expect(new Reflector().get<AdminCapability>(ADMIN_CAPABILITY_KEY, C.prototype.handler)).toBe(
      "export",
    );
  });
});

// ---------------------------------------------------------------------------
// can() deny-by-default + an unknown role is never privileged.
// ---------------------------------------------------------------------------
describe("can() — deny-by-default capability check", () => {
  it("a null/undefined/unknown role is denied every capability (never defaulted)", () => {
    for (const cap of ADMIN_CAPABILITIES) {
      expect(can(null, cap)).toBe(false);
      expect(can(undefined, cap)).toBe(false);
      expect(can("ghost" as AdminRole, cap)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// MUST-FIX #5 — matrix-drift: pin the constant to the ADR Decision-3 table.
// ---------------------------------------------------------------------------
describe("capability matrix drift (must-fix #5 — pinned to ADR-0025 Decision 3.1)", () => {
  // The EXACT ADR Decision-3.1 table, transcribed as allow-sets per capability. A silent
  // over-grant (or accidental removal) in ADMIN_CAPABILITY_MATRIX fails this test → CI.
  const EXPECTED: Record<AdminCapability, AdminRole[]> = {
    read_events: ["super_admin", "ops_admin", "support", "analyst"],
    read_entities: ["super_admin", "ops_admin", "support", "analyst"],
    // Owner ruling 2026-08-18 (reversing Decision 4's faceless contract): the NAMES behind the
    // ids, on both the list and the detail. `analyst` DENIED.
    read_identity: ["super_admin", "ops_admin", "support"],
    // Migration 0083 — DECRYPT a stored prompt/completion. SUPER_ADMIN ONLY, and not held
    // by `support` even though `reveal_pii` is: revealing one worker's phone on a
    // reason-gated route and reading what every worker has said are different acts.
    read_ai_traces: ["super_admin"],
    export: ["super_admin", "ops_admin"],
    suspend_payer: ["super_admin", "ops_admin"],
    grant_credits: ["super_admin", "ops_admin"],
    force_close_posting: ["super_admin", "ops_admin"],
    flag_worker: ["super_admin", "ops_admin"],
    // Migration 0093 — RECORD a review decision on one skill candidate (taxonomy authorship).
    // THE ONE ROW HERE WITH NO SIGNED ADR CELL BEHIND IT: ADR-0025 §3.1's table has twelve rows
    // and this is the thirteenth capability. Transcribed from the backend's reasoned default in
    // `admin-capabilities.ts` (governed-write allow-set, because the write reaches one queue row
    // and a recommendation — the corpus is minted only by the offline chain, behind a second
    // human), NOT from the ADR. An owner ruling plus the §3.1 row is still owed; until it lands
    // this test pins the code against the code, which is drift detection but not ADR compliance.
    review_skill_candidates: ["super_admin", "ops_admin"],
    manage_agency_match_skills: ["super_admin"],
    // #2563 — payer credential administration. `analyst` denied.
    manage_payer_credentials: ["super_admin", "ops_admin", "support"],
    toggle_kill_switch: ["super_admin"],
    reveal_pii: ["super_admin", "support"],
    manage_admins: ["super_admin"],
    // ADR-0062 §3.8 (signed 2026-11-04) — the Candidates full-detail read, all four roles. Names on
    // that response stay behind `read_identity` (asserted below), so the analyst row is faceless.
    read_candidates: ["super_admin", "ops_admin", "support", "analyst"],
    // #2562 - worker account control. `analyst` denied (read-only analytics).
    manage_worker_account: ["super_admin", "ops_admin", "support"],
    // #2566 - posting/job correction + visibility. `support`/`analyst` denied.
    manage_postings: ["super_admin", "ops_admin"],
    // #2564 - company records (create, edit, archive, restore). `support`/`analyst` denied.
    manage_companies: ["super_admin", "ops_admin"],
    // #2561 / ADR-0062 §3.8 - candidate-field corrections. `analyst` denied.
    edit_candidates: ["super_admin", "ops_admin", "support"],
    // #2755 - the business numbers screen + its test-company marks. ADR-0025 §3.1 row added with
    // the owner question 1 default; `support`/`analyst` denied.
    read_business_numbers: ["super_admin", "ops_admin"],
    // #2750 item 12 - the credit rules settings: every company's price and limits. super_admin only.
    manage_credit_rules: ["super_admin"],
    // #2750 items 5 and 12 - the placement team's waivers. super_admin only.
    manage_waivers: ["super_admin"],
    // #2887 - the moved students' visibility switch. super_admin and ops_admin.
    manage_student_visibility: ["super_admin", "ops_admin"],
    // #2750 items 7 and 12 - the worker desk. Owner ruling 2026-11-17.
    work_reach_desk: ["super_admin", "ops_admin", "support"],
    // #2750 items 10 and 12 - refunds of real paid packs. Owner ruling 2026-11-18: super_admin only.
    refund_payments: ["super_admin"],
    work_managed_hiring: ["super_admin", "ops_admin", "support"],
    // #2957 — the Campus trade list. A policy list: super_admin only.
    manage_campus_trades: ["super_admin"],
    // #3002 — the per-trade release switch. A policy list: super_admin only.
    manage_trade_release: ["super_admin"],
    // #3048 — the minimum supported app build. A policy number: super_admin only.
    manage_app_release_policy: ["super_admin"],
    // #2770 — replay a dead outbound signal. Owner ruling 2026-12-07: super_admin + ops_admin.
    replay_outbound_signals: ["super_admin", "ops_admin"],
  };

  it("the capability set matches the ADR exactly (no added/removed capability)", () => {
    expect([...ADMIN_CAPABILITIES].sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it("every capability's allow-set matches the ADR Decision-3 table EXACTLY", () => {
    for (const cap of ADMIN_CAPABILITIES) {
      expect([...ADMIN_CAPABILITY_MATRIX[cap]].sort()).toEqual([...EXPECTED[cap]].sort());
    }
  });

  it("the every-cell assertion: can(role, cap) === (role ∈ the ADR cell) for ALL cells", () => {
    const roles: AdminRole[] = ["super_admin", "ops_admin", "support", "analyst"];
    for (const cap of ADMIN_CAPABILITIES) {
      for (const role of roles) {
        expect(can(role, cap)).toBe(EXPECTED[cap].includes(role));
      }
    }
  });

  it("the deliberate separations hold: support cannot export; ops_admin cannot reveal PII", () => {
    expect(can("support", "export")).toBe(false); // the reveal role must not also bulk-export
    expect(can("ops_admin", "reveal_pii")).toBe(false); // mutations role gets no PII
    expect(can("analyst", "export")).toBe(false);
    // 0093 — taxonomy authorship is NOT a PII act, so it must NOT inherit the `reveal_pii`
    // allow-set. Asserted on the role that separates the two: `support` holds `reveal_pii` and
    // is denied this, which is the whole reason the capability is not folded into that row.
    expect(can("support", "review_skill_candidates")).toBe(false);
    expect(can("super_admin", "review_skill_candidates")).toBe(true);
    expect(can("ops_admin", "review_skill_candidates")).toBe(true);
  });

  it("read_entities is a READ floor, never an implicit write grant (BP-1)", () => {
    // The entity reads sit next to entity ACTIONS on the same paths (`GET /admin/payers/:id`
    // beside `POST /admin/payers/:id/suspend`). Being able to see a payer must never imply
    // being able to change one — assert the separation on the role that has the read and
    // none of the writes.
    expect(can("analyst", "read_entities")).toBe(true);
    for (const write of [
      "suspend_payer",
      "grant_credits",
      "force_close_posting",
      "flag_worker",
      // 0093 — the read floor reaches the candidate QUEUE (list/detail/metrics on
      // `read_entities`, so an analyst can measure the backlog) and must never reach the
      // DECISION. This is the assertion that keeps those two apart.
      "review_skill_candidates",
      "manage_admins",
      "toggle_kill_switch",
      // #2562 - account control is a write; the read-only analytics role must never hold it.
      "manage_worker_account",
      // #2566 - posting moderation is a write.
      "manage_postings",
      // #2564 - company records are a write.
      "manage_companies",
      // #2561 - candidate-field corrections are a write.
      "edit_candidates",
      // #2750 - the credit rules settings are a write.
      "manage_credit_rules",
      // #2750 - setting or clearing a waiver is a write.
      "manage_waivers",
      // #2887 - turning a moved student's visibility on or off is a write.
      "manage_student_visibility",
      // #2750 - closing a desk case returns credits: a write.
      "work_reach_desk",
      // #2750 - a refund sends money back: a write.
      "refund_payments",
      // #2751 - a tracker row makes a contact free: a write.
      "work_managed_hiring",
      // #2957 - changing which trades may go to Campus is a write.
      "manage_campus_trades",
      // #3002 - switching a trade's release flags is a write.
      "manage_trade_release",
      // #3048 - raising the minimum supported app build is a write.
      "manage_app_release_policy",
      // #2770 - re-queueing a dead signal to RVM is a write.
      "replay_outbound_signals",
    ] as const) {
      expect(can("analyst", write)).toBe(false);
    }
    // ...and that reading entities never smuggles in the PII capability.
    expect(can("analyst", "reveal_pii")).toBe(false);
    expect(can("ops_admin", "reveal_pii")).toBe(false);
  });

  it("read_identity is a STRICT SUBSET of read_entities — names can only narrow the floor", () => {
    // The property that makes the split safe in BOTH directions. If a role ever held
    // `read_identity` without `read_entities` it would be entitled to a name on a screen it
    // cannot open, which is a matrix that says something no route can honour. And because the
    // identity check is INSIDE the service rather than on a second decorator, a superset would
    // not fail anywhere — it would just be silently unreachable.
    for (const role of ["super_admin", "ops_admin", "support", "analyst"] as AdminRole[]) {
      if (can(role, "read_identity")) expect(can(role, "read_entities"), role).toBe(true);
    }
    // ...and the ruling itself, pinned literally: three roles in, `analyst` out.
    expect(can("super_admin", "read_identity")).toBe(true);
    expect(can("ops_admin", "read_identity")).toBe(true);
    expect(can("support", "read_identity")).toBe(true);
    expect(can("analyst", "read_identity")).toBe(false);
    // Names are NOT the reveal: `ops_admin` holds identity and is still denied the phone.
    expect(can("ops_admin", "reveal_pii")).toBe(false);
  });

  it("read_candidates is a READ floor that confers neither names, the phone, nor any write (ADR-0062 §3.8)", () => {
    // Every role reads the candidate record — that is the ruling.
    for (const role of ["super_admin", "ops_admin", "support", "analyst"] as AdminRole[]) {
      expect(can(role, "read_candidates"), role).toBe(true);
    }
    // The analyst reads it FACELESS: holding the record must not imply holding the name.
    expect(can("analyst", "read_identity")).toBe(false);
    // ...and seeing a whole profile never smuggles in the phone or an action on the worker.
    for (const role of ["ops_admin", "analyst"] as AdminRole[]) {
      expect(can(role, "reveal_pii"), role).toBe(false);
    }
    for (const write of ["flag_worker", "export", "manage_admins", "toggle_kill_switch"] as const) {
      expect(can("analyst", write), write).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// capabilitiesFor — the list GET /admin/me hands the Admin Portal. It exists so the
// frontend never carries a second copy of the matrix, which makes ONE property the thing
// that matters: it must agree with the guard on every cell, forever.
// ---------------------------------------------------------------------------
describe("capabilitiesFor — what the UI is told matches what the server permits", () => {
  const ROLES: AdminRole[] = ["super_admin", "ops_admin", "support", "analyst"];

  it("agrees with can() on ALL 68 cells — the UI can never show a control the guard denies", () => {
    for (const role of ROLES) {
      const granted = capabilitiesFor(role);
      for (const cap of ADMIN_CAPABILITIES) {
        // Both directions. Missing a capability hides a control the admin is entitled to;
        // including one the guard denies renders a button that only ever 403s.
        expect(granted.includes(cap)).toBe(can(role, cap));
      }
    }
  });

  it("fails CLOSED for a null/undefined role — no session, no capabilities", () => {
    expect(capabilitiesFor(null)).toEqual([]);
    expect(capabilitiesFor(undefined)).toEqual([]);
  });

  it("returns each role's exact ADR-0025 §3.1 grant", () => {
    // Literal expectations: an assertion derived from the matrix would survive a matrix bug.
    // `analyst` is the role the 2026-08-18 ruling deliberately left faceless — no read_identity.
    // ADR-0062 §3.8 — `read_candidates` is appended at the TAIL of the vocabulary, so it closes
    // every role's list and moves no existing row.
    expect(capabilitiesFor("analyst")).toEqual(["read_events", "read_entities", "read_candidates"]);
    expect(capabilitiesFor("support")).toEqual([
      "read_events",
      "read_entities",
      "read_identity",
      // #2563 — payer credential administration.
      "manage_payer_credentials",
      "reveal_pii",
      "read_candidates",
      // #2562 - worker account control.
      "manage_worker_account",
      // #2561 - candidate-field corrections.
      "edit_candidates",
      // #2750 - the worker desk (owner ruling 2026-11-17). Tail-appended.
      "work_reach_desk",
      // #2751 - the Managed Hiring desk (owner ruling 2026-11-18). Tail-appended.
      "work_managed_hiring",
    ]);
    expect(capabilitiesFor("ops_admin")).toEqual([
      "read_events",
      "read_entities",
      "read_identity",
      "export",
      "suspend_payer",
      "grant_credits",
      "force_close_posting",
      "flag_worker",
      // 0093 — taxonomy authorship. Appended at the TAIL of ops_admin's grant deliberately:
      // this literal is order-sensitive against `ADMIN_CAPABILITIES`, and placing the new
      // capability anywhere but the end of the governed-write block would move an existing row.
      "review_skill_candidates",
      // #2563 — payer credential administration.
      "manage_payer_credentials",
      "read_candidates",
      // #2562 — worker account control.
      "manage_worker_account",
      // #2566 — posting/job correction + visibility.
      "manage_postings",
      // #2564 — company records.
      "manage_companies",
      // #2561 — candidate-field corrections.
      "edit_candidates",
      // #2755 — the business numbers screen.
      "read_business_numbers",
      // #2887 — the moved students' visibility switch.
      "manage_student_visibility",
      // #2750 — the worker desk (owner ruling 2026-11-17). Tail-appended.
      "work_reach_desk",
      // #2751 — the Managed Hiring desk (owner ruling 2026-11-18). Tail-appended.
      "work_managed_hiring",
      // #2770 — replay a dead outbound signal (owner ruling 2026-12-07). Tail-appended.
      "replay_outbound_signals",
    ]);
    // super_admin holds everything — the one role for which the list is the whole vocabulary.
    expect(capabilitiesFor("super_admin")).toEqual([...ADMIN_CAPABILITIES]);
  });

  it("no role but super_admin is handed a break-glass capability", () => {
    for (const role of ["ops_admin", "support", "analyst"] as AdminRole[]) {
      expect(capabilitiesFor(role)).not.toContain("toggle_kill_switch");
      expect(capabilitiesFor(role)).not.toContain("manage_admins");
      // #2750 - every company's price and limits at once: super_admin only.
      expect(capabilitiesFor(role)).not.toContain("manage_credit_rules");
      // #2750 - a waiver frees a company's RVM applicants: super_admin only.
      expect(capabilitiesFor(role)).not.toContain("manage_waivers");
    }
  });
});
