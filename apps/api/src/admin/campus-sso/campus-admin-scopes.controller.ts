import { Body, Controller, HttpCode, Put, UseGuards } from "@nestjs/common";
import { Ctx, type RequestContext } from "../../common/request-context";
import { CAMPUS_LINK_BASE_PATH } from "../../campus-link/campus-link.contract";
import { CampusZodPipe } from "../../campus-link/campus-request";
import { CampusAdminEventsGuard } from "./campus-admin-events.controller";
import {
  CampusAdminScopeSnapshotSchema,
  CampusAdminScopesService,
  type CampusAdminScopeResult,
  type CampusAdminScopeSnapshot,
} from "./campus-admin-scopes.service";

/**
 * #3242 / ADR-0075 — Campus pushes a Job Admin's full company/job assignment snapshot. Behind the
 * same Campus service guard as `admin-events` (token, IP allow-list, rate cap, per-call audit),
 * with the switch bypass so a scope revocation lands even while Campus link routes are off.
 */
@Controller(CAMPUS_LINK_BASE_PATH)
@UseGuards(CampusAdminEventsGuard)
export class CampusAdminScopesController {
  constructor(private readonly service: CampusAdminScopesService) {}

  @Put("admin-scopes")
  @HttpCode(200)
  async receive(
    @Body(new CampusZodPipe(CampusAdminScopeSnapshotSchema)) body: CampusAdminScopeSnapshot,
    @Ctx() ctx: RequestContext,
  ): Promise<{ event_id: string; result: CampusAdminScopeResult }> {
    return { event_id: body.event_id, result: await this.service.apply(body, ctx) };
  }
}
