import { forwardRef, Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { StudentMoveConsentRepository } from "./student-move-consent";
import { StudentMoveConsentController } from "./student-move-consent.controller";
import { StudentMoveConsentService } from "./student-move-consent.service";

/**
 * #3125 — the student's own consent to the move (`/student-move/consent`, worker-authed).
 * DATABASE, SERVER_CONFIG and PiiCryptoService come from global modules; AuthModule for the
 * worker guard, as ConsentModule does.
 */
@Module({
  imports: [forwardRef(() => AuthModule)],
  controllers: [StudentMoveConsentController],
  providers: [StudentMoveConsentService, StudentMoveConsentRepository],
})
export class StudentMoveConsentModule {}
