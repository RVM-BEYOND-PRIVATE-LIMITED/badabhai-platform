import { Body, Controller, HttpCode, Injectable, Put, UseGuards } from "@nestjs/common";
import { Ctx, type RequestContext } from "../../common/request-context";
import { CAMPUS_LINK_BASE_PATH } from "../../campus-link/campus-link.contract";
import { CampusZodPipe } from "../../campus-link/campus-request";
import { CampusServiceGuard } from "../../campus-link/campus-service.guard";
import {
  CampusAdminEventSchema,
  CampusAdminEventsService,
  type CampusAdminEvent,
  type CampusAdminEventResult,
} from "./campus-admin-events.service";

/**
 * The Campus service guard WITHOUT the CAMPUS_LINK_ENABLED switch (security review B7): a Campus
 * admin deactivation must land even while the Campus link routes are off. The address allow-list,
 * the sha256 token, the rate cap and the audit row all still apply (the parent's steps 2-4).
 */
@Injectable()
export class CampusAdminEventsGuard extends CampusServiceGuard {
  protected override routesEnabled(): boolean {
    return true;
  }
}

/**
 * #3240 / ADR-0074 §6 — Campus → BadaBhai admin events through Campus's integration outbox:
 * `admin.deactivated`, `admin.role_changed`, `admin.reactivated`. 200 with the result; 400 on a
 * contract error (do not retry); 503 / 429 → retry with backoff.
 */
@Controller(CAMPUS_LINK_BASE_PATH)
@UseGuards(CampusAdminEventsGuard)
export class CampusAdminEventsController {
  constructor(private readonly service: CampusAdminEventsService) {}

  @Put("admin-events")
  @HttpCode(200)
  async receive(
    @Body(new CampusZodPipe(CampusAdminEventSchema)) body: CampusAdminEvent,
    @Ctx() ctx: RequestContext,
  ): Promise<{ event_id: string; result: CampusAdminEventResult }> {
    return { event_id: body.event_id, result: await this.service.apply(body, ctx) };
  }
}
