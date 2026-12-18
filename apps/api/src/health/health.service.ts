import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { sql } from "drizzle-orm";
import type { Database } from "@badabhai/db";
import type { ServerConfig } from "@badabhai/config";
import { AiService } from "../ai/ai.service";
import { AiAlertsService } from "../ai/ai-alerts.service";
import { SERVER_CONFIG } from "../config/config.module";
import { DATABASE } from "../database/database.module";
import {
  ACCOUNT_DELETION_QUEUE,
  ACCOUNT_DELETION_SWEEP_SCHEDULER_ID,
  CANDIDATE_INDEX_POLL_SCHEDULER_ID,
  CANDIDATE_INDEX_QUEUE,
  CANDIDATE_INDEX_REBUILD_SCHEDULER_ID,
  RESUME_RENDER_QUEUE,
} from "../queue/queue.constants";

/** Per-dependency readiness state surfaced in the /health body. */
export type DependencyStatus = "up" | "down";

/**
 * TD81 — whether the AI answers this API is currently producing can have come from a
 * REAL LLM at all. This is the field TD81 asks for: "make it LOUD … so nobody mistakes
 * it for real". Reachability alone does not answer it — an ai-service that is up with
 * `AI_ENABLE_REAL_CALLS=false` is just as mocked as one that is not deployed.
 *
 *   - `real`    — the ai-service is reachable AND reports `real_calls_enabled: true`.
 *                 READ THE CAVEAT on `HealthChecks.ai_posture` before trusting this.
 *   - `mock`    — NO answer this API returns can have come from a real LLM, either
 *                 because the ai-service is unreachable (the api falls back to its
 *                 in-process TypeScript mock — TD81's exact scenario) or because the
 *                 ai-service is reachable and says real calls are off.
 *   - `unknown` — reachable, but the posture flag was withheld (TD67 locked posture).
 *                 Honest ignorance, never silently downgraded to `mock`.
 */
export type AiPosture = "real" | "mock" | "unknown";

/**
 * Config-presence state for a provider dependency — `configured` means the required
 * env vars are non-empty, NOT that the provider was reached. See `HealthChecks.storage_config`
 * for the full caveat (same shape as `ai_posture`'s "config-presence only" warning).
 */
export type ConfigPresence = "configured" | "not_configured";

/** Which of the Storage buckets have a non-empty env var set — names only, never content. */
export interface StorageBucketPresence {
  resumes: boolean;
  photos: boolean;
  voice_notes: boolean;
  interview_kit: boolean;
  /**
   * #1191 — the feedback-attachment bucket. Additive to this response, and reported for the
   * reason the block exists at all: the DORMANT state of this feature is invisible from every
   * other surface, because the shipped worker app degrades honestly on the mint 503.
   */
  feedback_attachments: boolean;
  /** #3180 (W-21) - portfolio media uploads (empty = dormant, mint 503s). */
  portfolio: boolean;
  /** #3180 (W-21) - worker-uploaded resumes (empty = dormant, mint 503s). */
  resume_uploads: boolean;
  /** #3180 (W-21) - company logo uploads (empty = dormant, mint 503s). */
  company_logos: boolean;
}

/**
 * A real incident (worker photo upload + resume download failing on a deployed box
 * whose Supabase Storage env was never wired) is what this field exists to catch
 * BEFORE a worker hits it: `GET /health` checked Postgres and Redis, said nothing
 * about Storage, and reported fully healthy while every upload/download 503'd.
 */
