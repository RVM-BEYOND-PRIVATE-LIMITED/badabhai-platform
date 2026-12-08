import { Module, forwardRef } from "@nestjs/common";
import { CampusLinkModule } from "../campus-link/campus-link.module";
import { BullModule } from "@nestjs/bullmq";

import {
  RESUME_RENDER_QUEUE,
  RESUME_IMPORT_PARSE_QUEUE,
  RESUME_IMPORT_SWEEP_QUEUE,
} from "../queue/queue.constants";
import { AiModule } from "../ai/ai.module";
import { AuthModule } from "../auth/auth.module";
import { ChatModule } from "../chat/chat.module";
import { EventsModule } from "../events/events.module";
import { MatchModule } from "../match/match.module";
import { OccupationModule } from "../occupation/occupation.module";
import { ProfilesModule } from "../profiles/profiles.module";
import { StorageModule } from "../storage/storage.module";
import { VoiceModule } from "../voice/voice.module";
import { IdentifyService } from "./identify.service";
import { IdentityIntakeService } from "./identity-intake/identity-intake.service";
import { FreeChatService } from "./free-chat/free-chat.service";
import { FreeChatNewsCap } from "./free-chat/free-chat-news-cap.store";
import { FreeChatFoldLock } from "./free-chat/free-chat-fold.lock";
import { FreeChatSummaryService } from "./free-chat/free-chat-summary.service";
import { LlmTurnService } from "./llm-turn.service";
import { SkillsTurnService } from "./skills-turn.service";
import { ProfilingOrchestrator } from "./orchestrator.service";
import { TurnUnderstandingService } from "./understanding/turn-understanding.service";
import { PackCacheService } from "./pack-cache.service";
import { PackRegistryService } from "./pack-registry.service";
import { PackRepository } from "./pack.repository";
import { ProfilingController } from "./profiling.controller";
import { ProfilingSessionService } from "./profiling-session.service";
import { ProfilingVoiceRepository } from "./profiling-voice.repository";
import { OtherAnswerPolishService } from "./other-answer-polish.service";
import { TradeFormController } from "./form/trade-form.controller";
import { TradeFormRepository } from "./form/trade-form.repository";
import { TradeFormService } from "./form/trade-form.service";
import { GeneralFormController } from "./general-form/general-form.controller";
import { GeneralFormService } from "./general-form/general-form.service";
import { ProfilingTierRepository } from "./tiers/profiling-tier.repository";
import { ProfilingTierService } from "./tiers/profiling-tier.service";
import { ResumeAutofillService } from "./form/resume-autofill.service";
import { ResumeUpdateOfferPolicy } from "./resume-update-offer";
import { ResumeImportController } from "./resume-import/resume-import.controller";
import { ResumeImportRepository } from "./resume-import/resume-import.repository";
import { ResumeImportService } from "./resume-import/resume-import.service";
import { ResumeParseService } from "./resume-import/resume-parse.service";
import { ResumeImportProcessor } from "./resume-import/resume-import.processor";
import { ResumeImportSweepProcessor } from "./resume-import/resume-import-sweep.processor";
import { CampusResumeParseKickService } from "./resume-import/campus-resume-parse-kick.service";
import { ResumeRouteService } from "./resume-import/resume-route.service";
import { ResumeOptionMapService } from "./resume-import/resume-option-map.service";
import { ResumeSummaryService } from "./resume-import/resume-summary.service";
import { ResumeSuggestionReader } from "./resume-import/resume-suggestion-reader";

/**
 * The deterministic profiling engine — LIVE as of the Phase 8 cutover, and now with a surface.
 *
 * IT HAS A CONTROLLER AT LAST, and the boot test that used to assert `controllers === []` is
 * inverted rather than deleted — plus a positive assertion that this module is in
 * `AppModule.imports`. Losing the negative without gaining the positive is exactly how this
 * engine came to be built dark the first time: a module nobody imported, asserted by a test that
 * was happy about it.
 *
 * TWO ENTRY POINTS, ONE INTERVIEW. `POST /chat/message` is `ChatController`'s route and always
 * was; `POST /profiling/answer` is the voice form's. Both reach `ChatService.runTurn`, so the
 * turn — ownership, the flush, the checkpoint, the replay cache — exists once. What differs is
 * only how a question is rendered onto the wire, which is the one thing that genuinely must
 * differ: a client whose worker cannot read the screen needs option keys and an `answer_type`
 * where chat needs chip labels.
 *
 * `forwardRef(() => ChatModule)`, and the cycle is real rather than accidental: `ChatModule`
 * needs the orchestrator to run a turn, and this module needs `ChatTranscriptBuffer` to load and
 * CAS the envelope. Opening a second Redis client here instead would make the envelope and the
 * transcript two keys with two TTLs, free to disagree about whether an interview exists.
 *
 * `OccupationModule` is what makes the interview about the worker's actual trade — the retrieval
 * ladder is called IN-PROCESS by {@link IdentifyService}, never over HTTP.
 *
 * `AiModule` USED TO BE HERE FOR EXACTLY ONE THING — the pseudonymization gateway on the
 * unresolved-phrase path — and the Phase 8 cutover's claim that "no LLM call happens anywhere in
 * this module" was true right up until {@link LlmTurnService}. It is now false BY DESIGN and
 * bounded by one flag: `CHAT_LLM_INTERVIEW_ENABLED` off means the deterministic engine runs
 * exactly as it did, with `AiService.llmTurn` never reached. The cutover's economics survive the
 * flag being off; they do not survive it being on, which is the trade the LLM-led phase makes
 * deliberately.
 *
 * `PackRepository` and `PackRegistryService` are exported because the occupation service resolves
 * packs too, and a second implementation of the fallback chain is exactly how the engine and the
 * matcher would come to disagree about which questions a worker was asked.
 */
