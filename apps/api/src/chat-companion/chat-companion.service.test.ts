import { describe, expect, it, vi } from "vitest";
import { validateEvent } from "@badabhai/event-schema";
import { resolveResumeMenu, RESUME_MENU_EDIT_LABEL } from "../chat/resume-menu";
import { ChatCompanionService, digestKey } from "./chat-companion.service";
import { COMPANION_JOB_KEY_PREFIX, COMPANION_RESUME_KEY } from "./companion-keys";
import {
  FALLBACK,
  V2_CLARIFY,
  V2_EDIT_CANCELLED,
  V2_EDIT_DONE,
  V2_EDIT_STALE,
} from "./companion-replies";
import { v2CopyTurn } from "./v2/companion-v2-compose";
import { makeCompanionServiceForV2 } from "./chat-companion.v2.fake";
import type { CompanionHistoryItem } from "./chat-companion.dto";
import { fakeCompanionHistory } from "./companion-history.fake";
import type { HistoryRead } from "./companion-history.service";
import type { ProfilingChatLine, ProfilingLinesRead } from "../chat/profiling-chat-lines.reader";

const WORKER = "11111111-1111-4111-8111-111111111111";
const SUBMISSION = "22222222-2222-4222-8222-222222222222";
const CTX = { requestId: "req-1", correlationId: "33333333-3333-4333-8333-333333333333" };
const NOW = new Date("2026-09-26T10:00:00.000Z");
const JOB_A = "44444444-4444-4444-8444-444444444444";
const JOB_B = "55555555-5555-4555-8555-555555555555";

/**
 * A profile row as the policy hands it over — confirmed, with one fillable gap the companion can
 * name (salary: `computeMissingFields` reads `amount_min` / `amount_max`, and this row has
 * neither). Machines are empty too, and are never nudged (MISSING_FIELD_LABELS).
 */
const PROFILE = {
  id: "p1",
  profileStatus: "confirmed",
  confirmedAt: new Date("2026-09-20T10:00:00.000Z"),
  source: "form",
  canonicalTradeId: "t",
  canonicalRoleId: "r",
  skills: ["turning"],
  machines: [],
  experience: { total_years: 5 },
  salaryExpectation: { currency: "INR" },
  locationPreference: { preferred_cities: ["Pune"] },
  availability: { status: "immediate" },
  rawProfile: null,
};

const HISTORY = {
  items: [
    {
      resume_id: "r1",
      profile_id: "p1",
      source: "form",
      trigger: "profile_confirmed",
      generated_at: "2026-09-20T10:05:00.000Z",
      render_status: "rendered",
      rendered_at: "2026-09-20T10:06:00.000Z",
      is_current: true,
      display_ref: "ABC123",
      trade_label: "VMC Operator",
      experience_years: 5,
      machines: ["Fanuc"],
      axes: [],
      city: "Pune",
      page_count: 1,
    },
  ],
  pending_update: null,
};