export interface StorageConfigChecks {
  /** Both SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY non-empty (StorageService.requireStorage's gate). */
  supabase: ConfigPresence;
  buckets: StorageBucketPresence;
  /** Master switch for the WeasyPrint render step (resume + interview-kit PDFs). */
  resume_render_enabled: boolean;
  /**
   * SOMETHING IS SWITCHED ON THAT CANNOT WORK (#793). True when at least one Storage
   * consumer is ARMED — a bucket name is set, or the resume render is enabled — while
   * `supabase` is `not_configured`.
   *
   * WHY THIS IS A DIFFERENT FACT FROM "not configured", and why the difference is the
   * whole point. An unconfigured box is not a broken one: an empty `VOICE_NOTES_BUCKET`
   * means the spoken leg is DORMANT by design, and local dev / CI / a fresh box before
   * devops provisions anything are all legitimately bare. Those states are consistent —
   * nothing promises a capability it cannot deliver.
   *
   * Armed-without-credentials is not a state anyone chose. It is the exact shape of the
   * #793 incident: buckets named, `StorageService.requireStorage` throwing 503 on the
   * FIRST upload or download a worker attempts, and `/health` reporting fully healthy
   * throughout because it only asked about Postgres and Redis. Every request that needs
   * Storage is already guaranteed to fail; the only question is whether anyone finds out
   * before a worker does.
   *
   * Reported here as a FACT in every environment. Whether it flips the 200/503 is a
   * POLICY decision that belongs to the caller — see health.controller.ts, which applies
   * it only outside dev/test (the base compose file ships render-on with empty
   * credentials, which is fine on a laptop and is not fine on a box).
   */
  armed_without_credentials: boolean;
}

/**
 * B13 (#2567) — one AI task's recorded posture inside the alert window: how many calls
 * reached a provider and how many fell back. Labels + counts + one share ONLY — PII-free
 * by construction (the same ids/enums/counts discipline as every other check here), so
 * this unauthenticated endpoint can carry it.
 *
 * `fallback_share` is 0 when nothing was recorded — "no RECORDED call fell back", never
 * "every call went real" (a total transport failure emits no cost row at all).
 */
export interface AiTaskPosture {
  task_type: string;
  total_calls: number;
  real_calls: number;
  fallback_calls: number;
  fallback_share: number;
  /** Recorded enough calls AND the share reaches `AI_FALLBACK_ALERT_SHARE`. */
  breaching: boolean;
}

