import { Controller, Get, Param, Query, UseGuards } from "@nestjs/common";
import type { z } from "zod";
import { campusCall } from "./campus-errors";
import {
  CAMPUS_LINK_BASE_PATH,
  CampusGroup1QuerySchema,
  CampusJobPostingIdSchema,
} from "./campus-link.contract";
import { CampusGroup1Service, type CampusGroup1Page } from "./campus-group-1.service";
import { CampusZodPipe } from "./campus-request";
import { CampusServiceGuard } from "./campus-service.guard";

/**
 * #3204 B5 — the Group 1 students for one job, `student_ref`s only (ADR-0067 amendment of 11 Dec
 * 2026, D7). HTTP ONLY: the rule is `CampusGroup1Service`'s.
 *
 * Behind `CampusServiceGuard` (its own token, the address allow-list, the per-minute cap, an audit
 * row per call; a neutral 404 while `CAMPUS_LINK_ENABLED` is off). Read-only: no
 * `Idempotency-Key`, no event. A bad id, cursor or limit is a 400 `VALIDATION_FAILED`.
 */
@Controller(CAMPUS_LINK_BASE_PATH)
@UseGuards(CampusServiceGuard)
export class CampusGroup1Controller {
  constructor(private readonly group1: CampusGroup1Service) {}

  @Get("job-postings/:id/group-1-students")
  list(
    @Param("id", new CampusZodPipe(CampusJobPostingIdSchema)) id: string,
    @Query(new CampusZodPipe(CampusGroup1QuerySchema))
    query: z.infer<typeof CampusGroup1QuerySchema>,
  ): Promise<CampusGroup1Page> {
    return campusCall(() => this.group1.list(id, query));
  }
}
