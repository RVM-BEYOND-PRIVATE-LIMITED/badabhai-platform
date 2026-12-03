import { describe, expect, it, vi } from "vitest";
import { NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import type { PayerLogoService } from "../payers/payer-logo.service";
import type { CampusPostingsRepository } from "./campus-postings.repository";
import { CampusCompanyLogoService } from "./campus-company-logo.service";

/** #3115 — Campus gets a company's logo as a short-lived link, only for a company with an RVM posting. */

const COMPANY = "11111111-1111-4111-8111-111111111111";

function make(hasRvmPosting: boolean, getLogo: PayerLogoService["getLogo"]) {
  const postings = { companyHasRvmPosting: vi.fn(async () => hasRvmPosting) };
  const logos = { getLogo: vi.fn(getLogo) };
  const svc = new CampusCompanyLogoService(
    postings as unknown as CampusPostingsRepository,
    logos as unknown as PayerLogoService,
  );
  return { svc, logos };
}

describe("CampusCompanyLogoService", () => {
  it("a company with no posting for RVM students is a 404, and its logo is never read", async () => {
    const { svc, logos } = make(false, async () => {
      throw new Error("must not be called");
    });
    await expect(svc.logoFor(COMPANY)).rejects.toBeInstanceOf(NotFoundException);
    expect(logos.getLogo).not.toHaveBeenCalled();
  });

  it("answers the signed link and the logo's change time", async () => {
    const at = new Date("2026-12-03T05:30:00Z");
    const { svc } = make(true, async () => ({
      logo_url: "https://storage/signed",
      expires_in: 3600,
      content_type: "image/png",
      updated_at: at,
    }));
    expect(await svc.logoFor(COMPANY)).toEqual({
      logo_url: "https://storage/signed",
      expires_in: 3600,
      logo_updated_at: at.toISOString(),
    });
  });

  it("logos switched off read as no logo, never an error", async () => {
    const { svc } = make(true, async () => {
      throw new ServiceUnavailableException("company logos are not enabled");
    });
    expect(await svc.logoFor(COMPANY)).toEqual({
      logo_url: null,
      expires_in: null,
      logo_updated_at: null,
    });
  });

  it("any other failure is not hidden", async () => {
    const { svc } = make(true, async () => {
      throw new Error("storage down");
    });
    await expect(svc.logoFor(COMPANY)).rejects.toThrow("storage down");
  });
});
