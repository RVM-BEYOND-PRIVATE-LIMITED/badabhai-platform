import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  CurrentWorker,
  WorkerAuthGuard,
  type AuthenticatedWorker,
} from "../auth/worker-auth.guard";
import { ConsentGuard } from "../auth/consent.guard";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import { RvmCampusJobsQuerySchema, type RvmCampusJobsQueryDto } from "./rvm-campus-jobs.dto";
import { RvmCampusJobsService } from "./rvm-campus-jobs.service";

/**
 * #3119 — `GET /rvm-campus-jobs`: Campus-only jobs as greyed cards for a BadaBhai worker (the
 * course funnel), or with "Apply on Campus" for an RVM student. Same guard chain as `/feed` and
 * `/jobs/:id` (a signed-in worker with active consent). Its own path, never under `jobs/`, so it can
 * never collide with `jobs/:jobId`.
 */
@Controller()
export class RvmCampusJobsController {
  constructor(private readonly service: RvmCampusJobsService) {}

  @Get("rvm-campus-jobs")
  @UseGuards(WorkerAuthGuard, ConsentGuard)
  list(
    @CurrentWorker() worker: AuthenticatedWorker,
    @Query(new ZodValidationPipe(RvmCampusJobsQuerySchema)) query: RvmCampusJobsQueryDto,
  ) {
    return this.service.list(worker.id, query);
  }
}
