import { describe, expect, it } from "vitest";
import { CAMPUS_ADMIN_ROLES } from "@badabhai/db";
import {
  CAMPUS_MAPPABLE_ROLES,
  CAMPUS_ROLE_TO_ADMIN_ROLE,
  DEFAULT_RETURN_TO,
  normalizeReturnTo,
} from "./campus-sso.contract";

describe("the Campus role map (owner ruling R1)", () => {
  it("maps every Campus role and never to super_admin", () => {
    for (const role of CAMPUS_ADMIN_ROLES) expect(CAMPUS_ROLE_TO_ADMIN_ROLE[role]).toBeDefined();
    expect(CAMPUS_MAPPABLE_ROLES).not.toContain("super_admin");
  });

  it("is the ruling exactly: super_admin → ops_admin; finance_admin and Job Admin → analyst", () => {
    expect(CAMPUS_ROLE_TO_ADMIN_ROLE).toEqual({
      super_admin: "ops_admin",
      finance_admin: "analyst",
      admin: "analyst",
    });
  });
});

describe("normalizeReturnTo (security review S2)", () => {
  it("defaults to the portal home \"/\" (admin-web has no /dashboard page; it 404'd on 16 Dec)", () => {
    expect(DEFAULT_RETURN_TO).toBe("/");
  });

  it.each([
    ["/dashboard", "/dashboard"],
    ["/candidates?q=welder&page=2", "/candidates?q=welder&page=2"],
    ["/candidates#top", "/candidates"],
    ["/a/../companies", "/companies"],
  ])("keeps the same-site path %s", (raw, out) => {
    expect(normalizeReturnTo(raw)).toBe(out);
  });

  it.each([
    [undefined],
    [""],
    ["dashboard"],
    ["https://evil.example/x"],
    ["//evil.example"],
    ["/\\evil.example"],
    ["/\t/evil.example"],
    ["/\n/evil.example"],
    ["/%2f/evil.example"],
    ["/%5Cevil.example"],
    ["/login"],
    ["/logout"],
    ["/auth/campus/start"],
    [`/${"a".repeat(600)}`],
  ])("falls back to the default for %j", (raw) => {
    expect(normalizeReturnTo(raw as string | undefined)).toBe(DEFAULT_RETURN_TO);
  });
});