export interface HealthChecks {
  database: DependencyStatus;
  redis: DependencyStatus;
  /**
   * ADR-0031 — is the account-deletion sweep's repeatable job scheduler actually
   * registered in Redis? `up` = the clock that erases post-grace workers exists;
   * `down` = it does not, so DPDP erasure has stopped even though every request path
   * is fine. INFORMATIONAL: it does NOT flip the 200/503 (see health.controller.ts).
   */
  deletion_sweep: DependencyStatus;
  /**
   * B4 (#2557) — are the candidate-index poll + rebuild schedulers actually
   * registered in Redis? `up` = the clocks that project the read table exist;
   * `down` = they do not, so the table goes stale even though every request
   * path is fine. INFORMATIONAL: it does NOT flip the 200/503 (see
   * health.controller.ts).
   */
  candidate_index: DependencyStatus;
  /**
   * TD81 — is the FastAPI ai-service reachable from this process at all? `down` is the
   * literal TD81 condition: the deploy shipped with no `ai-service` at all, so
   * `AI_SERVICE_URL` (default `http://localhost:8000`) resolved to nothing on the box
   * and every AI call silently took the mock fallback. This field stays useful after
   * that is fixed — it is what tells you the service went away again. INFORMATIONAL: it
   * does NOT flip the 200/503 — see the justification in health.controller.ts.
   */
  ai_service: DependencyStatus;
  /**
   * TD81 — the posture above, i.e. real-vs-mocked AI at a glance.
   *
   * CAVEAT, and it is the important one: `real` is a CONFIG-PRESENCE claim with ZERO
   * network I/O to the provider. Upstream it means only "kill switch off AND
   * `AI_ENABLE_REAL_CALLS` true AND `GEMINI_FLASH_API_KEY` non-empty"
   * (apps/ai-service/app/config.py:317-336) — nobody ever asked Gemini whether that key
   * works. A REVOKED, EXPIRED, quota-exhausted or typo'd key still reports `real`, and
   * even with a good key an individual call can still land on the mock via the per-task
   * allowlist, a spend cap, or a fail-closed pseudonymization block. So: `mock` here is
   * PROOF that AI is mocked; `real` is only evidence that nothing in CONFIG forbids a
   * real call. Do not re-read this later as "real AI is verified working" — for that,
   * look at `ai_jobs.real_call` on an actual job.
   */
  ai_posture: AiPosture;
  /**
   * B13 (#2567) — per-task RECORDED posture over the trailing
   * `AI_FALLBACK_ALERT_WINDOW_HOURS` (stated in `ai_tasks_window_hours`): for every task
   * type with an `ai.cost_recorded` row in the window, how many calls reached a provider
   * and how many fell back. This is the field the 28-Oct incident asked for: that day
   * EVERY call ran fallback while this endpoint still reported the real provider —
   * `ai_posture` is config-presence, `ai_tasks` is what actually happened.
   *
   * INFORMATIONAL, like `ai_service`/`ai_posture`/`deletion_sweep`: it does NOT flip the
   * 200/503 (a mocked task is degraded-but-serving, never an outage), and an unreadable
   * spine reads as the empty set rather than failing the probe.
   */
  ai_tasks: AiTaskPosture[];
  /** The trailing window `ai_tasks` covers, in hours. Echoed so the breakdown states its window. */
  ai_tasks_window_hours: number;
  /**
   * Storage config-presence signal — see `StorageConfigChecks` for what it does and does
   * not prove. Reported for DETECTION (an operator or the staging smoke can see a
   * misconfigured box at a glance) and, like `ai_posture`/`deletion_sweep`, is
   * INFORMATIONAL: it does NOT flip the 200/503 — see the justification in
   * health.controller.ts. An env that legitimately has no photo/voice/interview-kit
   * traffic (local dev, CI, a fresh box before devops provisions the bucket) reports
   * `not_configured` here and MUST stay green — 503-ing on it would be the exact
   * ai_service/deletion_sweep mistake, repeated for a third dependency.
   *
   * NO network call to Supabase is made to produce this — it is a pure env-var read,
   * same idiom as `StorageService.requireStorage`'s `if (!url || !serviceKey)` check.
   * A revoked/expired service-role key or a bucket deleted out-of-band still reads
   * `configured` here; that failure surfaces as a `StorageService` 503 at the point of
   * use, not this field (same "config-presence, not reachability" caveat as `ai_posture`).
   */
  storage_config: StorageConfigChecks;
}

/**
 * The value reported for `build` when this container has no usable build identity.
 * NEVER omitted, never null — a consumer (an operator, the CD gate, an uptime check)
 * must always be able to read the field and get a string.
 */
export const UNKNOWN_BUILD = "unknown";

/**
 * What a build identity is allowed to look like: a short/full git sha, or a tag-shaped
 * label (`sha-a1b2c3d`, `v1.2.3`). Anchored, single-pass, length-bounded — it cannot
 * backtrack and it cannot admit a control character or a newline into a public HTTP body.
 * Anything else is not a build id anyone can act on, so it reads as `unknown`.
 */
const BUILD_ID_SHAPE = /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/;

/**
 * #965 — WHICH BUILD is this process? The deploy pins immutable ghcr images tagged
 * `sha-<short7>`, so the answer is knowable at image-build time; the Dockerfile takes it as
 * `ARG GIT_COMMIT_SHA` and promotes it to `ENV GIT_COMMIT_SHA` so it survives into the
 * running container. This is the only source: the container has NO `.git`, so there is
 * nothing to shell out to and nothing to derive at runtime.
 *
 * IT FAILS OPEN, DELIBERATELY, and that is the whole design of this function:
 *
 *   - It reads the RAW env instead of going through the validated `ServerConfig` (the
 *     normal convention for everything else in this app, and the right one for real
 *     configuration). Build identity is not configuration — nothing branches on it. Putting
 *     it in the Zod schema would put a debugging aid on the boot path, where a bad or empty
 *     value could crash the process. An observability nicety must never become an outage.
 *   - EMPTY IS TREATED AS UNSET. This is not hypothetical: a GitHub Actions `build-args:`
 *     line referencing a secret/var that does not exist resolves to the EMPTY STRING, so
 *     Docker receives `--build-arg GIT_COMMIT_SHA=`. An ARG is not inert — Docker injects
 *     every declared ARG into the build environment — so the variable arrives
 *     PRESENT-AND-EMPTY rather than absent. That exact mechanism broke a sibling image's
 *     build on main (a Zod schema rejected `""`). Here, `""` is simply `unknown`.
 *   - It never throws, for any input. `undefined`, empty, whitespace, or garbage all
 *     resolve to `unknown`, so neither boot nor /health can fail because a build id is
 *     missing.
 *
 * The value is public by nature (a commit sha) and is the ONLY thing added to the body —
 * no branch name, no build user, no image digest, nothing that describes the box.
 */