function make(over: {
  mode?: "interview" | "companion";
  /** #2201 — the worker's form attribute bag; `"throws"` fails the read. Absent = no repository. */
  formAttributes?: Record<string, unknown> | "throws";
  history?: unknown;
  historyThrows?: boolean;
  applied?: number;
  appliedThrows?: boolean;
  wanted?: string[];
  wantedThrows?: boolean;
  rows?: { id: string; title: string | null; city: string | null }[];
  jobChips?: number;
  hasMore?: boolean;
  jobsThrows?: boolean;
  emitThrows?: boolean;
  v2?: boolean;
  /** The free-chat brain on: V2 enabled and the kill switch off (default pins the v2 path off). */
  brain?: boolean;
  /** Override the companion profile's road (`PROFILE.source`, default "form"). */
  profileSource?: string | null;
  confirm?: unknown;
  cancel?: unknown;
  /** #2297 — what the stored-conversation read answers (default: readable and empty). */
  stored?: HistoryRead<CompanionHistoryItem[]>;
  /** #2391 — what the profiling-chat read answers (default: readable, no chat). */
  profiling?: ProfilingLinesRead;
} = {}) {
  const policy = {
    resolve: vi.fn(async () =>
      (over.mode ?? "companion") === "companion"
        ? {
            mode: "companion",
            profile:
              over.profileSource === undefined
                ? PROFILE
                : { ...PROFILE, source: over.profileSource },
          }
        : { mode: "interview" },
    ),
  };
  const repo = {
    countApplied: vi.fn(async () => {
      if (over.appliedThrows) throw new Error("x");
      return over.applied ?? 2;
    }),
  };
  const resumes = {
    history: vi.fn(async () => {
      if (over.historyThrows) throw new Error("x");
      return over.history ?? HISTORY;
    }),
  };
  const skills = {
    listWantedSkillIds: vi.fn(async () => {
      if (over.wantedThrows) throw new Error("x");
      return over.wanted ?? ["mskill_cnc_turning"];
    }),
  };
  const jobs = {
    searchOpenPostings: vi.fn(async () => {
      if (over.jobsThrows) throw new Error("x");
      return {
        rows: over.rows ?? [
          { id: JOB_A, title: "CNC Operator", city: "Pune" },
          { id: JOB_B, title: "VMC Setter", city: null },
        ],
        hasMore: over.hasMore ?? false,
      };
    }),
  };
  const events = {
    emit: vi.fn(async () => {
      if (over.emitThrows) throw new Error("spine down");
      return {};
    }),
  };
  const edits = {
    confirm: vi.fn(async () => over.confirm ?? { kind: "not_found" }),
    cancel: vi.fn(async () => over.cancel ?? { kind: "not_found" }),
  };
  const v2 = {
    handleMessage: vi.fn(async () => v2CopyTurn(V2_CLARIFY)),
    rememberedForModel: vi.fn((_turn: unknown) => false),
    isEcho: vi.fn((_turn: unknown) => false),
    clearPendingIntent: vi.fn(async () => undefined),
    takePendingIntent: vi.fn(async () => null),
    cooldownUntil: vi.fn(async () => null),
  };
  const { history: stored, summaries, profilingLines } = fakeCompanionHistory(
    over.stored,
    over.profiling,
  );
  const config = {
    CHAT_COMPANION_NEW_JOBS_WINDOW_DAYS: 7,
    CHAT_COMPANION_NEW_JOBS_COUNT_CAP: 20,
    CHAT_COMPANION_JOB_CHIPS: over.jobChips ?? 3,
    RESUME_UPDATE_PENDING_TIMEOUT_SECONDS: 1_200,
    CHAT_COMPANION_V2_ENABLED: over.brain ?? over.v2 ?? false,
    CHAT_COMPANION_V2_EDIT_ENABLED: over.brain ?? over.v2 ?? false,
    // ADR-0055 — the kill switch ON: this harness pins the v2 path (the brain has its own suites).
    CHAT_FREE_CHAT_DISABLED: over.brain ? false : true,
  };
  const svc = new ChatCompanionService(
    config as never,
    policy as never,
    repo as never,
    resumes as never,
    skills as never,
    jobs as never,
    events as never,
    edits as never,
    v2 as never,
    stored as never,
    summaries as never,
    profilingLines as never,
    over.formAttributes === undefined
      ? undefined
      : ({
          loadTradeSheet: vi.fn(async () => {
            if (over.formAttributes === "throws") throw new Error("x");
            return { packId: null, attributes: over.formAttributes };
          }),
        } as never),
  );
  return {
    svc,
    policy,
    repo,
    resumes,
    skills,
    jobs,
    events,
    edits,
    v2,
    stored,
    summaries,
    profilingLines,
  };
}

type Emitted = { event_name: string; payload: Record<string, unknown>; idempotencyKey?: string };
const emitted = (events: { emit: { mock: { calls: unknown[][] } } }): Emitted =>
  events.emit.mock.calls[0]![0] as Emitted;

