import { Module } from "@nestjs/common";
import { PostingTradesModule } from "../posting-trades/posting-trades.module";
import { CampusLinkModule } from "./campus-link.module";
import { CampusTradesController } from "./campus-trades.controller";

/**
 * #3204 B1 — the trade catalogue on the Campus link, behind the same `CampusServiceGuard`.
 *
 * A MODULE OF ITS OWN, imported only by `AppModule`, like `CampusJobsModule`: it needs
 * `PostingTradesModule`, which imports `ProfilingModule`, which imports `CampusLinkModule` for its AI
 * gate. Inside `CampusLinkModule` that edge would close a cycle; here every edge points one way.
 */
@Module({
  imports: [CampusLinkModule, PostingTradesModule],
  controllers: [CampusTradesController],
})
export class CampusTradesModule {}
