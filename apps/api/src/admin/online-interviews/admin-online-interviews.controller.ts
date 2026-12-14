import { Body, Controller, Delete, Get, HttpCode, Param, Put, UseGuards } from "@nestjs/common";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { Ctx, type RequestContext } from "../../common/request-context";
import {
  OnlineInterviewParamsSchema,
  ScheduleOnlineInterviewSchema,
  type OnlineInterviewParamsDto,
  type ScheduleOnlineInterviewDto,
} from "../../online-interviews/online-interviews.dto";
import {
  OnlineInterviewsService,
  type OnlineInterviewView,
} from "../../online-interviews/online-interviews.service";
import { AdminAuthGuard, CurrentAdmin, type AuthenticatedAdmin } from "../admin-auth.guard";
import { AdminRolesGuard, RequireAdminRole } from "../admin-roles.guard";

/**
 * #3227 — an admin sets, moves or cancels a Campus-student applicant's online interview for ANY
 * company (owner ruling 2026-12-14: the company and an admin may both schedule). The same rules as
 * the company route (`OnlineInterviewsService`): only a Campus student with an email, a Meet link
 * or nothing, and the owner company's place on `ONLINE_INTERVIEWS_ROLLOUT`. `manage_postings`, the
 * capability the job desk already holds. HTTP only.
 */
@Controller("admin/online-interviews")
@UseGuards(AdminAuthGuard, AdminRolesGuard)
export class AdminOnlineInterviewsController {
  constructor(private readonly interviews: OnlineInterviewsService) {}

  @Get("jobs/:jobId/applicants/:workerId")
  @RequireAdminRole("manage_postings")
  async getInterview(
    @Param(new ZodValidationPipe(OnlineInterviewParamsSchema)) params: OnlineInterviewParamsDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
  ): Promise<{ interview: OnlineInterviewView | null }> {
    const interview = await this.interviews.get(
      { kind: "admin", adminId: admin.id },
      params.jobId,
      params.workerId,
    );
    return { interview };
  }

  @Put("jobs/:jobId/applicants/:workerId")
  @HttpCode(200)
  @RequireAdminRole("manage_postings")
  async scheduleInterview(
    @Param(new ZodValidationPipe(OnlineInterviewParamsSchema)) params: OnlineInterviewParamsDto,
    @Body(new ZodValidationPipe(ScheduleOnlineInterviewSchema)) body: ScheduleOnlineInterviewDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Ctx() ctx: RequestContext,
  ): Promise<{ interview: OnlineInterviewView }> {
    const interview = await this.interviews.schedule(
      { kind: "admin", adminId: admin.id },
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

  @Delete("jobs/:jobId/applicants/:workerId")
  @HttpCode(200)
  @RequireAdminRole("manage_postings")
  async cancelInterview(
    @Param(new ZodValidationPipe(OnlineInterviewParamsSchema)) params: OnlineInterviewParamsDto,
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Ctx() ctx: RequestContext,
  ): Promise<{ interview: OnlineInterviewView }> {
    const interview = await this.interviews.cancel(
      { kind: "admin", adminId: admin.id },
      params.jobId,
      params.workerId,
      ctx,
    );
    return { interview };
  }
}
