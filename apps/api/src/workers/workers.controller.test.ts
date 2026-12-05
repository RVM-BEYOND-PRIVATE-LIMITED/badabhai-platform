import "reflect-metadata";
import { describe, it, expect, vi } from "vitest";
import { NotFoundException } from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import { WorkersController } from "./workers.controller";
import type { WorkersRepository } from "./workers.repository";
import { WorkersService } from "./workers.service";
import type { IpRateLimit } from "../common/rate-limit/ip-rate-limit.service";
import type { RequestContext } from "../common/request-context";
import type { PiiCryptoService } from "../common/pii-crypto.service";
import type { EventsService } from "../events/events.service";
import type { StorageService } from "../storage/storage.service";
import type { Queue } from "bullmq";
import type { ResumeRenderJobData } from "../queue/queue.constants";

const CTX = { correlationId: "c", requestId: "r" } as RequestContext;
const ID = "11111111-1111-4111-8111-111111111111";
const WORKER_ROW = {
  id: ID,
  status: "active",
  preferredLanguage: "hi",
  createdAt: new Date("2026-06-11T00:00:00Z"),
  // PII that must NEVER be surfaced by these endpoints:
  fullName: "v1.ciphertext",
  phoneE164: "v1.ciphertext",
  phoneHash: "deadbeef",
};

const PROFILE_SUMMARY = {
  profile_status: "confirmed",
  confirmed_at: "2026-07-01T10:00:00.000Z",
  trade: {
    canonical_trade_id: "cnc_vmc",
    canonical_role_id: "role_vmc_operator",
    display_name: "VMC Operator",
  },
  city: "pune",
  strength: 9,
};

function make() {
  const workers = {
    list: vi.fn(async () => [{ id: ID, status: "active" }]),
    findById: vi.fn(async () => undefined as Record<string, unknown> | undefined),
    latestProfile: vi.fn(async () => null),
    latestResume: vi.fn(async () => null),
  };
  const workersService = {
    setFullName: vi.fn(async () => ({ worker_id: ID })),
    setLocation: vi.fn(async () => undefined),
    getProfileSummary: vi.fn(async () => PROFILE_SUMMARY),
    getResumeFields: vi.fn(async () => ({
      full_name: "Asha",
      show_photo: true,
      night_shift_ready: false,
      has_photo: false,
    })),
    updateResumePrefs: vi.fn(async () => ({ worker_id: ID })),
    createPhotoUploadUrl: vi.fn(async () => ({
      storage_path: `photos/${ID}/9f8e7d6c-2222-4222-8222-000000000002.jpg`,
      upload_url: "https://storage.example/signed-upload?token=T",
      expires_in: 7200,
    })),
    confirmPhoto: vi.fn(async () => ({ worker_id: ID, has_photo: true as const })),
    getPhotoUrl: vi.fn(async () => ({
      url: "https://storage.example/signed-read?token=T",
      expires_in: 900,
    })),
    deletePhoto: vi.fn(async () => ({ worker_id: ID, has_photo: false as const })),
  };
  // ADR-0032 M-1: the mint route rides the per-IP hourly cap; default mock passes.
  const ipRateLimit = { assertWithinHourlyIpCap: vi.fn(async () => undefined) };
  const config = { PHOTO_RATE_LIMIT_PER_IP_PER_HOUR: 20 } as ServerConfig;
  return {
    controller: new WorkersController(
      workers as unknown as WorkersRepository,
      workersService as unknown as WorkersService,
      ipRateLimit as unknown as IpRateLimit,
      config,
    ),
    workers,
    workersService,
    ipRateLimit,
  };
}

