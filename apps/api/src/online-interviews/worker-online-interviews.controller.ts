import { Controller, Get, Header, Param, UseGuards } from "@nestjs/common";
import { ConsentGuard } from "../auth/consent.guard";
import {
  CurrentWorker,
  WorkerAuthGuard,
  type AuthenticatedWorker,
} from "../auth/worker-auth.guard";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import {
  WorkerOnlineInterviewParamsSchema,
  type WorkerOnlineInterviewParamsDto,
} from "./online-interviews.dto";
import {
  OnlineInterviewsService,
  type WorkerOnlineInterviewView,
} from "./online-interviews.service";

/**
 * #3231 — the signed-in worker's read of their own application's online interview.
 * Worker session only (`WorkerAuthGuard` then `ConsentGuard`); the worker id comes from
 * the session, never the request. Neutral 404 while the switch is off, for someone else's
 * application, or while the application's company is off the switch; `{ interview: null }`
 * when the worker's own application has none. `no-store`: the answer carries the Meet link.
 */
@Controller("worker")
@UseGuards(WorkerAuthGuard, ConsentGuard)
export class WorkerOnlineInterviewsController {
  constructor(private readonly interviews: OnlineInterviewsService) {}

  @Get("applications/:applicationId/online-interview")
  @Header("Cache-Control", "no-store")
  async getInterview(
    @Param(new ZodValidationPipe(WorkerOnlineInterviewParamsSchema))
    params: WorkerOnlineInterviewParamsDto,
    @CurrentWorker() worker: AuthenticatedWorker,
  ): Promise<{ interview: WorkerOnlineInterviewView | null }> {
    const interview = await this.interviews.getForWorker(worker.id, params.applicationId);
    return { interview };
  }
}
