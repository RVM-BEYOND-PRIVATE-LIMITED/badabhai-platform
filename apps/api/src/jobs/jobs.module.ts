import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { EventsModule } from "../events/events.module";
import { PostingTradesModule } from "../posting-trades/posting-trades.module";
import { JobsController } from "./jobs.controller";
import { JobsService } from "./jobs.service";
import { JobsRepository } from "./jobs.repository";
import { RvmCampusJobsController } from "./rvm-campus-jobs.controller";
import { RvmCampusJobsRepository } from "./rvm-campus-jobs.repository";
import { RvmCampusJobsService } from "./rvm-campus-jobs.service";

/**
 * Worker-scoped job detail read (ADR-0024 final addendum, 2026-07-16): the
 * single `GET /jobs/:jobId` projection that replaces the worker-app's
 * client-side job-detail mock. One read, one module — deliberately separate from
 * ApplicationsModule (the swipe surface) so the ADR-0024 privacy projection has
 * one obvious home.
 *
 * Imports AuthModule for the two worker-route guards: WorkerAuthGuard and
 * ConsentGuard. AuthModule EXPORTS both guards AND their dependencies
 * (SessionService, ConsentRepository) so Nest can resolve each guard's ctor deps
 * in THIS module's injector when @UseGuards applies them (mirrors
 * ApplicationsModule). The Drizzle DATABASE (DatabaseModule) is @Global, so it
 * needs no import here.
 *
 * EventsModule is imported for `GET /jobs/search` ONLY (#822). The detail read still emits
 * nothing by ruling (ADR-0024 final addendum §"Event ruling") — it is a pure re-read of
 * content `feed.shown` already evented. A search is a new worker ACTION, so §3 Event First
 * applies to it and not to the read beside it.
 */
@Module({
  imports: [AuthModule, EventsModule, PostingTradesModule],
  // #3119 — the greyed "for RVM Campus students only" cards (the course funnel).
  controllers: [JobsController, RvmCampusJobsController],
  providers: [JobsService, JobsRepository, RvmCampusJobsService, RvmCampusJobsRepository],
  // ADR-0044 — the post-completion chat companion counts "new jobs for your profile" with the SAME
  // membership rule this module's job search uses (#1240: `reach_skill_ids` overlap,
  // applied/skipped excluded), so the chat and the search can never disagree about which jobs
  // match. The
  // REPOSITORY is exported, not JobsService: `searchJobs` emits `job.search_performed` for a
  // worker's typed search, and a chat recap is not a search.
  exports: [JobsRepository],
})
export class JobsModule {}
