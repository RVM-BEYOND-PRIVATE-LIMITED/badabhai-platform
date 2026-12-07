import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { AdminAuthGuard, CurrentAdmin, type AuthenticatedAdmin } from "../admin/admin-auth.guard";
import { AdminRolesGuard, RequireAdminRole } from "../admin/admin-roles.guard";
import { Ctx, type RequestContext } from "../common/request-context";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import {
  AdminOutboundSignalsQuerySchema,
  AdminReplayOutboundSignalSchema,
  type AdminOutboundSignalsPage,
  type AdminOutboundSignalsQuery,
  type AdminReplayOutboundSignalDto,
  type AdminReplayOutboundSignalResponse,
} from "./admin-outbound-signals.dto";
import { AdminOutboundSignalsEnabledGuard } from "./outbound-signals-admin.flag";
import { OutboundSignalsAdminService } from "./outbound-signals-admin.service";

/**
 * #2770 — the outbound signals' dead-letter view and replay.
 *
 *   GET  /admin/outbound-signals             read_entities            failed signals, newest first
 *   POST /admin/outbound-signals/:id/replay  replay_outbound_signals  put one dead signal back
 *
 * ONE method-level capability per route. The list is on the `read_entities` floor (all four
 * roles): ids, closed codes, counts and times. The replay is `replay_outbound_signals`
 * (super_admin, ops_admin; owner ruling 2026-12-07).
 *
 * THE ORDER: `AdminAuthGuard` (401 with no session), then `AdminOutboundSignalsEnabledGuard` (404
 * for every role while `ADMIN_OUTBOUND_SIGNALS_ENABLED` is off), then `AdminRolesGuard` (403 for a
 * role without the capability once it is on). The actor is always `@CurrentAdmin().id`.
 *
 * FACELESS, so no `Cache-Control: no-store` (on the admin surface that header means "this body may
 * hold PII").
 */
@Controller("admin/outbound-signals")
@UseGuards(AdminAuthGuard, AdminOutboundSignalsEnabledGuard, AdminRolesGuard)
export class AdminOutboundSignalsController {
  constructor(private readonly signals: OutboundSignalsAdminService) {}

  @Get()
  @RequireAdminRole("read_entities")
  list(
    @Query(new ZodValidationPipe(AdminOutboundSignalsQuerySchema)) query: AdminOutboundSignalsQuery,
  ): Promise<AdminOutboundSignalsPage> {
    return this.signals.list(query);
  }

  @Post(":id/replay")
  @HttpCode(200)
  @RequireAdminRole("replay_outbound_signals")
  replay(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param("id", new ParseUUIDPipe()) id: string,
    @Body(new ZodValidationPipe(AdminReplayOutboundSignalSchema)) dto: AdminReplayOutboundSignalDto,
    @Ctx() ctx: RequestContext,
  ): Promise<AdminReplayOutboundSignalResponse> {
    return this.signals.replay(admin.id, id, dto.reason_text, ctx);
  }
}
