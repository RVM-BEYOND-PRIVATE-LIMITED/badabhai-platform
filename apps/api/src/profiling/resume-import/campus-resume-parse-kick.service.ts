import { InjectQueue } from "@nestjs/bullmq";
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Queue } from "bullmq";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { ServerConfig } from "@badabhai/config";
import type { Database } from "@badabhai/db";

import { SERVER_CONFIG } from "../../config/config.module";
import { DATABASE } from "../../database/database.module";
import {
  RESUME_IMPORT_PARSE_QUEUE,
  type ResumeImportParseJobData,
} from "../../queue/queue.constants";
import { studentResumeImportEnabled } from "../../student-move/student-move.flag";

/** Per tick, oldest first: a backlog drains across ticks, never in one unbounded run. */
export const CAMPUS_RESUME_KICK_BATCH_LIMIT = 100;

/**
 * #3125 item 4 — starts the parse of a moved student's Campus résumé.
 *
 * The import CLI registers his Campus résumé as HIS résumé import (`worker_resume_import` at
 * `uploaded`, plus a `student_resume_imports` row), but it cannot reach production's queue. So the
 * résumé-import sweep calls this on every tick: it queues the SAME parse job his own upload's
 * confirm queues (`RESUME_IMPORT_PARSE_QUEUE`), and ADR-0041's pipeline runs unchanged, with every
 * gate it already has (#2752's institute AI gate needs BadaBhai's own consent; output validation;
 * ADR-0047 G1).
 *
 * WHO. Only a row whose import is still `uploaded`, not yet queued, and whose worker's move consent
 * is still live: a student who withdrew is never parsed (what moved stays his data, but nothing
 * new runs on it).
 *
 * CLAIM, THEN QUEUE. The row is claimed by stamping `parse_requested_at` (a guarded UPDATE, so two
 * API processes never queue it twice). If the queue refuses, the claim is released and the next
 * tick tries again. No event: queuing is not a state change of the import, and the parse emits
 * its own (`profile.resume_parsed` / `_parse_failed`), exactly as after his own upload.
 *
 * Off (STUDENT_RESUME_IMPORT_ENABLED unset, the default), or with migration 0204 not applied: it
 * reads nothing and queues nothing.
 */
@Injectable()
export class CampusResumeParseKickService {
  private readonly logger = new Logger(CampusResumeParseKickService.name);
  private readonly enabled: boolean;
  private tableMissingLogged = false;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @InjectQueue(RESUME_IMPORT_PARSE_QUEUE)
    private readonly parseQueue: Queue<ResumeImportParseJobData>,
    @Inject(SERVER_CONFIG) config: Pick<ServerConfig, "STUDENT_RESUME_IMPORT_ENABLED">,
  ) {
    this.enabled = studentResumeImportEnabled(config);
  }

  /** One tick. Returns how many parses it queued. Never throws (a sweep must not die). */
  async kick(): Promise<number> {
    if (!this.enabled) return 0;
    try {
      if (!(await this.tablePresent())) {
        if (!this.tableMissingLogged) {
          this.logger.error(
            "student_resume_imports missing with STUDENT_RESUME_IMPORT_ENABLED on; apply 0204",
          );
          this.tableMissingLogged = true;
        }
        return 0;
      }
      const due = (await this.db.execute(sql`
        SELECT s.import_id, s.worker_id
        FROM student_resume_imports s
        JOIN worker_resume_import r ON r.id = s.import_id
        WHERE s.parse_requested_at IS NULL
          AND r.status = 'uploaded'
          AND EXISTS (
            SELECT 1 FROM student_move_consents c
            WHERE c.worker_id = s.worker_id AND c.withdrawn_at IS NULL
          )
        ORDER BY s.created_at
        LIMIT ${CAMPUS_RESUME_KICK_BATCH_LIMIT}
      `)) as unknown as { import_id: string; worker_id: string }[];

      let queued = 0;
      for (const row of due) {
        if (await this.queueOne(row.import_id, row.worker_id)) queued += 1;
      }
      if (queued > 0) this.logger.log(`campus résumé parses queued: ${queued}`);
      return queued;
    } catch (err) {
      // The reason class only: never a key, a worker's data or a row.
      this.logger.warn(
        `campus résumé kick failed (reason: ${err instanceof Error ? err.name : "unknown"})`,
      );
      return 0;
    }
  }

  private async queueOne(importId: string, workerId: string): Promise<boolean> {
    const claimed = (await this.db.execute(sql`
      UPDATE student_resume_imports SET parse_requested_at = now()
      WHERE import_id = ${importId}::uuid AND parse_requested_at IS NULL
      RETURNING import_id
    `)) as unknown as unknown[];
    if (claimed.length === 0) return false; // another process claimed it first

    try {
      const correlationId = randomUUID();
      await this.parseQueue.add("parse", {
        importId,
        workerId,
        correlationId,
        requestId: correlationId,
      });
      return true;
    } catch (err) {
      await this.db.execute(sql`
        UPDATE student_resume_imports SET parse_requested_at = NULL
        WHERE import_id = ${importId}::uuid
      `);
      this.logger.warn(
        `campus résumé parse enqueue failed for import ${importId.slice(0, 8)}…; released for ` +
          `the next tick (reason: ${err instanceof Error ? err.name : "unknown"})`,
      );
      return false;
    }
  }

  private async tablePresent(): Promise<boolean> {
    const rows = (await this.db.execute(
      sql`SELECT to_regclass('public.student_resume_imports') IS NOT NULL AS present`,
    )) as unknown as { present?: boolean }[];
    return rows[0]?.present === true;
  }
}
