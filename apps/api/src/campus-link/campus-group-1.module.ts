import { Module } from "@nestjs/common";
import { CampusLinkModule } from "./campus-link.module";
import { CampusGroup1Controller } from "./campus-group-1.controller";
import { CampusGroup1Repository } from "./campus-group-1.repository";
import { CampusGroup1Service } from "./campus-group-1.service";

/**
 * #3204 B5 — the Group 1 list on the Campus link, behind the same `CampusServiceGuard`.
 *
 * ITS OWN MODULE, imported only by `AppModule`, like `CampusTradesModule`: `CampusLinkModule`
 * gives the guard its audit repository; `MatchConfigService` (the rank key's `tierFloorMonths`)
 * and `WorkerSkillsRepository` (whether BadaBhai sees a job) come from the global `MatchModule`.
 * DATABASE is global too.
 */
@Module({
  imports: [CampusLinkModule],
  controllers: [CampusGroup1Controller],
  providers: [CampusGroup1Repository, CampusGroup1Service],
})
export class CampusGroup1Module {}
