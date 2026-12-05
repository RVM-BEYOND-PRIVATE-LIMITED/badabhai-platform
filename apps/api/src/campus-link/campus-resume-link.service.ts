import { Inject, Injectable, Logger } from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import { audienceReachesBadaBhaiWorkers, audienceReachesRvmStudents } from "@badabhai/db";
import { SERVER_CONFIG } from "../config/config.module";
import {
  CampusResumeLinkClient,
  CampusResumeLinkUnavailableError,
  type CampusResumeLink,
} from "./campus-resume-link.client";
import { CampusResumeLinkRepository } from "./campus-resume-link.repository";

/**
 * Which résumé a company gets for one (worker, posting):
 *   - `badabhai` — not a Campus-only job (or the switch is off): today's BadaBhai résumé;
 *   - `campus_link` — the student's own résumé, through Campus's short-lived link;
 *   - `campus_not_available` — a Campus-only job, but Campus gave no link. NEVER the BadaBhai
 *     résumé instead. `retryable` when Campus could not answer (down, slow, misconfigured).
 */
export type CompanyResumeSource =
  | { kind: "badabhai" }
  | { kind: "campus_link"; link: CampusResumeLink }
  | { kind: "campus_not_available"; retryable: boolean };

/**
 * #3119 item 5 (owner, 3 Dec 2026) — on a Campus-only job (audience `rvm_students`) the company
 * sees the student's OWN résumé, through Campus's 10-minute link; on every other job, the
 * BadaBhai résumé. Behind CAMPUS_RESUME_LINK_ENABLED (off: always `badabhai`, nothing is read and
 * Campus is never called).
 *
 * Campus-only is the TS twins' answer (an RVM part and no worker part), never a literal.
 */
@Injectable()
export class CampusResumeLinkService {
  private readonly logger = new Logger(CampusResumeLinkService.name);

  constructor(
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    private readonly repo: CampusResumeLinkRepository,
    private readonly client: CampusResumeLinkClient,
  ) {}

  async sourceFor(workerId: string, jobPostingId: string | null): Promise<CompanyResumeSource> {
    if (!this.config.CAMPUS_RESUME_LINK_ENABLED || jobPostingId === null) {
      return { kind: "badabhai" };
    }
    const context = await this.repo.contextFor(workerId, jobPostingId);
    if (context === null) return { kind: "badabhai" };
    const campusOnly =
      audienceReachesRvmStudents(context.audience) &&
      !audienceReachesBadaBhaiWorkers(context.audience);
    if (!campusOnly) return { kind: "badabhai" };

    if (context.campusApplicationId === null) {
      // No live Campus application from him on this job: there is nothing to ask Campus for.
      this.logger.log(`campus résumé: no live Campus application posting=${jobPostingId}`);
      return { kind: "campus_not_available", retryable: false };
    }
    try {
      const answer = await this.client.resumeLink(context.campusApplicationId, jobPostingId);
      if (answer.kind === "refused") {
        this.logger.log(`campus résumé: Campus refused posting=${jobPostingId}`);
        return { kind: "campus_not_available", retryable: false };
      }
      return { kind: "campus_link", link: answer.link };
    } catch (err) {
      if (err instanceof CampusResumeLinkUnavailableError) {
        // The failure kind only: never the URL, a body, a name or a phone.
        this.logger.warn(
          `campus résumé: Campus unavailable (${err.failure}) posting=${jobPostingId}`,
        );
        return { kind: "campus_not_available", retryable: true };
      }
      throw err;
    }
  }
}