export function resolveBuildId(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  return BUILD_ID_SHAPE.test(value) ? value : UNKNOWN_BUILD;
}

/** Cap each probe so a stuck socket can never hang the /health response. */
const PROBE_TIMEOUT_MS = 2000;
/** How far `safeReason` follows an error's `cause` chain looking for a driver code. */
const SAFE_REASON_MAX_CAUSE_DEPTH = 4;

/**
 * The dependencies that are actually PROBED. Narrower than `keyof HealthChecks` on
 * purpose: `ai_posture` is DERIVED from the ai_service probe, not probed itself, and
 * must never be passable as a probe name to `runProbe`.
 */
type ProbeName = "database" | "redis" | "deletion_sweep" | "candidate_index" | "ai_service";

/**
 * Minimal typed view of the one Redis command the probe needs. BullMQ's
 * IRedisClient doesn't declare `ping`, but the runtime client is ioredis which
 * does (same idiom as OtpService's RedisOtpClient).
 */
interface RedisHealthClient {
  ping(): Promise<string>;
}

/**
 * Readiness probes for /health. Each dependency is checked over its EXISTING
 * connection — no new client is opened:
 *   - Postgres: a lightweight `SELECT 1` over the injected Drizzle `Database`
 *     (the pooled postgres.js connection from DatabaseModule).
 *   - Redis: `PING` over the BullMQ ioredis client (`queue.client`), reusing the
 *     same connection the OTP flow uses — do NOT add a second Redis client.
 *   - Deletion sweep (ADR-0031): the repeatable job scheduler is looked up by id
 *     over the account-deletion queue's EXISTING connection.
 *   - AI service (TD81): a GET of the ai-service's own /health through the EXISTING
 *     `AiService` client (global `fetch` + AbortController, the same idiom its POST
 *     helper uses) — do NOT introduce a second HTTP client for one probe.
 *   - Storage config: NOT a probe — a synchronous read of the already-loaded
 *     `ServerConfig` (no I/O, no timeout needed). See `HealthChecks.storage_config`.
 *
 * Probes run in parallel and each is wrapped in a short timeout. The underlying
 * error (if any) is logged server-side only; it NEVER leaves this service. The
 * caller receives only `up`/`down` (plus the derived, enum-valued `ai_posture`) so no
 * connection string, host, URL, token, or error detail can leak into the HTTP body.
 * Every check is PII-free by construction — they carry no worker/payer identifiers at
 * all, and the ai_service probe sends no body, so it cannot touch the LLM/PII boundary.
 */
