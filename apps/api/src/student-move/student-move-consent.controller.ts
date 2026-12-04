import { Body, Controller, Get, Headers, HttpCode, Ip, Post, UseGuards } from "@nestjs/common";
import { z } from "zod";
import {
  CurrentWorker,
  WorkerAuthGuard,
  type AuthenticatedWorker,
} from "../auth/worker-auth.guard";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";
import { CURRENT_STUDENT_MOVE_CONSENT_VERSION } from "./student-move-consent";
import { StudentMoveConsentService } from "./student-move-consent.service";

/** Agree: the text version the app showed. Only the current one is accepted (400 otherwise). */
export const AcceptStudentMoveConsentSchema = z
  .object({ text_version: z.literal(CURRENT_STUDENT_MOVE_CONSENT_VERSION) })
  .strict();
export type AcceptStudentMoveConsentDto = z.infer<typeof AcceptStudentMoveConsentSchema>;

/**
 * #3125 — the student's own consent to the move, for the worker app (#3126). Worker-authed: the
 * subject is always the session's worker, never a body id. All three are a 404 while
 * STUDENT_MOVE_CONSENT_ENABLED is off.
 */
@Controller("student-move/consent")
export class StudentMoveConsentController {
  constructor(private readonly consent: StudentMoveConsentService) {}

  @Get()
  @UseGuards(WorkerAuthGuard)
  state(@CurrentWorker() worker: AuthenticatedWorker) {
    return this.consent.state(worker.id);
  }

  @Post()
  @HttpCode(201)
  @UseGuards(WorkerAuthGuard)
  accept(
    @CurrentWorker() worker: AuthenticatedWorker,
    @Body(new ZodValidationPipe(AcceptStudentMoveConsentSchema)) dto: AcceptStudentMoveConsentDto,
    @Ip() ip: string,
    @Headers("user-agent") userAgent: string | undefined,
  ) {
    return this.consent.accept(worker.id, dto.text_version, ip, userAgent);
  }

  /**
   * Not on the suspension exemption list (#2562 pins it to the DPDP routes): a suspended worker
   * withdraws everything through `POST /consent/withdraw`, which that list already carries.
   */
  @Post("withdraw")
  @HttpCode(200)
  @UseGuards(WorkerAuthGuard)
  withdraw(@CurrentWorker() worker: AuthenticatedWorker) {
    return this.consent.withdraw(worker.id);
  }
}
