import { Module } from "@nestjs/common";
import { AdminModule } from "../admin/admin.module";
import { AdminOutboundSignalsController } from "./admin-outbound-signals.controller";
import { AdminOutboundSignalsEnabledGuard } from "./outbound-signals-admin.flag";
import { OutboundSignalsModule } from "./outbound-signals.module";

/**
 * #2770 — `/admin/outbound-signals/*`. Its own module, ABOVE `AdminModule` (for `AdminAuthGuard`
 * and `AdminRolesGuard`) and `OutboundSignalsModule`, so neither has to import the other: the payer
 * portal imports `OutboundSignalsModule` for the recorder, and `AdminModule` never sees signals.
 * INERT until `ADMIN_OUTBOUND_SIGNALS_ENABLED` is on: both routes are a neutral 404.
 */
@Module({
  imports: [AdminModule, OutboundSignalsModule],
  controllers: [AdminOutboundSignalsController],
  providers: [AdminOutboundSignalsEnabledGuard],
})
export class AdminOutboundSignalsModule {}