@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  /**
   * TD81 — the last `<reachability>/<posture>` pair this process logged, so the posture
   * line fires on CHANGE only. /health is polled by the CD gate, the staging smoke and
   * any uptime check, so an unconditional log would emit this every few seconds and
   * become wallpaper — the precise failure mode TD81 is about. On CHANGE it is loud
   * exactly when it matters: process start (the "staging just came up mocked" moment)
   * and every real transition after it.
   */
  private lastLoggedPosture: string | undefined;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    // Reuse BullMQ's existing Redis connection — do NOT add a second client.
    @InjectQueue(RESUME_RENDER_QUEUE) private readonly queue: Queue,
    // ADR-0031 — the sweep's own queue handle, for the scheduler-existence probe.
    // Registering the queue reuses the SAME Redis connection (no second client).
    @InjectQueue(ACCOUNT_DELETION_QUEUE) private readonly deletionQueue: Queue,
    // TD81 — the EXISTING ai-service client, injected only for its reachability probe.
    // AiModule is @Global, so this resolves without an import in HealthModule (the
    // DATABASE token arrives the same way). HealthService neither profiles nor sends
    // anything through it; it calls `probeHealth()` and nothing else.
    private readonly ai: AiService,
    // Storage config-presence signal — the already-validated `ServerConfig`, read
    // synchronously (no new client, no I/O). AppConfigModule is @Global (same idiom
    // as DATABASE/AiService above), so this resolves without an import in HealthModule.
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    // B13 (#2567) — the per-task RECORDED posture for `checks.ai_tasks`. AiModule is
    // @Global so this resolves without an import in HealthModule (the same idiom as
    // AiService above). OPTIONAL so every existing construction keeps working: where it
    // is absent the breakdown reads as the empty set rather than failing the probe.
    @Optional() private readonly alerts?: AiAlertsService,
    // B4 (#2557) — the candidate-index queue handle, for the scheduler-existence
    // probe. Same OPTIONAL idiom: unit constructions omit it and the probe reads
    // down instead of throwing at construction. @InjectQueue (not bare type
    // resolution — Queue has no usable design:type token) beside @Optional.
    @Optional()
    @InjectQueue(CANDIDATE_INDEX_QUEUE)
    private readonly candidateIndexQueue?: Queue,
  ) {}

  /**
   * Probe every dependency in parallel; returns their up/down states, plus the TD81
   * `ai_posture` derived from the ai_service probe (real-vs-mocked AI at a glance) and
   * the storage config-presence signal (synchronous — no probe to await).
   */
  async check(): Promise<HealthChecks> {
    const [database, redis, deletionSweep, candidateIndex, aiService] = await Promise.all([
      this.runProbe("database", () => this.probeDatabase()),
      this.runProbe("redis", () => this.probeRedis()),
      this.runProbe("deletion_sweep", () => this.probeDeletionSweep()),
      this.runProbe("candidate_index", () => this.probeCandidateIndex()),
      this.probeAiService(),
    ]);
    const aiTasks = await this.readAiTaskPosture();
    return {
      database,
      redis,
      deletion_sweep: deletionSweep,
      candidate_index: candidateIndex,
      ai_service: aiService.status,
      ai_posture: aiService.posture,
      ai_tasks: aiTasks,
      ai_tasks_window_hours: this.config.AI_FALLBACK_ALERT_WINDOW_HOURS,
      storage_config: this.readStorageConfig(),
    };
  }

  /**
   * #965 — the build identity of this container, for the `build` field of the /health
   * body. Synchronous, no I/O, never throws; see `resolveBuildId` for why it reads the raw
   * env rather than `ServerConfig`, and why an empty value is the same as an unset one.
   *
   * Read per call rather than cached at construction, matching the controller's per-request
   * `isDevEnv()` read: an env lookup plus a bounded regex is far cheaper than the four
   * network probes this endpoint already performs, and nothing can then go stale.
   */
  buildId(): string {
    return resolveBuildId(process.env.GIT_COMMIT_SHA);
  }

  /** Lightweight `SELECT 1` over the pooled Drizzle connection. */
  private async probeDatabase(): Promise<void> {
    await this.db.execute(sql`select 1`);
  }

  /** `PING` over the BullMQ ioredis client (the existing OTP/session connection). */
  private async probeRedis(): Promise<void> {
    const client = (await this.queue.client) as unknown as RedisHealthClient;
    await client.ping();
  }

  /**
   * ADR-0031 — does the deletion sweep's repeatable job scheduler exist?
   *
   * This probes REDIS (the scheduler's real home), not a process-local "did I register
   * it?" flag, on purpose:
   *   - it stays true across replicas (any replica that registered the shared id makes
   *     the sweep live for everyone), and
   *   - it cannot go stale — a scheduler removed out-of-band (Redis flush/eviction, a
   *     manual clean) reads `down` here, where an in-memory flag would keep claiming `up`
   *     forever. That is the dangerous direction, so we do not rely on memory.
   * Missing scheduler → a named, secret-free error so `safeReason` logs a useful tag.
   */
  private async probeDeletionSweep(): Promise<void> {
    const scheduler = await this.deletionQueue.getJobScheduler(ACCOUNT_DELETION_SWEEP_SCHEDULER_ID);
    if (!scheduler) {
      const e = new Error(`job scheduler ${ACCOUNT_DELETION_SWEEP_SCHEDULER_ID} is not registered`);
      e.name = "SchedulerMissingError";
      throw e;
    }
  }

  /**
   * B4 (#2557) — do the candidate-index poll + rebuild schedulers exist? Both
   * clocks are required: without the poll the table lags event traffic, without
   * the rebuild a missed event never converges. Missing either → the named,
   * secret-free error so `safeReason` logs a useful tag.
   */
  private async probeCandidateIndex(): Promise<void> {
    const queue = this.candidateIndexQueue;
    if (!queue) {
      const e = new Error("candidate-index queue is not wired");
      e.name = "SchedulerMissingError";
      throw e;
    }
    const [poll, rebuild] = await Promise.all([
      queue.getJobScheduler(CANDIDATE_INDEX_POLL_SCHEDULER_ID),
      queue.getJobScheduler(CANDIDATE_INDEX_REBUILD_SCHEDULER_ID),
    ]);
    if (!poll || !rebuild) {
      const e = new Error(
        `candidate-index schedulers not registered (poll=${poll ? "yes" : "no"}, rebuild=${rebuild ? "yes" : "no"})`,
      );
      e.name = "SchedulerMissingError";
      throw e;
    }
  }

  /**
   * TD81 — is the ai-service reachable, and is the AI it serves REAL or MOCKED?
   *
   * `/health` is the only place an operator looks before trusting an environment, so
   * "reachable" alone would be a half-answer: TD81's register entry names the ai-service
   * simply not being deployed, but an ai-service that IS deployed with
   * `AI_ENABLE_REAL_CALLS=false` (the committed, correct default per CLAUDE.md §2.5) is
   * equally mocked and would otherwise read as a clean `up`.
   *
   * Reuses `runProbe` verbatim — same PROBE_TIMEOUT_MS cap, same never-throws contract,
   * same secret-free `safeReason` log line as the other three. The disclosed flag is
   * captured through a holder rather than returned, because `runProbe` yields only a
   * status; on ANY failure the holder keeps its initial `null` and `derivePosture` takes
   * the `down` branch. The inner `probeHealth(PROBE_TIMEOUT_MS)` gets the SAME budget so
   * the socket is actually aborted, not merely raced past and left dangling.
   */
  private async probeAiService(): Promise<{ status: DependencyStatus; posture: AiPosture }> {
    const probed: { realCallsEnabled: boolean | null } = { realCallsEnabled: null };
    const status = await this.runProbe("ai_service", async () => {
      probed.realCallsEnabled = (await this.ai.probeHealth(PROBE_TIMEOUT_MS)).realCallsEnabled;
    });
    const posture = HealthService.derivePosture(status, probed.realCallsEnabled);
    this.logPostureChange(status, posture);
    return { status, posture };
  }

  /**
   * Map (reachability, disclosed flag) → the posture in the body. See `AiPosture`.
   *
   * `down` ⇒ `mock` rather than `unknown` deliberately: unreachable is not ambiguous.
   * `AiService` degrades EVERY call to its in-process TypeScript mock (or, for the
   * opener/canonicalize paths, to `null`) when the service cannot be reached, so no
   * answer this API returns can have come from an LLM. Calling that `unknown` would
   * understate the one condition TD81 exists to expose.
   */
  private static derivePosture(
    status: DependencyStatus,
    realCallsEnabled: boolean | null,
  ): AiPosture {
    if (status === "down") return "mock";
    if (realCallsEnabled === null) return "unknown"; // TD67 locked posture — withheld
    return realCallsEnabled ? "real" : "mock";
  }

  /**
   * B13 (#2567) — the per-task RECORDED posture for `checks.ai_tasks`.
   *
   * A read through `AiAlertsService.taskPosture()` (one windowed, index-backed GROUP BY
   * over `ai.cost_recorded`), mapped to the compact health projection. NEVER throws: an
   * unreadable spine degrades to the empty set, because an observability read failing
   * must not fail readiness — the same rule that keeps every probe here from throwing.
   * A WARN names the degradation server-side (secret-free), so "no recorded calls" from
   * an empty window stays distinguishable from "no recorded calls" from a dead query in
   * the logs, even though the body cannot tell them apart.
   */
  private async readAiTaskPosture(): Promise<AiTaskPosture[]> {
    if (!this.alerts) return [];
    try {
      const rows = await this.alerts.taskPosture();
      return rows.map((r) => ({
        task_type: r.task_type,
        total_calls: r.total_calls,
        real_calls: r.real_calls,
        fallback_calls: r.fallback_calls,
        fallback_share: r.fallback_share,
        breaching: r.breaching,
      }));
    } catch (err) {
      this.logger.warn(
        `ai task posture unreadable, reporting no recorded calls (reason: ${HealthService.safeReason(err)})`,
      );
      return [];
    }
  }

  /**
   * Storage config-presence signal. A PURE read of the already-validated `ServerConfig`
   * — no I/O, no timeout, never throws, so it does not go through `runProbe`/`ProbeName`
   * (those exist for things that can hang or fail over the network; a config object in
   * memory can do neither). See `HealthChecks.storage_config` for the full rationale and
   * caveat.
   *
   * Every value here is a boolean/enum derived from whether an env var is non-empty —
   * never the URL, the service-role key, or a bucket name's actual content — mirroring
   * `StorageService.requireStorage`, which names missing var NAMES in its own error but
   * never a value (§2 — no secrets in logs or responses).
   */
  private readStorageConfig(): StorageConfigChecks {
    const supabase =
      this.config.SUPABASE_URL && this.config.SUPABASE_SERVICE_ROLE_KEY
        ? "configured"
        : "not_configured";
    const buckets = {
      resumes: Boolean(this.config.RESUMES_BUCKET),
      photos: Boolean(this.config.WORKER_PHOTOS_BUCKET),
      voice_notes: Boolean(this.config.VOICE_NOTES_BUCKET),
      interview_kit: Boolean(this.config.INTERVIEW_KIT_BUCKET),
      // #1191 - reported for the reason this whole block exists: the DORMANT state of feedback
      // attachments is invisible from outside. The shipped worker app degrades honestly on the
      // mint's 503 (it drops the image and still submits the text), so an unprovisioned bucket
      // and a working one look identical to everyone except this line.
      feedback_attachments: Boolean(this.config.WORKER_FEEDBACK_ATTACHMENTS_BUCKET),
      // #3180 (W-21) - the remaining uploads that have their own empty-default bucket (dormant ->
      // the mint 503s): portfolio media, uploaded resumes and company logos. The API now reports
      // every upload path's on/off state so the client knows which entries to hide.
      portfolio: Boolean(this.config.WORKER_PORTFOLIO_BUCKET),
      resume_uploads: Boolean(this.config.RESUME_UPLOADS_BUCKET),
      company_logos: Boolean(this.config.COMPANY_LOGOS_BUCKET),
    };

    // ARMED = this box has been told to do something that needs Supabase Storage. A bucket
    // name is the arming signal for its own leg (an empty one means dormant, deliberately),
    // and RESUME_RENDER_ENABLED arms the render→upload path independently of any of them.
    //
    // `RESUMES_BUCKET` is counted like the others even though it carries a committed
    // default (`worker-resumes` in docker-compose.yml) rather than being empty-by-default:
    // a defaulted bucket name is still a promise to write somewhere, and the credentials it
    // needs are exactly as absent.
    const armed = this.config.RESUME_RENDER_ENABLED || Object.values(buckets).some(Boolean);

    return {
      supabase,
      buckets,
      resume_render_enabled: this.config.RESUME_RENDER_ENABLED,
      armed_without_credentials: armed && supabase === "not_configured",
    };
  }

  /**
   * TD81's "make it LOUD" half, in the logs (the body carries the same facts for anyone
   * reading /health). Fires on CHANGE only — see `lastLoggedPosture`. Every branch is
   * secret-free by construction: fixed English plus the two enum values, never the URL,
   * the token, or an error message.
   */
  private logPostureChange(status: DependencyStatus, posture: AiPosture): void {
    const observed = `${status}/${posture}`;
    if (observed === this.lastLoggedPosture) return;
    this.lastLoggedPosture = observed;

    const prefix = `AI POSTURE ai_service=${status} ai_posture=${posture} —`;
    if (posture === "real") {
      // Not a warning, but still worth one line: flipping an environment to real LLM
      // spend is exactly the transition an operator wants stamped in the log.
      this.logger.log(
        `${prefix} the ai-service reports real calls ENABLED. Config-presence only: the ` +
          `provider key has NOT been exercised, so a revoked/expired key still reads real.`,
      );
      return;
    }
    if (posture === "unknown") {
      this.logger.warn(
        `${prefix} the ai-service withholds real_calls_enabled while its AI_INTERNAL_TOKEN ` +
          `is set (TD67), so this API cannot tell real AI from mocked AI. Confirm out of ` +
          `band via the token-gated /ai/spend before trusting AI results from this env.`,
      );
      return;
    }
    this.logger.warn(
      `${prefix} NO answer this API returns can have come from a real LLM (TD81). ` +
        (status === "down"
          ? `The ai-service is unreachable, so every AI call takes the in-process mock fallback.`
          : `The ai-service is reachable but reports real_calls_enabled=false (kill switch, ` +
            `AI_ENABLE_REAL_CALLS, or a missing provider key).`),
    );
  }

  /**
   * Run one probe under a timeout and never throw: any rejection (including the
   * timeout) maps to `down`, with the underlying reason logged server-side only.
   */
  private async runProbe(
    name: ProbeName,
    probe: () => Promise<unknown>,
  ): Promise<DependencyStatus> {
    try {
      await this.withTimeout(probe(), name);
      return "up";
    } catch (err) {
      // Log a secret-safe failure tag ONLY — the driver error code (ECONNREFUSED/
      // ETIMEDOUT/…) or the error name. NEVER err.message: a DB/Redis driver could
      // populate it with a connection string / credential (CLAUDE.md §2 — no secrets
      // in logs). The HTTP body already carries only up/down.
      this.logger.warn(`health probe ${name}=down (reason: ${HealthService.safeReason(err)})`);
      return "down";
    }
  }

  /**
   * A non-sensitive failure tag for logs: the error code if present, else its name.
   *
   * Drizzle wraps every driver failure in a `DrizzleQueryError` whose name is plain
   * "Error" and which carries no code, so the tag must follow `cause` to the driver's
   * own error (SQLSTATE such as 28P01, or ECONNREFUSED/ENOTFOUND). Bounded depth; still
   * code/name only, never a message.
   */
  private static safeReason(err: unknown): string {
    let current: unknown = err;
    let fallback = "unknown";
    for (let depth = 0; depth < SAFE_REASON_MAX_CAUSE_DEPTH && current instanceof Error; depth++) {
      const code = (current as { code?: unknown }).code;
      if (typeof code === "string" && code.length > 0) return code;
      if (fallback === "unknown" || current.name !== "Error") fallback = current.name;
      current = (current as { cause?: unknown }).cause;
    }
    return fallback;
  }

  /** Reject after PROBE_TIMEOUT_MS so a hung dependency can't stall /health. */
  private async withTimeout<T>(work: Promise<T>, name: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const e = new Error(`${name} probe timed out after ${PROBE_TIMEOUT_MS}ms`);
        e.name = "TimeoutError"; // so safeReason() logs a useful, secret-free tag
        reject(e);
      }, PROBE_TIMEOUT_MS);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