@Module({
  imports: [
    // #2752 item 13 — InstituteAiGate for OtherAnswerPolishService and the three résumé-import
    // AI services. ACYCLIC: CampusLinkModule imports no module.
    CampusLinkModule,
    // M1 — `TradeFormService` enqueues the match rebuild when a form completes, so this module
    // needs `WorkerSkillsService`, which `MatchModule` exports. NOT a forwardRef: `MatchModule`
    // imports `PayersModule` and a Bull queue and reaches nothing here, so the edge is acyclic.
    // If that ever changes this fails at BOOT, not in a unit test — see the note below.
    MatchModule,
    forwardRef(() => ChatModule),
    forwardRef(() => OccupationModule),
    EventsModule,
    AiModule,
    // WorkerAuthGuard + ConsentGuard for the routes below — the same two, in the same order, as
    // every other worker-facing controller.
    AuthModule,
    // The synchronous ≤30s transcription leg. It exports `VoiceTranscriptionService` and
    // deliberately NOT `VoiceRepository` — the voice-notes table stays behind its own service.
    //
    // This edge CLOSES A TRIANGLE (voice → chat → profiling → voice), which is why
    // `VoiceModule` carries a `forwardRef` on its own `ChatModule` import. Adding this line
    // without that one does not fail a test — it fails BOOT, because module metadata is
    // evaluated at require time and every unit test here asserts metadata rather than a graph.
    forwardRef(() => VoiceModule),
    // The fourth trigger (#700): a correction that lands after the profile was built queues a
    // rebuild through `ProfilesService`. `forwardRef` because ProfilesModule reaches back here
    // through ChatModule, and because THIS is the edge that made the app fail to boot last time —
    // module metadata is evaluated at require time, and only `app.module.graph.test.ts` says so
    // in under a minute.
    forwardRef(() => ProfilesModule),
    // REGISTERED TO BORROW THE REDIS CLIENT — no second connection, and the identical idiom
    // `RateLimitModule` uses (a second client would make the envelope and the transcript two
    // keys with two TTLs, free to disagree about whether an interview exists).
    // `TradeFormService` DOES enqueue onto it: the safety-net resume re-render after a
    // capability answer (`refreshResumeAfterCapabilityEdit`). Produce-only — the processor
    // itself lives in ResumeModule, so there is no cycle.
    BullModule.registerQueue({ name: RESUME_RENDER_QUEUE }),
    // ADR-0041 RI-4 — the queue that actually reads an uploaded document. Registered for real
    // here (unlike the line above, which only borrows the Redis client): `ResumeImportService`
    // enqueues onto it and `ResumeImportProcessor` consumes it in-process.
    BullModule.registerQueue({ name: RESUME_IMPORT_PARSE_QUEUE }),
    // ADR-0041 §7 (#1665) — the stale-import sweep's clock. A SECOND queue rather than a
    // scheduler on the parse queue above: that one's defaultJobOptions are sized for a job
    // that reads a document (3 attempts, exponential backoff) and its jobs can sit for
    // minutes behind an OCR run, which a repeatable tick must not inherit.
    BullModule.registerQueue({ name: RESUME_IMPORT_SWEEP_QUEUE }),
    // ADR-0041 RI-1 — signed upload URLs and object-info for the private résumé-uploads
    // bucket. A PLAIN import, not a forwardRef: `StorageModule` is a leaf that imports only
    // `ConfigModule` and reaches nothing here, so the edge is acyclic. `VoiceModule` takes it
    // the same way for the same reason.
    StorageModule,
  ],
  // THREE SURFACES, and the third is a different KIND of thing. Chat and the voice form are
  // interviews reaching one turn engine; the trade form is a form -- every question known up
  // front, answered in any order, resumable across sessions -- so it shares the pack, the
  // answer table and the question shape, and shares no turn machinery at all.
  // FOUR SURFACES NOW. Chat and the voice form are interviews reaching one turn engine; the
  // trade form is a form; and résumé import is a third kind again — an UPLOAD, which shares
  // neither the turn machinery nor the answer table. It writes only its own row, and cannot
  // touch a worker's answers by construction (ADR-0041 D2): a parsed value is a suggestion
  // until he confirms it, and confirming it goes through `TradeFormController` like any other.
  // ADR-0045 — THE GENERAL FORM, the trade form's sibling for roles outside the 21. A form, like
  // the trade form: every question known up front, resumable. Its screens are the existing pages
  // plus two questions of its own, stored as pack-less `worker_attributes` rows — no pack, no
  // answer table, no turn machinery, and no model call.
  controllers: [
    ProfilingController,
    TradeFormController,
    ResumeImportController,
    GeneralFormController,
  ],
  providers: [
    PackRepository,
    PackCacheService,
    PackRegistryService,
    IdentifyService,
    LlmTurnService,
    // ADR-0045 — the general road's skills stage. A trailing optional CONSTRUCTOR dependency of the
    // orchestrator: omitting it would not fail boot, it would leave every session unarmed.
    SkillsTurnService,
    // ADR-0048 — the identity intake's seal, record writes and funnel event. Trailing and optional
    // on the orchestrator like the one above, so omitting it would not fail boot — it would open
    // no intake, and a worker whose app no longer shows `/name` would never be asked his name.
    // `WorkersService` comes from the @Global WorkersModule's export, `PiiCryptoService` and
    // `EventsService` are @Global: a provider, and no module edge.
    IdentityIntakeService,
    // ADR-0051 — the profiling-stage free chat's model calls, events and durable lock. Trailing and
    // optional on the orchestrator like the two above, so omitting it would not fail boot — it would
    // silently open no greeting and classify nothing, with the feature "live". `AiService` and
    // `AiCostRecorder` come from `AiModule`, `ChatRepository` from `ChatModule` and `EventsService`
    // from `EventsModule`, all imported above: a provider, and no module edge.
    // ADR-0054 — the live-news daily cap, a CONSTRUCTOR dependency of `FreeChatService` (omitting it
    // fails BOOT). It borrows the RESUME_RENDER_QUEUE connection registered above: no module edge.
    FreeChatNewsCap,
    FreeChatService,
    // ADR-0051 §8 (Release 2) — the rolling summary's fold and its per-session Redis lock. The fold
    // is a trailing optional constructor dependency of the orchestrator like the three above, so
    // omitting it would not fail boot — it would silently fold nothing. Its dependencies are
    // `FreeChatService`'s plus the lock, which borrows the RESUME_RENDER_QUEUE connection
    // registered above: two providers, and no module edge.
    FreeChatFoldLock,
    FreeChatSummaryService,
    // ADR-0057 (#2311) — the profiling turn's understanding and its bridge line. A trailing optional
    // constructor dependency of the orchestrator like the ones above: omitting it would not fail
    // boot, it would silently understand nothing with the flag on. `AiService`, `AiCostRecorder`
    // and `AiTraceRecorder` come from `AiModule`, imported above: a provider, and no module edge.
    TurnUnderstandingService,
    ProfilingOrchestrator,
    ProfilingSessionService,
    ProfilingVoiceRepository,
    TradeFormRepository,
    TradeFormService,
    // ADR-0045 — the general form. Every dependency is already reachable from this module:
    // `ChatRepository` (ChatModule), the attribute/employment/qualifications repositories
    // (ProfilesModule exports them), `EventsService`, the @Global `WorkersRepository`, and the
    // render queue registered above — so it adds a provider and no module edge.
    GeneralFormService,
    // Tiered profiling (migration 0126). The repository depends only on the @Global DATABASE,
    // so it is provided here and again in the résumé modules (the WorkerAttributesRepository
    // precedent). Nothing in either queries 0126 while PROFILING_TIERS_ENABLED is off.
    ProfilingTierRepository,
    ProfilingTierService,
    // RI-AUTOFILL (owner override B). Called by the orchestrator's identity-Haan branch
    // only; `AiService`/`AiCostRecorder` come from `AiModule`, already imported above.
    ResumeAutofillService,
    // ADR-0043 — who is asked "Resume update kar doon?" at the close. SERVER_CONFIG and
    // WorkersRepository are both @Global, so this adds a provider and no module edge.
    ResumeUpdateOfferPolicy,
    // "TYPED CUSTOM ANSWER, EVERYWHERE" (round-4 ruling). `TradeFormService` calls it from
    // `answer()`, fire-and-forget — see `TradeFormService.triggerOtherAnswerPolish`. `AiService`
    // and `AiCostRecorder` come from `AiModule`, already imported above.
    OtherAnswerPolishService,
    ResumeImportRepository,
    ResumeImportService,
    ResumeParseService,
    ResumeRouteService,
    ResumeOptionMapService,
    ResumeSummaryService,
    ResumeSuggestionReader,
    ResumeImportProcessor,
    // ADR-0041 §7 (#1665) — the repeatable sweep that settles imports stranded in `parsing`.
    // Registers its own BullMQ scheduler at boot; idempotent by scheduler id across boots.
    ResumeImportSweepProcessor,
    CampusResumeParseKickService,
  ],
  // #2409 — OtherAnswerPolishService for the résumé render (ResumeModule), which prints a worker's
  // reviewed "Koi aur" answers on his own copy.
  exports: [
    PackRegistryService,
    ProfilingOrchestrator,
    TradeFormRepository,
    OtherAnswerPolishService,
  ],
})
export class ProfilingModule {}
