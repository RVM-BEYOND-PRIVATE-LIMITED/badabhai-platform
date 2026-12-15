import { Module } from "@nestjs/common";
import { EventsModule } from "../../events/events.module";
import { CampusLinkModule } from "../../campus-link/campus-link.module";
import { AdminModule } from "../admin.module";
import {
  CampusAdminEventsController,
  CampusAdminEventsGuard,
} from "./campus-admin-events.controller";
import { CampusAdminEventsService } from "./campus-admin-events.service";

/**
 * #3240 / ADR-0074 §6 — the Campus admin-events receiver. A leaf above AdminModule (its admin and
 * link repositories) and CampusLinkModule (the Campus call audit the guard writes).
 */
@Module({
  imports: [AdminModule, CampusLinkModule, EventsModule],
  controllers: [CampusAdminEventsController],
  providers: [CampusAdminEventsGuard, CampusAdminEventsService],
})
export class CampusAdminEventsModule {}
