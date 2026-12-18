import { Controller, Get, NotFoundException, Param, UseGuards } from "@nestjs/common";
import type { z } from "zod";
import { PostingTradesService } from "../posting-trades/posting-trades.service";
import {
  CAMPUS_LINK_BASE_PATH,
  CAMPUS_TRADE_ROLE_KIND,
  type CampusMatchSkillsSchema,
  type CampusTradeCatalogueSchema,
  type CampusTradeFormSchema,
} from "./campus-link.contract";
import { CampusServiceGuard } from "./campus-service.guard";
import { toCampusMatchSkills } from "./campus-match-skills.mapper";
import { toCampusCatalogue, toCampusForm } from "./campus-trades.mapper";

/**
 * #3204 B1 — the Campus profile form's trade catalogue (ADR-0067 amendment of 11 Dec 2026, D1).
 *
 *   GET trades/catalogue    the trade picker: every trade a company may post now, same order.
 *   GET trades/:role_kind   one trade's levels and skill choices; 404 when unknown or switched off.
 *
 * Behind `CampusServiceGuard` (its own token, the address allow-list, the per-minute cap, an audit
 * row per call; a neutral 404 while `CAMPUS_LINK_ENABLED` is off). Read-only, so no
 * `Idempotency-Key` and no event: the guard's audit row records the call, as for `GET ping`.
 *
 * ONE CATALOGUE. Both reads go through `PostingTradesService`, the code behind the company routes
 * `GET /payer/posting-trades/catalogue` and `/:roleKind`, so a student picks from exactly what a
 * company posts with, and the release switch (#3002) governs both. The payer routes are untouched.
 */
@Controller(CAMPUS_LINK_BASE_PATH)
@UseGuards(CampusServiceGuard)
export class CampusTradesController {
  constructor(private readonly trades: PostingTradesService) {}

  // #3301 — the related-skill pairs, posting scope and labels for Campus's matching copy. Built
  // from the single taxonomy source, versioned like the two trade answers.
  @Get("match-skills")
  matchSkills(): z.input<typeof CampusMatchSkillsSchema> {
    return toCampusMatchSkills();
  }

  // Declared before `:role_kind`, so "catalogue" is never read as a role kind.
  @Get("trades/catalogue")
  async catalogue(): Promise<z.input<typeof CampusTradeCatalogueSchema>> {
    return toCampusCatalogue(await this.trades.catalogue());
  }

  @Get("trades/:role_kind")
  async form(@Param("role_kind") roleKind: string): Promise<z.input<typeof CampusTradeFormSchema>> {
    const detail = CAMPUS_TRADE_ROLE_KIND.test(roleKind)
      ? await this.trades.detail(roleKind)
      : null;
    if (detail === null) throw new NotFoundException("no such trade");
    return toCampusForm(detail);
  }
}
