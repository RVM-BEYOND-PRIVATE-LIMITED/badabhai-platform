import "reflect-metadata";
import { GLOBAL_MODULE_METADATA } from "@nestjs/common/constants";
import { describe, expect, it } from "vitest";
import { AppModule } from "../app.module";
import { CompanyApprovalModule } from "./company-approval.module";
import { CompanyApprovalRepository } from "./company-approval.repository";
import { CompanyApprovalService } from "./company-approval.service";

const getMeta = (key: string, target: unknown): unknown[] =>
  (Reflect.getMetadata(key, target as object) as unknown[] | undefined) ?? [];

/**
 * #3285 — the gate's wiring. Every consumer takes `CompanyApprovalService` as `@Optional()` (so the
 * hand-built unit instances compile), which also means a wiring gap would not fail the boot: it
 * would silently publish and serve as if the switch were off. This pins what makes Nest inject it
 * everywhere: a @Global module, imported by the root module, providing and exporting the service.
 * (The api's vitest emits no `design:paramtypes`, so this is metadata, not a boot; CI's E2E job
 * boots the real app.)
 */
describe("CompanyApprovalModule wiring", () => {
  it("is @Global and imported by AppModule", () => {
    expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, CompanyApprovalModule)).toBe(true);
    expect(getMeta("imports", AppModule)).toContain(CompanyApprovalModule);
  });

  it("provides its repository and service, and exports the service", () => {
    expect(getMeta("providers", CompanyApprovalModule)).toEqual(
      expect.arrayContaining([CompanyApprovalRepository, CompanyApprovalService]),
    );
    expect(getMeta("exports", CompanyApprovalModule)).toEqual([CompanyApprovalService]);
  });
});