describe("ChatCompanionService.open", () => {
  it("interview mode: {mode:'interview'} and NOTHING else is read or recorded", async () => {
    const h = make({ mode: "interview" });
    expect(await h.svc.open(WORKER, CTX, NOW)).toEqual({ mode: "interview" });
    expect(h.resumes.history).not.toHaveBeenCalled();
    expect(h.jobs.searchOpenPostings).not.toHaveBeenCalled();
    expect(h.events.emit).not.toHaveBeenCalled();
  });

  it("companion mode: the recap, as the chat reply's own shape", async () => {
    const res = await make().svc.open(WORKER, CTX, NOW);
    expect(res.mode).toBe("companion");
    if (res.mode !== "companion") return;
    expect(res.reply.split("\n")[0]).toBe("Namaste. Aapki profile taiyaar hai. Ab tak yeh hua hai.");
    expect(res.reply).toContain("Aapka resume form se bana hai.");
    expect(res.reply).toContain("Aapne ab tak 2 jobs par apply kiya hai.");
    expect(res.reply).toContain("Pichhle 7 din mein aapke kaam ke 2 naye jobs aaye hain.");
    expect(res.suggested_options[0]!.option_key).toBe(`${COMPANION_JOB_KEY_PREFIX}${JOB_A}`);
    expect(res.suggested_followups).toEqual(res.suggested_options.map((o) => o.label_text));
    expect(res.question_kind).toBe("disambiguate");
    // The fields a companion turn fixes — nothing here may make an old parser do something.
    expect(res.session_ended).toBe(false);
    expect(res.extraction_ready).toBe(false);
    expect(res.form_offer).toBeNull();
    expect(res.resume_update).toBeNull();
    expect(res.tts_text).toMatch(/[ऀ-ॿ]/u);
    expect(res.digest_key).toMatch(/^[0-9a-f]{16}$/);
  });

  it("reads new jobs with the Jobs tab's own rule, narrowed to the window — never the search SERVICE", async () => {
    const h = make();
    await h.svc.open(WORKER, CTX, NOW);
    expect(h.jobs.searchOpenPostings).toHaveBeenCalledWith({
      workerId: WORKER,
      q: null,
      profileSkillIds: ["mskill_cnc_turning"],
      city: null,
      state: null,
      limit: 20,
      offset: 0,
      publishedAfter: new Date("2026-09-19T10:00:00.000Z"),
    });
  });

  it("no wanted skills: the jobs query is never run and nothing is claimed", async () => {
    const h = make({ wanted: [] });
    const res = await h.svc.open(WORKER, CTX, NOW);
    expect(h.jobs.searchOpenPostings).not.toHaveBeenCalled();
    if (res.mode === "companion") expect(res.reply).not.toContain("aapke kaam");
    expect(emitted(h.events).payload.jobs_scope).toBe("no_skills");
    expect(emitted(h.events).payload.new_jobs_count).toBeNull();
  });

  it("screens payer text AS SHOWN: a blank title, or a phone number in the city, never makes a chip", async () => {
    const h = make({
      rows: [
        { id: JOB_A, title: "   ", city: "Pune" },
        { id: JOB_B, title: "Welder", city: "Pune 9876543210" },
        { id: "66666666-6666-4666-8666-666666666666", title: "  Fitter \n  Grade A ", city: " Nashik " },
      ],
    });
    const res = await h.svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(JSON.stringify(res)).not.toContain("9876543210");
    const jobChips = res.suggested_options.filter((o) => o.option_key.startsWith(COMPANION_JOB_KEY_PREFIX));
    expect(jobChips.map((o) => o.label_text)).toEqual(["Fitter Grade A — Nashik"]);
    expect(res.reply).toContain("aapke kaam ke 3 naye jobs");
  });

  it("a payer title that looks like a phone number or an email is never put on a chip; it still counts", async () => {
    const h = make({
      rows: [
        { id: JOB_A, title: "Call 9876543210 now", city: "Pune" },
        { id: JOB_B, title: "Fitter", city: "Pune" },
      ],
    });
    const res = await h.svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(JSON.stringify(res)).not.toContain("9876543210");
    expect(res.reply).toContain("aapke kaam ke 2 naye jobs");
    expect(res.suggested_options.map((o) => o.option_key)).toContain(`${COMPANION_JOB_KEY_PREFIX}${JOB_B}`);
  });

  it.each([
    ["the résumé read", { historyThrows: true }, "Aapne ab tak 2 jobs par apply kiya hai."],
    ["the applied count", { appliedThrows: true }, "Pichhle 7 din"],
    ["the jobs read", { jobsThrows: true }, "Abhi naye jobs nahi dikha pa rahe."],
  ] as const)("a failed %s drops only its own section and still answers", async (_name, over, expected) => {
    const res = await make(over).svc.open(WORKER, CTX, NOW);
    expect(res.mode).toBe("companion");
    if (res.mode === "companion") expect(res.reply).toContain(expected);
  });

  it("a failed applied-count read drops the applied line and records null — never a false zero", async () => {
    const h = make({ appliedThrows: true });
    const res = await h.svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.reply).not.toMatch(/Aapne (ab|abhi) tak/);
    expect(emitted(h.events).payload.applied_count).toBeNull();
  });

  it("a failed wanted-skills read degrades the jobs section only — never a 500", async () => {
    const h = make({ wantedThrows: true });
    const res = await h.svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.reply).toContain("Abhi naye jobs nahi dikha pa rahe.");
    expect(h.jobs.searchOpenPostings).not.toHaveBeenCalled();
    expect(emitted(h.events).payload.jobs_scope).toBe("unavailable");
  });

  it("more matches than the count cap: '{cap} se zyada', and the event says the cap", async () => {
    const h = make({ hasMore: true });
    const res = await h.svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.reply).toContain("aapke kaam ke 2 se zyada naye jobs");
  });

  it("the chip allowance knob bounds the job chips on the jobs reply", async () => {
    const rows = [1, 2, 3].map((n) => ({ id: `4444444${n}-4444-4444-8444-444444444444`, title: `Fitter ${n}`, city: null }));
    const res = await make({ rows, jobChips: 1 }).svc.message(WORKER, { text: "naye jobs dikhao" }, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.turn.suggested_options.filter((o) => o.option_key.startsWith(COMPANION_JOB_KEY_PREFIX))).toHaveLength(1);
  });

  it("no new jobs: the complete-profile nudge names the row's first gap the companion can name", async () => {
    const res = await make({ rows: [] }).svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.reply).toContain("Profile mein salary ki ummeed jodne se resume behtar banega.");
    expect(res.reply).not.toContain("machine ki jaankari");
  });

  it("#2201: never nudges for a salary the worker already gave on the form", async () => {
    const res = await make({ rows: [], formAttributes: { salary_expected_max: 25000 } }).svc.open(
      WORKER,
      CTX,
      NOW,
    );
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.reply).not.toContain("salary ki ummeed");
  });

  it("#2201: a failed form-answer read falls back to the row's own gap", async () => {
    const res = await make({ rows: [], formAttributes: "throws" }).svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.reply).toContain("Profile mein salary ki ummeed jodne se resume behtar banega.");
  });

  it("a failed render is reported as not downloadable, never as made", async () => {
    const failed = { ...HISTORY, items: [{ ...HISTORY.items[0]!, render_status: "failed" }] };
    const res = await make({ history: failed }).svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.reply).toContain("Aapka resume abhi download nahi ho sakta.");
    expect(res.reply).not.toContain("form se bana hai");
  });

  it("a résumé parked at 'pending' long past the grace is not 'being made' for ever", async () => {
    const parked = {
      ...HISTORY,
      items: [{ ...HISTORY.items[0]!, render_status: "pending", rendered_at: null }],
    };
    const res = await make({ history: parked }).svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.reply).not.toContain("ban raha hai");
    expect(res.reply).toContain("Aapka resume form se bana hai.");
    // A FRESH pending row still is.
    const fresh = {
      ...HISTORY,
      items: [{ ...HISTORY.items[0]!, render_status: "pending", generated_at: "2026-09-26T09:59:00.000Z" }],
    };
    const res2 = await make({ history: fresh }).svc.open(WORKER, CTX, NOW);
    if (res2.mode !== "companion") throw new Error("expected companion");
    expect(res2.reply).toContain("Aapka resume ban raha hai.");
  });

  it("a failed résumé read says NOTHING about the résumé — never that it is still being built", async () => {
    const res = await make({ historyThrows: true }).svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.reply).not.toMatch(/resume (ban raha|form se|ban chuka)/i);
  });

  it("a failed event write never costs the worker the recap", async () => {
    const res = await make({ emitThrows: true }).svc.open(WORKER, CTX, NOW);
    expect(res.mode).toBe("companion");
  });

  it("records ONE counts-only event per worker per UTC day, and it passes the strict schema", async () => {
    const h = make();
    await h.svc.open(WORKER, CTX, NOW);
    const e = emitted(h.events);
    expect(e.event_name).toBe("chat.companion_turn_served");
    expect(e.idempotencyKey).toBe(`chat.companion_turn_served:open:${WORKER}:2026-09-26`);
    expect(e.payload).toEqual({
      worker_id: WORKER,
      trigger: "open",
      intent: "digest",
      applied_count: 2,
      new_jobs_count: 2,
      jobs_scope: "profile",
      job_chips_count: 2,
      resume_source: "form",
      nudge: "apply_new",
      day: "2026-09-26",
    });
    const envelope = {
      event_id: SUBMISSION,
      event_name: e.event_name,
      event_version: 1,
      occurred_at: NOW.toISOString(),
      actor: { actor_type: "worker", actor_id: WORKER },
      subject: { subject_type: "worker", subject_id: WORKER },
      source: "api",
      correlation_id: CTX.correlationId,
      causation_id: null,
      payload: e.payload,
      metadata: { environment: "test", service: "api" },
    };
    expect(validateEvent(envelope).success).toBe(true);
  });

  it("never puts a worker's own words, a job title or a city on the spine", async () => {
    const h = make();
    await h.svc.message(WORKER, { text: "naye jobs dikhao Ramesh", submission_id: SUBMISSION }, CTX, NOW);
    const payload = JSON.stringify(emitted(h.events).payload);
    for (const leak of ["Ramesh", "naye jobs", "CNC Operator", "Pune", JOB_A]) {
      expect(payload).not.toContain(leak);
    }
  });
});

