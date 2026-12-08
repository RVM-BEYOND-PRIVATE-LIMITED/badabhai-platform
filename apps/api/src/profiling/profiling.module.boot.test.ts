import { TradeFormController } from "./form/trade-form.controller";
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
import { ResumeAutofillService } from "./form/resume-autofill.service";
import { ResumeUpdateOfferPolicy } from "./resume-update-offer";
import { ResumeSuggestionReader } from "./resume-import/resume-suggestion-reader";
import { TradeFormRepository } from "./form/trade-form.repository";
import { TradeFormService } from "./form/trade-form.service";
import { GeneralFormController } from "./general-form/general-form.controller";
import { GeneralFormService } from "./general-form/general-form.service";
import { ProfilingTierRepository } from "./tiers/profiling-tier.repository";
import { ProfilingTierService } from "./tiers/profiling-tier.service";
import { OtherAnswerPolishService } from "./other-answer-polish.service";
import "reflect-metadata";
import { describe, expect, it } from "vitest";

import { IdentifyService } from "./identify.service";
import { IdentityIntakeService } from "./identity-intake/identity-intake.service";
import { FreeChatService } from "./free-chat/free-chat.service";
import { FreeChatNewsCap } from "./free-chat/free-chat-news-cap.store";
import { FreeChatFoldLock } from "./free-chat/free-chat-fold.lock";
import { FreeChatSummaryService } from "./free-chat/free-chat-summary.service";
import { TurnUnderstandingService } from "./understanding/turn-understanding.service";
import { WorkersModule } from "../workers/workers.module";
import { WorkersService } from "../workers/workers.service";
import { LlmTurnService } from "./llm-turn.service";
import { SkillsTurnService } from "./skills-turn.service";
import { ProfilingOrchestrator } from "./orchestrator.service";
import { PackCacheService } from "./pack-cache.service";
import { PackRegistryService } from "./pack-registry.service";
import { PackRepository } from "./pack.repository";
import { ProfilingController } from "./profiling.controller";
import { ProfilingSessionService } from "./profiling-session.service";
import { ProfilingVoiceRepository } from "./profiling-voice.repository";
import { ProfilingModule } from "./profiling.module";
import { AppModule } from "../app.module";

/**
 * DI WIRING GUARD.
 *
 * `ProfilingOrchestrator` injects `ChatTranscriptBuffer` (from `ChatModule`) and
 * `IdentifyService`, which in turn injects `OccupationService`, `EventsService` and `AiService`.
 * Every one of those resolves at BOOT and not before, so nothing else in this directory would
 * catch a missing import — each test here constructs its subject by hand.
 *
 * ASSERTED ON `@Module` METADATA, NOT BY BOOTING. This repo's vitest does not emit
 * `design:paramtypes`, so a `Test.createTestingModule` here would resolve constructor
 * dependencies as `undefined` and pass regardless. The E2E boot job is what actually proves the
 * graph resolves; this file proves the declarations exist.
 *
 * THE "BUILT DARK" ASSERTION IS INVERTED, NOT DELETED — and the inversion comes with a POSITIVE
 * assertion that this module is in `AppModule.imports`. That pairing is the whole point. The
 * engine spent months in this repository reachable from nothing, guarded by a test that asserted
 * `controllers === []` and was satisfied. Dropping that negative without gaining a positive would
 * leave the same hole with no test at all: a controller declared on a module the application
 * never imports serves nothing, and every unit test in this directory would still be green.
 */
const getMeta = (key: string, target: unknown): unknown[] =>
  (Reflect.getMetadata(key, target as object) as unknown[] | undefined) ?? [];

/** `forwardRef()` yields `{ forwardRef: () => Module }`; unwrap so imports can be compared. */
const resolveImports = (target: unknown): unknown[] =>
  getMeta("imports", target).map((entry) => {
    const ref = entry as { forwardRef?: () => unknown };
    return typeof ref?.forwardRef === "function" ? ref.forwardRef() : entry;
  });

