import { Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { PayerLogoService } from "../payers/payer-logo.service";
import { CampusPostingsRepository } from "./campus-postings.repository";

/** What `GET companies/:company_id/logo` answers (`CampusCompanyLogoResponseSchema`). */
export interface CampusCompanyLogoAnswer {
  logo_url: string | null;
  expires_in: number | null;
  logo_updated_at: string | null;
}

/**
 * #3115 (switch-over phase 2b) — a company's logo for Campus, as a short-lived link.
 *
 * The logo is stored once, on BadaBhai, in a private bucket (`PayerLogoService`). Campus never reads
 * the bucket and never stores a link: the feed carries only `company.logo_updated_at`, and Campus
 * asks here each time it shows the logo.
 *
 * ONLY FOR A COMPANY WITH A POSTING FOR RVM STUDENTS: any other id is a 404, so the route cannot be
 * used to walk every company's logo. Logos switched off (`COMPANY_LOGOS_BUCKET` empty) read as no
 * logo, never an error: Campus shows its placeholder either way.
 */
@Injectable()
export class CampusCompanyLogoService {
  constructor(
    private readonly postings: CampusPostingsRepository,
    private readonly logos: PayerLogoService,
  ) {}

  async logoFor(companyId: string): Promise<CampusCompanyLogoAnswer> {
    if (!(await this.postings.companyHasRvmPosting(companyId))) {
      throw new NotFoundException("company not found");
    }
    try {
      const logo = await this.logos.getLogo(companyId);
      return {
        logo_url: logo.logo_url,
        expires_in: logo.expires_in,
        logo_updated_at: logo.updated_at?.toISOString() ?? null,
      };
    } catch (err) {
      if (err instanceof ServiceUnavailableException) {
        return { logo_url: null, expires_in: null, logo_updated_at: null };
      }
      throw err;
    }
  }
}