describe("ChatCompanionService.message", () => {
  it("interview mode: {mode:'interview'} — the route turns it into a 409", async () => {
    expect(await make({ mode: "interview" }).svc.message(WORKER, { text: "hi" }, CTX, NOW)).toEqual({
      mode: "interview",
    });
  });

  it("a résumé-menu label is answered by the SHIPPED menu, verbatim, and reads no facts", async () => {
    const h = make();
    const res = await h.svc.message(WORKER, { text: RESUME_MENU_EDIT_LABEL }, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    const menu = resolveResumeMenu(RESUME_MENU_EDIT_LABEL);
    expect(res.turn.reply).toBe(menu.reply);
    expect(res.turn.suggested_followups).toEqual(menu.followups);
    expect(res.turn.suggested_options).toEqual(menu.options);
    expect(res.turn.question_kind).toBe("disambiguate");
    expect(h.resumes.history).not.toHaveBeenCalled();
    expect(emitted(h.events).payload).toMatchObject({ intent: "resume_menu", applied_count: null, jobs_scope: null });
  });

  it("'Resume badlein' opens the menu's root — edit and redo, one tap from the companion", async () => {
    const res = await make().svc.message(WORKER, { text: COMPANION_RESUME_KEY }, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.turn.suggested_options.map((o) => o.option_key)).toEqual(["resume_edit", "resume_redo"]);
  });

  it("on the brain, 'resume badle' serves the six sections for a form-road profile", async () => {
    const h = make({ brain: true });
    const res = await h.svc.message(WORKER, { text: "resume badle" }, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.turn.reply).toBe("Resume ka kaun sa hissa theek karna hai. Neeche se chunein.");
    expect(res.turn.suggested_options.map((o) => o.option_key)).toEqual([
      "section_general_info",
      "section_technical_skills",
      "section_work_history",
      "section_education",
      "section_location",
      "section_availability_salary",
    ]);
  });

  it("on the brain, 'resume badle' serves the redo pair for a chat-road profile", async () => {
    const h = make({ brain: true, profileSource: "chat" });
    const res = await h.svc.message(WORKER, { text: "resume badle" }, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.turn.reply).toBe("Naya resume kaise banana chahte hain. Neeche se chunein.");
    expect(res.turn.suggested_options.map((o) => o.option_key)).toEqual([
      "resume_upload",
      "resume_chat_create",
    ]);
    // The profile road alone decides: no résumé read is spent.
    expect(h.resumes.history).not.toHaveBeenCalled();
  });

  it("on the brain, a chat-road résumé serves the redo pair even for a form-road profile", async () => {
    const h = make({
      brain: true,
      history: { ...HISTORY, items: [{ ...HISTORY.items[0]!, source: "chat" }] },
    });
    const res = await h.svc.message(WORKER, { text: "resume badle" }, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.turn.suggested_options.map((o) => o.option_key)).toEqual([
      "resume_upload",
      "resume_chat_create",
    ]);
  });

  it("on the brain, the 'Apna resume edit karein' chip serves the redo pair for a chat-road profile", async () => {
    const h = make({ brain: true, profileSource: "chat" });
    const res = await h.svc.message(WORKER, { text: RESUME_MENU_EDIT_LABEL }, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.turn.reply).toBe("Naya resume kaise banana chahte hain. Neeche se chunein.");
    expect(res.turn.suggested_options.map((o) => o.option_key)).toEqual([
      "resume_upload",
      "resume_chat_create",
    ]);
  });

  it("'naye jobs dikhao' lists the matching jobs as chips", async () => {
    const res = await make().svc.message(WORKER, { text: "naye jobs dikhao" }, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.turn.reply).toContain("Kisi job par dabakar poori jaankari dekhein.");
    expect(res.turn.suggested_options.filter((o) => o.option_key.startsWith(COMPANION_JOB_KEY_PREFIX))).toHaveLength(2);
  });

  it("a chat-road profile asking for jobs gets the trade-not-served reply, with ONLY 'Resume badlein'", async () => {
    const res = await make({ profileSource: "chat" }).svc.message(
      WORKER,
      { text: "jobs nahi dikh rahi" },
      CTX,
      NOW,
    );
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.turn.reply).toBe(
      "Aapki profile industrial manufacturing trades mein nahi aati.\n" +
        "Resume badalkar koi manufacturing trade chuniye, kyunki hamare paas wahi jobs hain.",
    );
    expect(res.turn.suggested_options.map((o) => o.option_key)).toEqual([COMPANION_RESUME_KEY]);
    expect(res.turn.suggested_followups).toEqual(["Resume badlein"]);
    expect(res.turn.tts_text).toMatch(/[ऀ-ॿ]/u);
  });

  it("a form-road profile asking for jobs keeps today's jobs reply", async () => {
    const res = await make().svc.message(WORKER, { text: "mere field ki job dikhao" }, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.turn.reply).toContain("Kisi job par dabakar poori jaankari dekhein.");
    expect(res.turn.reply).not.toContain("industrial manufacturing trades");
  });

  it("an unknown road is never asserted as outside the served trades", async () => {
    const res = await make({ profileSource: null }).svc.message(
      WORKER,
      { text: "jobs nahi dikh rahi" },
      CTX,
      NOW,
    );
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.turn.reply).not.toContain("industrial manufacturing trades");
  });

  it("dedupes a retried send by its submission id", async () => {
    const h = make();
    await h.svc.message(WORKER, { text: "hi", submission_id: SUBMISSION }, CTX, NOW);
    expect(emitted(h.events).idempotencyKey).toBe(`chat.companion_turn_served:message:${WORKER}:${SUBMISSION}`);
    const h2 = make();
    await h2.svc.message(WORKER, { text: "hi" }, CTX, NOW);
    expect(emitted(h2.events).idempotencyKey).toBeUndefined();
  });
});