describe("WorkersController — list/getProfile (read, no-PII) + setName", () => {
  it("list clamps the limit and wraps the rows", async () => {
    const { controller, workers } = make();
    const res = await controller.list("nan");
    expect(workers.list).toHaveBeenCalledWith(100);
    expect(res).toEqual({ workers: [{ id: ID, status: "active" }] });
  });

  it("getProfile 404s for an unknown worker", async () => {
    const { controller } = make();
    await expect(controller.getProfile(ID)).rejects.toBeInstanceOf(NotFoundException);
  });

  it("getProfile returns a PII-free worker projection (no name/phone)", async () => {
    const { controller, workers } = make();
    workers.findById.mockResolvedValueOnce(WORKER_ROW);
    const res = await controller.getProfile(ID);
    expect(res.worker).toEqual({
      id: ID,
      status: "active",
      preferred_language: "hi",
      created_at: WORKER_ROW.createdAt,
    });
    expect(JSON.stringify(res)).not.toMatch(/ciphertext|deadbeef|phone|full_?name/i);
  });

  // R28 — the guard stops the unauthenticated caller; this projection stops the
  // name coming back to a token holder too. TD21 put the decrypted name in the
  // résumé row, so returning the row defeated the worker-level strip beside it.
  it("getProfile projects the rows and removes the worker's name from the résumé (R28)", async () => {
    const { controller, workers } = make();
    const name = "Asha Kumari";
    workers.findById.mockResolvedValueOnce(WORKER_ROW);
    workers.latestProfile.mockResolvedValueOnce({
      id: "prof-1",
      profileStatus: "confirmed",
      canonicalRoleId: "role_vmc_operator",
      canonicalTradeId: "cnc_vmc",
      skills: ["vmc"],
      machines: ["vmc"],
      experience: { years: 3 },
      confirmedAt: new Date("2026-07-01T10:00:00Z"),
      createdAt: new Date("2026-06-11T00:00:00Z"),
      // Must never leave the workers boundary:
      embedding: [0.11, 0.22, 0.33],
      rawProfile: { employer: "Tata Motors" },
      richProfileDraft: { clarification_questions: ["which plant?"] },
    } as never);
    workers.latestResume.mockResolvedValueOnce({
      id: "res-1",
      resumeText: `${name}\nWORKER PROFILE\nRole: VMC Operator`,
      resumeJson: { name, roles: [] },
      sourceProfileSnapshot: { trade: "cnc" },
      pdfStorageKey: "resumes/9f2c/v1.pdf",
      resumeDocument: { name },
      version: 2,
      generatedAt: new Date("2026-07-02T00:00:00Z"),
    } as never);

    const res = await controller.getProfile(ID);

    expect(res.profile).toEqual({
      id: "prof-1",
      profileStatus: "confirmed",
      canonicalRoleId: "role_vmc_operator",
      canonicalTradeId: "cnc_vmc",
      skills: ["vmc"],
      machines: ["vmc"],
      experience: { years: 3 },
      confirmedAt: new Date("2026-07-01T10:00:00Z"),
      createdAt: new Date("2026-06-11T00:00:00Z"),
    });
    expect(res.resume).toEqual({
      id: "res-1",
      resumeText: "WORKER PROFILE\nRole: VMC Operator",
      version: 2,
      generatedAt: new Date("2026-07-02T00:00:00Z"),
    });

    const wire = JSON.stringify(res);
    expect(wire).not.toContain(name);
    expect(wire).not.toContain("Tata Motors");
    expect(wire).not.toMatch(
      /embedding|raw_?profile|rich_?profile|resume_?json|source_?profile|pdf_?storage|resume_?document/i,
    );
  });

  it("getProfile leaves a résumé with no stored name untouched", async () => {
    const { controller, workers } = make();
    workers.findById.mockResolvedValueOnce(WORKER_ROW);
    workers.latestResume.mockResolvedValueOnce({
      id: "res-1",
      resumeText: "WORKER PROFILE\nRole: Fitter",
      resumeJson: { roles: [] },
      version: 1,
      generatedAt: new Date("2026-07-02T00:00:00Z"),
    } as never);

    const res = await controller.getProfile(ID);
    expect(res.resume?.resumeText).toBe("WORKER PROFILE\nRole: Fitter");
  });

  it("setName routes the PII through the service (returns only the id)", async () => {
    const { controller, workersService } = make();
    const res = await controller.setName(ID, { full_name: "Asha" } as never, CTX);
    // #1318: the ops route is NOT the worker editing their résumé — it must say so, or the service
    // would count an ops write as a resume.edited_v2.
    expect(workersService.setFullName).toHaveBeenCalledWith(ID, "Asha", CTX, {
      origin: "internal_ops",
    });
    expect(res).toEqual({ worker_id: ID });
  });

  // #1804 — end to end through the REAL service: the route decides the origin, the origin decides
  // the actor. The ops route (InternalServiceGuard, no worker session) must never be attributed
  // to the worker; the worker's own route must still be.
  it.each([
    ["PUT /workers/:id/name (ops)", "ops" as const],
    ["PATCH /workers/me/name (worker)", "worker" as const],
  ])("%s emits worker.name_recorded with the %s actor", async (_route, actorType) => {
    const repo = {
      findById: vi.fn(async () => ({ id: ID, fullName: null })),
      updateFullName: vi.fn(async () => ({ id: ID })),
      updateLocation: vi.fn(async () => ({ id: ID })),
      latestResume: vi.fn(async () => undefined),
    };
    const events = { emit: vi.fn(async (_e: unknown) => undefined) };
    const service = new WorkersService(
      repo as unknown as WorkersRepository,
      { encrypt: vi.fn(() => "v1.token"), decrypt: vi.fn() } as unknown as PiiCryptoService,
      events as unknown as EventsService,
      {} as unknown as StorageService,
      {} as ServerConfig,
      { add: vi.fn(), getJob: vi.fn() } as unknown as Queue<ResumeRenderJobData>,
    );
    const controller = new WorkersController(
      repo as unknown as WorkersRepository,
      service,
      { assertWithinHourlyIpCap: vi.fn() } as unknown as IpRateLimit,
      {} as ServerConfig,
    );

    if (actorType === "ops") {
      await controller.setName(ID, { full_name: "Asha" } as never, CTX);
    } else {
      await controller.setMyName({ id: ID, sid: "sess-1" }, { full_name: "Asha" } as never, CTX);
    }

    const nameRecorded = events.emit.mock.calls
      .map((c) => c[0] as { event_name: string; actor: unknown; payload: unknown })
      .filter((e) => e.event_name === "worker.name_recorded");
    expect(nameRecorded).toHaveLength(1);
    expect(nameRecorded[0]!.actor).toEqual(
      actorType === "ops"
        ? { actor_type: "ops", actor_id: null }
        : { actor_type: "worker", actor_id: ID },
    );
    expect(nameRecorded[0]!.payload).toEqual({ worker_id: ID }); // payload unchanged
    expect(JSON.stringify(events.emit.mock.calls)).not.toMatch(/Asha|v1\.token/);
  });

  it("getMyProfileSummary takes the worker from the token and returns a PII-free summary (TD54)", async () => {
    const { controller, workersService } = make();
    const worker = { id: ID, sid: "sess-1" };
    const res = await controller.getMyProfileSummary(worker);
    // identity: the service gets the TOKEN worker id (guard-provided) — never a path/body id
    expect(workersService.getProfileSummary).toHaveBeenCalledWith(ID);
    expect(res).toEqual(PROFILE_SUMMARY);
    // the wire response never carries name/phone/hash material
    expect(JSON.stringify(res)).not.toMatch(/ciphertext|deadbeef|phone|full_?name/i);
  });

  it("getMyProfile (worker-authed) resolves the { profile, resume } bundle from the TOKEN worker id", async () => {
    const { controller, workers } = make();
    workers.latestProfile.mockResolvedValueOnce({
      id: "prof-1",
      profileStatus: "confirmed",
    } as never);
    workers.latestResume.mockResolvedValueOnce({
      id: "res-1",
      resumeText: "Asha — CNC Operator",
      version: 2,
      renderStatus: "rendered",
    } as never);
    const worker = { id: ID, sid: "sess-1" };
    const res = await controller.getMyProfile(worker);
    // Worker-self read: the repo is queried with the TOKEN id (@CurrentWorker),
    // never a path/body id — and NOT behind InternalServiceGuard. Regression guard
    // for the bug where the app's GET /workers/me/profile fell through to the
    // internal `:id/profile` route and 401'd, breaking resume generation.
    expect(workers.latestProfile).toHaveBeenCalledWith(ID);
    expect(workers.latestResume).toHaveBeenCalledWith(ID);
    // snake_case ALLOWLIST, not the raw rows — the app reads profile.id +
    // resume.id/resume_text.
    expect(res).toEqual({
      profile: { id: "prof-1", profile_status: "confirmed" },
      resume: {
        id: "res-1",
        resume_text: "Asha — CNC Operator",
        version: 2,
        render_status: "rendered",
      },
    });
  });

  it("getMyProfile NEVER leaks the embedding / raw AI drafts / private-bucket key", async () => {
    const { controller, workers } = make();
    // The rows as `select()` actually returns them. Everything below the two
    // projected fields is internal: a 768-dim vector is ~10-15KB of JSON on a
    // low-bandwidth handset, `rich_profile_draft` holds model-authored free text,
    // and `pdf_storage_key` is a private-bucket object key (the PDF is served via
    // the ADR-0032 signed-URL route instead). Behind InternalServiceGuard the ops
    // twin can return raw rows; a worker-authed route must not (§9).
    workers.latestProfile.mockResolvedValueOnce({
      id: "prof-1",
      profileStatus: "confirmed",
      embedding: [0.11, 0.22, 0.33],
      rawProfile: { employer: "Tata Motors" },
      richProfileDraft: { clarification_questions: ["which plant?"] },
    } as never);
    workers.latestResume.mockResolvedValueOnce({
      id: "res-1",
      resumeText: "…",
      version: 1,
      renderStatus: "rendered",
      resumeJson: { name: "Asha" },
      sourceProfileSnapshot: { trade: "cnc" },
      pdfStorageKey: "resumes/9f2c/v1.pdf",
    } as never);
    const wire = JSON.stringify(await controller.getMyProfile({ id: ID, sid: "sess-1" }));
    expect(wire).not.toMatch(/embedding|raw_?[Pp]rofile|rich_?[Pp]rofile/);
    expect(wire).not.toMatch(/resume_?[Jj]son|source_?[Pp]rofile|pdf_?[Ss]torage|storage_?[Kk]ey/);
    expect(wire).not.toContain("Tata Motors");
  });

  it("getMyProfile drops the '(to be confirmed)' rows a pre-fix stored résumé carries (#2378)", async () => {
    const { controller, workers } = make();
    workers.latestResume.mockResolvedValueOnce({
      id: "res-1",
      resumeText:
        "WORKER PROFILE (DRAFT)\n\nRole: Fitter\nTrade: (to be confirmed)\nMachines: (to be confirmed)",
      version: 1,
      renderStatus: "rendered",
    } as never);
    const res = await controller.getMyProfile({ id: ID, sid: "sess-1" });
    expect(res.resume?.resume_text).toBe("WORKER PROFILE (DRAFT)\n\nRole: Fitter");
  });

  it("getMyProfile returns nulls (not a 404) when the worker has no profile/resume yet", async () => {
    const { controller } = make(); // latestProfile/latestResume default to null
    const res = await controller.getMyProfile({ id: ID, sid: "sess-1" });
    expect(res).toEqual({ profile: null, resume: null });
  });

  it("setMyName takes the worker from the token (not a body/path id) and returns only { ok: true }", async () => {
    const { controller, workersService } = make();
    const worker = { id: ID, sid: "sess-1" };
    const res = await controller.setMyName(worker, { full_name: "Asha" } as never, CTX);
    // worker id comes from @CurrentWorker — never the body
    expect(workersService.setFullName).toHaveBeenCalledWith(ID, "Asha", CTX, {
      origin: "worker_self",
    });
    // response NEVER carries the name (or even the id): only { ok: true }
    expect(res).toEqual({ ok: true });
    expect(JSON.stringify(res)).not.toMatch(/Asha/i);
  });

  it("setMyName forwards an optional coarse city/state to the service (#1428)", async () => {
    const { controller, workersService } = make();
    const worker = { id: ID, sid: "sess-1" };
    const res = await controller.setMyName(
      worker,
      { full_name: "Asha", city: "Pune", state: "Maharashtra" } as never,
      CTX,
    );

    // Same route, same token-derived worker id — never a body id, for the location either.
    expect(workersService.setLocation).toHaveBeenCalledWith(
      ID,
      { city: "Pune", state: "Maharashtra" },
      CTX,
    );
    // The response shape is UNCHANGED: still only { ok: true }, and still no echo of anything.
    expect(res).toEqual({ ok: true });
    expect(JSON.stringify(res)).not.toMatch(/Pune|Maharashtra|Asha/i);
  });

  it("setMyName still handles a name-only body — the pre-#1428 request shape", async () => {
    // The shipped client sends exactly this. It must remain a working request that writes a name
    // and nothing else, so the location half is passed through as two undefineds and no-ops.
    const { controller, workersService } = make();
    const res = await controller.setMyName(
      { id: ID, sid: "s" },
      { full_name: "Asha" } as never,
      CTX,
    );
    expect(workersService.setFullName).toHaveBeenCalledWith(ID, "Asha", CTX, {
      origin: "worker_self",
    });
    expect(workersService.setLocation).toHaveBeenCalledWith(
      ID,
      { city: undefined, state: undefined },
      CTX,
    );
    expect(res).toEqual({ ok: true });
  });

  it("getMyResumeFields takes the worker from the token and returns the service projection", async () => {
    const { controller, workersService } = make();
    const worker = { id: ID, sid: "sess-1" };
    const res = await controller.getMyResumeFields(worker);
    // identity: the service gets the TOKEN worker id — never a path/body id
    expect(workersService.getResumeFields).toHaveBeenCalledWith(ID);
    expect(res).toEqual({
      full_name: "Asha",
      show_photo: true,
      night_shift_ready: false,
      has_photo: false,
    });
  });

  // ── ADR-0032: the photo routes — worker ALWAYS from the token, mint throttled ──

  it("createMyPhotoUploadUrl: token identity + the M-1 per-IP cap runs BEFORE minting", async () => {
    const { controller, workersService, ipRateLimit } = make();
    const worker = { id: ID, sid: "sess-1" };
    const res = await controller.createMyPhotoUploadUrl(worker, "1.2.3.4");
    expect(ipRateLimit.assertWithinHourlyIpCap).toHaveBeenCalledWith(
      "photo_upload_url",
      "1.2.3.4",
      20,
    );
    expect(workersService.createPhotoUploadUrl).toHaveBeenCalledWith(ID);
    expect(res.storage_path).toContain(`photos/${ID}/`);
  });

  it("createMyPhotoUploadUrl: a tripped cap propagates and the mint NEVER runs (fail-closed)", async () => {
    const { controller, workersService, ipRateLimit } = make();
    ipRateLimit.assertWithinHourlyIpCap.mockRejectedValueOnce(new Error("429"));
    await expect(
      controller.createMyPhotoUploadUrl({ id: ID, sid: "sess-1" }, "1.2.3.4"),
    ).rejects.toThrow();
    expect(workersService.createPhotoUploadUrl).not.toHaveBeenCalled();
  });

  it("confirmMyPhoto / getMyPhotoUrl / deleteMyPhoto all take the worker from the token", async () => {
    const { controller, workersService } = make();
    const worker = { id: ID, sid: "sess-1" };
    const dto = { storage_path: `photos/${ID}/9f8e7d6c-2222-4222-8222-000000000002.jpg` };

    await controller.confirmMyPhoto(worker, dto as never, CTX);
    expect(workersService.confirmPhoto).toHaveBeenCalledWith(ID, dto, CTX);

    const urlRes = await controller.getMyPhotoUrl(worker);
    expect(workersService.getPhotoUrl).toHaveBeenCalledWith(ID);
    expect(urlRes.url).toContain("signed-read");

    const delRes = await controller.deleteMyPhoto(worker, CTX);
    expect(workersService.deletePhoto).toHaveBeenCalledWith(ID, CTX);
    expect(delRes).toEqual({ worker_id: ID, has_photo: false });
  });

  it("updateMyResumePrefs takes the worker from the token and returns only { ok: true }", async () => {
    const { controller, workersService } = make();
    const worker = { id: ID, sid: "sess-1" };
    const dto = { show_photo: false, night_shift_ready: true };
    const res = await controller.updateMyResumePrefs(worker, dto as never, CTX);
    // worker id from @CurrentWorker; the dto is passed through untouched
    expect(workersService.updateResumePrefs).toHaveBeenCalledWith(ID, dto, CTX);
    expect(res).toEqual({ ok: true });
  });
});