describe("ProfilingModule wiring", () => {
  it("imports the four modules its providers inject from", async () => {
    const imports = resolveImports(ProfilingModule);
    const names = imports.map((m) => (m as { name?: string })?.name);
    // ChatModule -> ChatTranscriptBuffer, the ONE Redis key the envelope shares with the
    // transcript. OccupationModule -> the retrieval ladder, called in-process. EventsModule ->
    // the two occupation events. AiModule -> the pseudonymization gateway, and nothing else.
    expect(names).toContain("ChatModule");
    expect(names).toContain("OccupationModule");
    expect(names).toContain("EventsModule");
    expect(names).toContain("AiModule");
    // The synchronous transcription leg. One-way: VoiceModule does not import this one.
    expect(names).toContain("VoiceModule");
  });

  it("imports AuthModule, which is where its routes' two guards come from", () => {
    // A controller whose guards cannot resolve does not fail closed — it fails to BOOT, which is
    // the good case. This asserts the declaration so the failure is caught here rather than by
    // the E2E boot job.
    expect(resolveImports(ProfilingModule).map((m) => (m as { name?: string })?.name)).toContain(
      "AuthModule",
    );
  });

  it("provides the repository, the registry, identification, the orchestrator and the seam", () => {
    expect(getMeta("providers", ProfilingModule)).toEqual([
      PackRepository,
      // The shared (Redis) tier behind the registry. Listed here rather than left implicit
      // because `PackRegistryService` takes it as a CONSTRUCTOR dependency: omitting the provider
      // does not fail a metadata test, it fails BOOT — the same class of defect this file's
      // header comment on `PackRegistryService` already documents for value-vs-type imports.
      PackCacheService,
      PackRegistryService,
      IdentifyService,
      // The LLM-led opening. A CONSTRUCTOR dependency of the orchestrator, so omitting it here
      // does not fail a metadata test — it fails BOOT, exactly as `PackCacheService` above.
      LlmTurnService,
      // ADR-0045. Trailing and optional on the orchestrator, so omitting it would not fail boot —
      // it would silently leave every session unarmed. Pinned here for that reason.
      SkillsTurnService,
      // ADR-0048. Trailing and optional on the orchestrator for the same reason: omitting it would
      // not fail boot, it would silently open no identity intake. Pinned here for that reason.
      IdentityIntakeService,
      // ADR-0051. Trailing and optional on the orchestrator for the same reason again: omitting it
      // would not fail boot, it would silently serve no greeting and classify nothing while the
      // feature reads as live (it has no default-off flag). Pinned here for that reason.
      // ADR-0054 — the live-news daily cap is a CONSTRUCTOR dependency of `FreeChatService`, so
      // omitting it fails BOOT. Pinned for that reason.
      FreeChatNewsCap,
      FreeChatService,
      // ADR-0051 §8 (Release 2) — the rolling summary. The fold is trailing and optional on the
      // orchestrator, so omitting it would not fail boot — it would silently fold nothing; the
      // lock is a CONSTRUCTOR dependency of the fold, so omitting it fails BOOT. Pinned for both.
      FreeChatFoldLock,
      FreeChatSummaryService,
      // ADR-0057 (#2311) — the turn's understanding and its bridge line.
      TurnUnderstandingService,
      ProfilingOrchestrator,
      ProfilingSessionService,
      ProfilingVoiceRepository,
      // The trade form. Both are CONSTRUCTOR dependencies of `TradeFormService`, so omitting
      // either does not fail a metadata test — it fails BOOT, exactly as `PackCacheService`
      // and `LlmTurnService` above.
      TradeFormRepository,
      TradeFormService,
      // ADR-0045 — the general form. Its controller is declared below, so omitting the service
      // does not fail a metadata test — it fails BOOT, exactly as the entries above.
      GeneralFormService,
      // TIERED PROFILING. `TradeFormService` takes the tier service as an @Optional() dependency, so
      // omitting these two would NOT fail boot — the form would silently serve Hard to everyone
      // with the flag on. This pin is the only thing that notices.
      ProfilingTierRepository,
      ProfilingTierService,
      // RI-AUTOFILL (owner override B). `ProfilingOrchestrator` takes it as a CONSTRUCTOR
      // dependency (the identity-Haan branch), so omitting this provider does not fail a
      // metadata test — it fails BOOT, exactly as the entries above.
      ResumeAutofillService,
      // ADR-0043 — who is asked "Resume update kar doon?" at the close.
      ResumeUpdateOfferPolicy,
      // "TYPED CUSTOM ANSWER, EVERYWHERE" (round-4 ruling). `TradeFormService` takes it as a
      // CONSTRUCTOR dependency (`answer()`'s fire-and-forget review-or-omit trigger), so omitting
      // this provider does not fail a metadata test — it fails BOOT, exactly as the entries above.
      OtherAnswerPolishService,
      // ADR-0041 RI-1 — the upload seam. `ResumeImportService` takes `StorageService` as a
      // CONSTRUCTOR dependency, so a missing `StorageModule` import does not fail a metadata
      // test either — it fails BOOT, which is the whole reason this list is pinned.
      ResumeImportRepository,
      ResumeImportService,
      // ADR-0041 RI-3 — the parse leg. `ResumeParseService` takes `AiService`,
      // `AiCostRecorder` and `EventsService` as CONSTRUCTOR dependencies, so this entry is
      // pinned here for the same reason as the two above: a missing module import is
      // invisible to a metadata test and fails BOOT. One new module edge has already made
      // this app fail to boot while typecheck, lint and every unit test passed.
      ResumeParseService,
      // ADR-0041 RI-4 — the routing leg and the two things it needed wiring for. Same reason
      // again, and this list has now caught it once: `ResumeRouteService` takes
      // `PackRegistryService`, `OccupationService`, `PiiCryptoService` and `EventsService`,
      // `ResumeSuggestionReader` is a CONSTRUCTOR dependency of `TradeFormService` (so its
      // absence breaks the FORM, not the résumé feature), and `ResumeImportProcessor` is the
      // only thing that ever calls the parse at all — without it the queue fills and nothing
      // drains it, which no other test in this repository can see.
      ResumeRouteService,
      // RI-autofill's mapping call. `ResumeRouteService` takes it as a CONSTRUCTOR
      // dependency (the form-route mapping leg), so omitting it fails BOOT, not a test.
      ResumeOptionMapService,
      ResumeSummaryService,
      ResumeSuggestionReader,
      ResumeImportProcessor,
      // ADR-0041 §7 (#1665) — the stale-import sweep. Pinned for a reason the entries above
      // only gesture at: this one REGISTERS ITSELF at boot (`onApplicationBootstrap` →
      // `upsertJobScheduler`), so dropping it from this list does not fail a metadata test,
      // does not fail boot, and does not fail any other test — it simply means no tick ever
      // fires and `profile.resume_parse_failed` silently under-counts forever. A provider
      // whose absence is INVISIBLE is exactly the kind this list exists to hold.
      ResumeImportSweepProcessor,
      // #3125 item 4 — queues the parse of moved students' Campus résumés on the sweep's tick.
      // The sweep takes it as @Optional(), so dropping it from the module fails nothing else:
      // the Campus résumés would simply never be parsed. Pinned here for that reason.
      CampusResumeParseKickService,
    ]);
  });

  it("DECLARES the voice-form controller — the assertion that used to say the opposite", () => {
    // Phase 5 asserted `controllers === []`, because an unexercised engine must not be reachable
    // by a real worker. The voice form is the change that deliberately makes it reachable, so the
    // property is inverted rather than dropped.
    // The trade form is the THIRD surface and the first that is not an interview: every
    // question known up front, answered in any order, resumable across sessions. Listed here
    // for the same reason the voice form is — a declared controller that AppModule does not
    // mount serves nothing, and the assertion below is the half that proves it does.
    // Résumé import is the FOURTH surface and a third kind again — an upload rather than an
    // interview or a form. It shares neither the turn machinery nor the answer table, and by
    // ruling D2 it cannot write an answer at all: a parsed value is a suggestion until the
    // worker confirms it, and confirming goes back through the trade form like any other answer.
    expect(getMeta("controllers", ProfilingModule)).toEqual([
      ProfilingController,
      TradeFormController,
      ResumeImportController,
      // ADR-0045 — the general form, the trade form's sibling for roles outside the 21: a FORM
      // (every question up front, resumable), whose screens are the existing pages plus two
      // questions of its own. Declared here for the same reason the others are.
      GeneralFormController,
    ]);
  });

  it("is imported by AppModule, which is what makes that controller serve anything", () => {
    // THE HALF THAT IS EASY TO FORGET. Inverting the negative above proves a route is DECLARED;
    // this proves the application actually mounts it. Without this, `ProfilingModule` could be
    // dropped from `AppModule.imports` tomorrow and every test in this file would still pass
    // while `POST /profiling/answer` 404'd for every worker.
    expect(resolveImports(AppModule)).toContain(ProfilingModule);
  });

  it("exports pack resolution, so the matcher cannot grow a second fallback chain", () => {
    // Two implementations of the chain is exactly how the engine and the matcher would come to
    // disagree about which questions a worker was asked.
    expect(getMeta("exports", ProfilingModule)).toContain(PackRegistryService);
  });

  it("exports the orchestrator, which is what ChatService now runs the turn through", () => {
    expect(getMeta("exports", ProfilingModule)).toContain(ProfilingOrchestrator);
  });

  it("reaches WorkersService for the identity intake through the @Global WorkersModule (ADR-0048)", () => {
    // `IdentityIntakeService` writes the name and location through `WorkersService` — the one write
    // path each has. It is resolved from WorkersModule's export, with NO import edge added here, so
    // both halves are load-bearing: drop the export or the @Global and the API fails at boot.
    expect(Reflect.getMetadata("__module:global__", WorkersModule)).toBe(true);
    expect(getMeta("exports", WorkersModule)).toContain(WorkersService);
  });
});