describe("digest_key — what the app compares on a tab refocus", () => {
  const keyOf = async (over: Parameters<typeof make>[0] = {}) => {
    const res = await make(over).svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    return res.digest_key;
  };

  it("is stable for identical facts", async () => {
    expect(await keyOf()).toBe(await keyOf());
  });

  it("moves when any stated fact moves", async () => {
    const base = await keyOf();
    expect(await keyOf({ applied: 3 })).not.toBe(base);
    expect(await keyOf({ rows: [{ id: JOB_B, title: "VMC Setter", city: null }] })).not.toBe(base);
    expect(await keyOf({ history: { ...HISTORY, pending_update: { status: "in_progress" } } })).not.toBe(base);
    expect(
      await keyOf({ history: { ...HISTORY, items: [{ ...HISTORY.items[0]!, city: "Nashik" }] } }),
    ).not.toBe(base);
  });

  it("is a hash of the turn's lines and chip keys, 16 hex characters", () => {
    const turn = { lines: [{ text: "a", tts: null }], options: [], nudge: null, jobChipsCount: 0 };
    expect(digestKey(turn)).toMatch(/^[0-9a-f]{16}$/);
    expect(digestKey({ ...turn, lines: [{ text: "b", tts: null }] })).not.toBe(digestKey(turn));
  });
});

