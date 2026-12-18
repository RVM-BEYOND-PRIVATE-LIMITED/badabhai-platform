import { Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";
import { AuthModule } from "../auth/auth.module";
import { FeatureRolloutModule } from "../feature-rollout/feature-rollout.module";
import { PayersModule } from "../payers/payers.module";
import { ONLINE_INTERVIEW_RECORDING_QUEUE } from "../queue/queue.constants";
import { GoogleCalendarClient } from "./google-calendar.client";
import { GoogleMeetClient } from "./google-meet.client";
import { OnlineInterviewRecordingProcessor } from "./online-interview-recording.processor";
import { OnlineInterviewsMailer } from "./online-interviews.mailer";
import { OnlineInterviewsRepository } from "./online-interviews.repository";
import { OnlineInterviewsService } from "./online-interviews.service";
import { PayerOnlineInterviewsController } from "./payer-online-interviews.controller";
import { WorkerOnlineInterviewsController } from "./worker-online-interviews.controller";

/**
 * #3227 — online interviews (Google Meet) for Campus students, ported from the Campus job portal.
 * The company routes, the worker read (#3231) and the recording sweep live here; the admin routes
 * are AdminModule's (it imports this module; this module never imports AdminModule). The Campus
 * application intake and the student import record the student's email through the exported
 * service.
 *
 * Imports PayersModule (PayerAuthGuard, the tenant resolver, PayersRepository), AuthModule
 * (WorkerAuthGuard, ConsentGuard) and FeatureRolloutModule. PiiCryptoService,
 * EmailNotificationService, EventsService, DATABASE and SERVER_CONFIG are @Global.
 */
@Module({
  imports: [
    AuthModule,
    PayersModule,
    FeatureRolloutModule,
    BullModule.registerQueue({ name: ONLINE_INTERVIEW_RECORDING_QUEUE }),
  ],
  controllers: [PayerOnlineInterviewsController, WorkerOnlineInterviewsController],
  providers: [
    OnlineInterviewsRepository,
    OnlineInterviewsService,
    OnlineInterviewsMailer,
    GoogleMeetClient,
    GoogleCalendarClient,
    OnlineInterviewRecordingProcessor,
  ],
  exports: [OnlineInterviewsService],
})
export class OnlineInterviewsModule {}
