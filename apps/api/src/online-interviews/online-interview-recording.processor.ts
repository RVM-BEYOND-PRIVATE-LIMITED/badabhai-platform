import { InjectQueue, Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger, type OnApplicationBootstrap } from "@nestjs/common";
import type { Queue } from "bullmq";
import {
  ONLINE_INTERVIEW_RECORDING_QUEUE,
  ONLINE_INTERVIEW_RECORDING_SCHEDULER_ID,
} from "../queue/queue.constants";
import { OnlineInterviewsService, type RecordingSweepResult } from "./online-interviews.service";

/** How often the sweep runs: every 15 minutes, as the Campus cron does. */
export const ONLINE_INTERVIEW_RECORDING_EVERY_MS = 15 * 60 * 1000;
export const ONLINE_INTERVIEW_RECORDING_BATCH = 200;

/**
 * #3227 — the recording sweep's clock: a BullMQ repeatable tick. The rule lives in
 * {@link OnlineInterviewsService.sweepRecordings}; this only supplies the clock. Inert while
 * `ONLINE_INTERVIEWS_ROLLOUT` is off (or the Google settings are missing).
 */
@Processor(ONLINE_INTERVIEW_RECORDING_QUEUE)
export class OnlineInterviewRecordingProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(OnlineInterviewRecordingProcessor.name);

  constructor(
    private readonly interviews: OnlineInterviewsService,
    @InjectQueue(ONLINE_INTERVIEW_RECORDING_QUEUE) private readonly queue: Queue,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.queue.upsertJobScheduler(ONLINE_INTERVIEW_RECORDING_SCHEDULER_ID, {
        every: ONLINE_INTERVIEW_RECORDING_EVERY_MS,
      });
    } catch (err) {
      this.logger.warn(
        `online interview recording scheduler registration failed; a previously-registered ` +
          `scheduler keeps ticking and the next boot re-asserts it ` +
          `(reason: ${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }

  async process(): Promise<RecordingSweepResult> {
    const result = await this.interviews.sweepRecordings(ONLINE_INTERVIEW_RECORDING_BATCH);
    if (!result.skipped && result.considered > 0) {
      this.logger.log(
        `online interview recordings: considered=${result.considered} moved=${result.moved} errors=${result.errors}`,
      );
    }
    return result;
  }
}