describe("the companion's reach", () => {
  it("is constructed from repositories, the history projection and the INERT v2 layer", () => {
    // Fourteen collaborators: eight read-only or the event spine (the eighth is #2201's
    // WorkerAttributesRepository, read-only, for the gap nudge), plus (ADR-0046 T6) the v2
    // orchestrator and (T7/T8) the edit service. The two v2 collaborators reach a model only
    // through AiService, only from the v2 branches, and only while their flags are on — every v1
    // path still makes zero model calls, which the flag-off suite proves. A refactor that routes
    // a V1 read through MatchFeedService.getFeed / ApplicationsService.getFeed /
    // JobsService.searchJobs / ChatService still fails here first. #2297 adds two: the stored
    // conversation (its own tables, no model) and the rolling summary fold (the brain only). #2391
    // adds the profiling chat's lines, read-only (no ChatRepository, no transcript writer). #3285
    // adds the company-approval switch read (no table of its own read here, no model).
    expect(ChatCompanionService.length).toBe(14);
  });
});

describe("ChatCompanionService.confirmEdit / cancelEdit (ADR-0046 T8)", () => {
  const PROPOSAL = "99999999-9999-4999-8999-999999999999";

  it("flags off → not_found, and neither the policy nor the edit service is touched", async () => {
    const h = make({ v2: false });
    expect(await h.svc.confirmEdit(WORKER, PROPOSAL, { row_ids: [PROPOSAL] }, CTX)).toEqual({
      mode: "not_found",
    });
    expect(await h.svc.cancelEdit(WORKER, PROPOSAL, CTX)).toEqual({ mode: "not_found" });
    expect(h.policy.resolve).not.toHaveBeenCalled();
    expect(h.edits.confirm).not.toHaveBeenCalled();
    expect(h.edits.cancel).not.toHaveBeenCalled();
  });

  it("policy says interview → 409 interview, same as a message", async () => {
    const h = make({ v2: true, mode: "interview" });
    expect(await h.svc.confirmEdit(WORKER, PROPOSAL, { row_ids: [PROPOSAL] }, CTX)).toEqual({
      mode: "interview",
    });
    expect(h.edits.confirm).not.toHaveBeenCalled();
  });

  it("applied → the turn the edit service built, passing the strict outbound schema", async () => {
    const turn = v2CopyTurn(V2_EDIT_DONE);
    const h = make({
      v2: true,
      confirm: {
        kind: "applied",
        turn,
        proposalId: PROPOSAL,
        appliedCount: 2,
        sections: ["skills", "languages"],
        resumeRegen: "queued",
      },
    });
    const result = await h.svc.confirmEdit(WORKER, PROPOSAL, { row_ids: [PROPOSAL] }, CTX);
    expect(result).toEqual({ mode: "companion", turn });
    expect(h.edits.confirm).toHaveBeenCalledWith(WORKER, PROFILE, PROPOSAL, [PROPOSAL], CTX);
  });

  it("stale → its own result carrying the V2_EDIT_STALE turn, for the 409 body", async () => {
    const h = make({ v2: true, confirm: { kind: "stale", turn: v2CopyTurn(V2_EDIT_STALE) } });
    expect(await h.svc.confirmEdit(WORKER, PROPOSAL, { row_ids: [PROPOSAL] }, CTX)).toEqual({
      mode: "stale",
      turn: v2CopyTurn(V2_EDIT_STALE),
    });
  });

  it("cancel: cancelled → the turn; unknown → not_found", async () => {
    const cancelled = make({ v2: true, cancel: { kind: "cancelled", turn: v2CopyTurn(V2_EDIT_CANCELLED), proposalId: PROPOSAL } });
    expect(await cancelled.svc.cancelEdit(WORKER, PROPOSAL, CTX)).toEqual({
      mode: "companion",
      turn: v2CopyTurn(V2_EDIT_CANCELLED),
    });

    const unknown = make({ v2: true, cancel: { kind: "not_found" } });
    expect(await unknown.svc.cancelEdit(WORKER, PROPOSAL, CTX)).toEqual({ mode: "not_found" });
  });
});

