import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Put,
  UseGuards,
} from "@nestjs/common";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import { Ctx, type RequestContext } from "../common/request-context";
import { CurrentPayer, PayerAuthGuard, type AuthenticatedPayer } from "../payers/payer-auth.guard";
import { PayerCompanyProfileGuard } from "../payers/payer-company-profile.guard";
import {
  OnlineInterviewParamsSchema,
  ScheduleOnlineInterviewSchema,
  type OnlineInterviewParamsDto,
  type ScheduleOnlineInterviewDto,
} from "./online-interviews.dto";
import { OnlineInterviewsService, type OnlineInterviewView } from "./online-interviews.service";

/**
 * #3227 — a company's online interview (Google Meet) with a Campus-student applicant. HTTP only.
 *
 * `payer/reach/jobs/:jobId/applicants/:workerId/online-interview`: a sub-resource of the applicant
 * row, like the stage board (`…/stage`). The SESSION payer is the actor; the service resolves the
 * tenant key and checks the posting is the company's (`findOwnedJobRef`). The switch off, another
 * company's posting, an unknown one and no application are one neutral 404.
 *
 *  - `GET`    → `{ interview }` (null when none is set).
 *  - `PUT`    → set or move it: `{ interview_at, duration_minutes? }`. 409
 *    `ONLINE_INTERVIEW_NOT_CAMPUS_STUDENT` / `ONLINE_INTERVIEW_NO_STUDENT_EMAIL`; 503
 *    `ONLINE_INTERVIEW_MEET_UNAVAILABLE` when Google cannot make the link (nothing saved).
 *  - `DELETE` → cancel it; 404 when there is none.
 *
 * `no-store`: the answer carries a Meet link and, later, a recording link.
 */
@Controller("payer/reach")
@UseGuards(PayerAuthGuard, PayerCompanyProfileGuard)
export class PayerOnlineInterviewsController {
  constructor(private readonly interviews: OnlineInterviewsService) {}

  @Get("jobs/:jobId/applicants/:workerId/online-interview")
  @Header("Cache-Control", "no-store")
  async getInterview(
    @Param(new ZodValidationPipe(OnlineInterviewParamsSchema)) params: OnlineInterviewParamsDto,
    @CurrentPayer() payer: AuthenticatedPayer,
  ): Promise<{ interview: OnlineInterviewView | null }> {
    const interview = await this.interviews.get(
      { kind: "company", actorPayerId: payer.id },
      params.jobId,
      params.workerId,
    );
    return { interview };
  }

  @Put("jobs/:jobId/applicants/:workerId/online-interview")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async scheduleInterview(
    @Param(new ZodValidationPipe(OnlineInterviewParamsSchema)) params: OnlineInterviewParamsDto,
    @Body(new ZodValidationPipe(ScheduleOnlineInterviewSchema)) body: ScheduleOnlineInterviewDto,
    @CurrentPayer() payer: AuthenticatedPayer,
    @Ctx() ctx: RequestContext,
  ): Promise<{ interview: OnlineInterviewView }> {
    const interview = await this.interviews.schedule(
      { kind: "company", actorPayerId: payer.id },
      {
        postingId: params.jobId,
        workerId: params.workerId,
        interviewAt: new Date(body.interview_at),
        ...(body.duration_minutes !== undefined ? { durationMinutes: body.duration_minutes } : {}),
      },
      ctx,
    );
    return { interview };
  }

  @Delete("jobs/:jobId/applicants/:workerId/online-interview")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async cancelInterview(
    @Param(new ZodValidationPipe(OnlineInterviewParamsSchema)) params: OnlineInterviewParamsDto,
    @CurrentPayer() payer: AuthenticatedPayer,
    @Ctx() ctx: RequestContext,
  ): Promise<{ interview: OnlineInterviewView }> {
    const interview = await this.interviews.cancel(
      { kind: "company", actorPayerId: payer.id },
      params.jobId,
      params.workerId,
      ctx,
    );
    return { interview };
  }
}