/**
 * #2297 (ADR-0056) — THE STORED CONVERSATION, as the service uses it: the open draws the stored
 * lines (the recap still rides the response) and leaves today's open untouched when the store
 * cannot be read; every message turn is handed to the store, after it is computed, exactly as
 * served. #2391 (ADR-0059): the recap is never stored.
 */
describe("#2297 — the stored conversation", () => {
  const LINE: CompanionHistoryItem = {
    id: "44444444-4444-4444-8444-444444444444",
    role: "worker",
    text: "pichli baat",
    created_at: "2026-09-25T10:00:00.000Z",
  };

  it("no line in the window: today's recap, no `history`, no `conversation`", async () => {
    const h = make({ stored: { ok: true, value: [] } });
    const res = await h.svc.open(WORKER, CTX, NOW);
    expect(res.mode).toBe("companion");
    expect(res).not.toHaveProperty("history");
    expect(res).not.toHaveProperty("conversation");
    expect(h.stored.window).toHaveBeenCalledWith(WORKER, NOW);
  });

  it("lines in the window: they ride `history` and the recap fields stay", async () => {
    const h = make({ stored: { ok: true, value: [LINE] } });
    const res = await h.svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.history).toEqual([LINE]);
    expect(res.reply.length).toBeGreaterThan(0); // the recap, for an older app
  });

  it("an unreadable store (migration 0135 not applied): today's open exactly", async () => {
    const h = make({ stored: { ok: false } });
    const res = await h.svc.open(WORKER, CTX, NOW);
    expect(res).not.toHaveProperty("history");
    expect(res).not.toHaveProperty("conversation");
    const today = await make({ stored: { ok: true, value: [LINE] } }).svc.open(WORKER, CTX, NOW);
    if (today.mode !== "companion" || res.mode !== "companion") throw new Error("companion");
    const { history: _history, conversation: _conversation, ...recap } = today;
    expect(res).toEqual(recap);
  });

  it("an open that fails its schema serves the fallback", async () => {
    const v2 = makeCompanionServiceForV2({ v2: true, faltu: true, cooling: 123 as never });
    const res = await v2.svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.reply).toBe(FALLBACK.latin);
  });

  it("interview mode reads no history and no profiling chat", async () => {
    const h = make({ mode: "interview" });
    await h.svc.open(WORKER, CTX, NOW);
    expect(h.stored.window).not.toHaveBeenCalled();
    expect(h.profilingLines.since).not.toHaveBeenCalled();
  });

  it("a message turn is stored after it is computed: the text as sent, the turn as served", async () => {
    const h = make();
    const result = await h.svc.message(
      WORKER,
      { text: "naye jobs", submission_id: "55555555-5555-4555-8555-555555555555" },
      CTX,
      NOW,
    );
    if (result.mode !== "companion") throw new Error("expected companion");
    expect(h.stored.keepTurn).toHaveBeenCalledTimes(1);
    const [kept, fold] = h.stored.keepTurn.mock.calls[0]!;
    expect(kept).toEqual({
      workerId: WORKER,
      workerText: "naye jobs",
      submissionId: "55555555-5555-4555-8555-555555555555",
      turn: result.turn,
      // A v1 turn never entered the memory, so a later model call never reads it.
      modelContext: false,
      at: NOW,
    });
    // This harness pins the kill switch: no summary fold is attached.
    expect(fold).toBeUndefined();
    expect(h.summaries.schedule).not.toHaveBeenCalled();
  });

  it("interview mode stores nothing", async () => {
    const h = make({ mode: "interview" });
    await h.svc.message(WORKER, { text: "hi" }, CTX, NOW);
    expect(h.stored.keepTurn).not.toHaveBeenCalled();
  });
});

/**
 * #2391 (ADR-0059) — THE WHOLE CONVERSATION ON OPEN: the profiling chat(s) of the last 7 days and
 * the Bada Bhai chat, as `conversation`; the recap only when there is nothing; `history` unchanged.
 */
describe("#2391 — the profiling chat on the Bada Bhai chat", () => {
  const SESSION = "66666666-6666-4666-8666-666666666666";
  const asked: ProfilingChatLine = {
    id: "77777777-7777-4777-8777-777777777771",
    sessionId: SESSION,
    role: "bada_bhai",
    text: "Aap kaun sa kaam karte hain?",
    createdAt: new Date("2026-09-25T09:00:00.000Z"),
  };
  const answered: ProfilingChatLine = {
    id: "77777777-7777-4777-8777-777777777772",
    sessionId: SESSION,
    role: "worker",
    text: "CNC operator",
    createdAt: new Date("2026-09-25T09:00:05.000Z"),
  };

  it("reads the profiling chat from the 7-day window's start", async () => {
    const h = make();
    await h.svc.open(WORKER, CTX, NOW);
    expect(h.profilingLines.since).toHaveBeenCalledWith(
      WORKER,
      new Date(NOW.getTime() - 7 * 86_400_000),
    );
  });

  it("a profiling chat: `conversation` carries it with its divider and the recap's chips", async () => {
    const h = make({ profiling: { ok: true, value: [asked, answered], truncated: false } });
    const res = await h.svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.conversation?.messages.map((m) => [m.source, m.role, m.text])).toEqual([
      ["profiling", "bada_bhai", "Aap kaun sa kaam karte hain?"],
      ["profiling", "worker", "CNC operator"],
    ]);
    expect(res.conversation?.messages[1]?.ends_profiling_chat).toBe(true);
    expect(res.conversation?.suggested_options).toEqual(res.suggested_options);
    // An older app still gets exactly today's recap: no `history`, the recap fields.
    expect(res).not.toHaveProperty("history");
    expect(res.reply.length).toBeGreaterThan(0);
  });

  it("an unreadable profiling read is no profiling chat — never a failed open", async () => {
    const h = make({ profiling: { ok: false } });
    const res = await h.svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res).not.toHaveProperty("conversation");
    expect(res.reply).not.toBe(FALLBACK.latin);
  });

  it("a profiling line off the contract is dropped on its own; the rest still show", async () => {
    const bad = { ...answered, id: "not-a-uuid" };
    const h = make({ profiling: { ok: true, value: [asked, bad], truncated: false } });
    const res = await h.svc.open(WORKER, CTX, NOW);
    if (res.mode !== "companion") throw new Error("expected companion");
    expect(res.conversation?.messages.map((m) => m.text)).toEqual(["Aap kaun sa kaam karte hain?"]);
    expect(res.reply).not.toBe(FALLBACK.latin);
  });

  it("an open writes nothing — the recap is never stored, whatever the window holds", async () => {
    for (const profiling of [
      { ok: true as const, value: [], truncated: false },
      { ok: true as const, value: [asked, answered], truncated: false },
    ]) {
      const h = make({ stored: { ok: true, value: [] }, profiling });
      await h.svc.open(WORKER, CTX, NOW);
      expect(h.stored.keepTurn).not.toHaveBeenCalled();
    }
  });
});
