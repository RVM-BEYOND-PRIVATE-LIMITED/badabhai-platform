import "reflect-metadata";
import type { AddressInfo } from "node:net";
import { type INestApplication, Module } from "@nestjs/common";
import { NestFactory, Reflector } from "@nestjs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConsentGuard } from "../auth/consent.guard";
import { SessionService } from "../auth/session.service";
import { WorkerAuthGuard } from "../auth/worker-auth.guard";
import { AllExceptionsFilter } from "../common/filters/all-exceptions.filter";
import { SERVER_CONFIG } from "../config/config.module";
import { ConsentRepository } from "../consent/consent.repository";
import { WorkersRepository } from "../workers/workers.repository";
import { OnlineInterviewsService } from "./online-interviews.service";
import { WorkerOnlineInterviewsController } from "./worker-online-interviews.controller";

/**
 * #3231 — GET /worker/applications/:applicationId/online-interview over real HTTP: the real
 * controller, real WorkerAuthGuard + ConsentGuard (stubbed session/consent/worker probes) and
 * the real OnlineInterviewsService over a fake repository and rollout. Every id is a made-up
 * fixture; the only e-mail-like values are fakes.
 */
const WORKER_A = "11111111-1111-4111-8111-111111111111";
const WORKER_B = "22222222-2222-4222-8222-222222222222";
const APPLICATION = "33333333-3333-4333-8333-333333333333";
const TENANT = "55555555-5555-4555-8555-555555555555";
const POSTING = "66666666-6666-4666-8666-666666666666";
const AT = new Date("2026-12-20T06:00:00.000Z");

function row(over: Record<string, unknown> = {}) {
  return {
    id: "int-1",
    applicationId: APPLICATION,
    jobPostingId: POSTING,
    payerId: TENANT,
    workerId: WORKER_A,
    status: "scheduled",
    interviewAt: AT,
    durationMinutes: 45,
    meetingUrl: "https://meet.google.com/abc",
    meetSpaceName: "spaces/abc",
    scheduledBy: "company",
    scheduledById: TENANT,
    recordingStatus: "not_started",
    recordingUrl: null,
    ...over,
  };
}

async function listen(app: INestApplication): Promise<string> {
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.listen(0, "127.0.0.1");
  const { port } = app.getHttpServer().address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

describe("GET /worker/applications/:applicationId/online-interview (#3231)", () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function boot(
    opts: {
      mode?: "off" | "pilot" | "on";
      ownerEnabled?: boolean;
      interview?: Record<string, unknown> | null;
      applicationOwner?: string;
      consentRevoked?: boolean;
      tenancyNull?: boolean;
    } = {},
  ) {
    const repo = {
      findOwnedApplicationPayerId: vi.fn(async (applicationId: string, workerId: string) =>
        applicationId === APPLICATION && workerId === (opts.applicationOwner ?? WORKER_A)
          ? TENANT
          : null,
      ),
      findByApplication: vi.fn(async () =>
        opts.interview === null ? undefined : row(opts.interview ?? {}),
      ),
    };
    const rollout = {
      isLiveForServiceCaller: vi.fn(() => (opts.mode ?? "pilot") !== "off"),
      isEnabledFor: vi.fn(async () => opts.ownerEnabled ?? true),
    };
    const tenancy = {
      resolveReadOnly: vi.fn(async () =>
        opts.tenancyNull ? null : { actorPayerId: TENANT, tenantKey: TENANT },
      ),
    };
    const service = new OnlineInterviewsService(
      repo as never,
      rollout as never,
      tenancy as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const session = {
      validate: vi.fn(async (token: string) => {
        const workerId = token === "token-a" ? WORKER_A : token === "token-b" ? WORKER_B : null;
        if (!workerId) return null;
        return {
          workerId,
          sid: `sid-${workerId.slice(0, 8)}`,
          remainingSeconds: 30 * 86400,
          createdAtMs: Date.now(),
        };
      }),
      touchSession: vi.fn(async () => true),
      sessionsRevokedAtMs: vi.fn(async () => null),
      sessionsRevokedAtMsStrict: vi.fn(async () => null),
      mint: vi.fn(),
    };
    const consents = {
      findLatestByWorker: vi.fn(async () => ({
        id: "c-1",
        workerId: WORKER_A,
        revokedAt: opts.consentRevoked ? new Date() : null,
      })),
    };
    const workers = {
      findSelfView: vi.fn(async () => ({ status: "active", deletionScheduledAt: null })),
    };

    Reflect.defineMetadata(
      "design:paramtypes",
      [SessionService, Object, ConsentRepository, WorkersRepository],
      WorkerAuthGuard,
    );
    Reflect.defineMetadata("design:paramtypes", [ConsentRepository, Reflector], ConsentGuard);
    Reflect.defineMetadata(
      "design:paramtypes",
      [OnlineInterviewsService],
      WorkerOnlineInterviewsController,
    );

    @Module({
      controllers: [WorkerOnlineInterviewsController],
      providers: [
        { provide: SERVER_CONFIG, useValue: { SESSION_TTL_DAYS: 30 } },
        { provide: SessionService, useValue: session },
        { provide: ConsentRepository, useValue: consents },
        { provide: WorkersRepository, useValue: workers },
        { provide: OnlineInterviewsService, useValue: service },
      ],
    })
    class HarnessModule {}

    app = await NestFactory.create(HarnessModule, { logger: false });
    const base = await listen(app);
    return { base, repo, rollout, tenancy };
  }

  const get = (base: string, token: string | null, applicationId = APPLICATION) =>
    fetch(`${base}/worker/applications/${applicationId}/online-interview`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

  it("the signed-in worker's own application with an interview: 200, no scheduled_by, no-store", async () => {
    const { base, repo } = await boot({
      interview: { recordingStatus: "available", recordingUrl: "https://drive.example/rec" },
    });
    const res = await get(base, "token-a");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      interview: {
        id: "int-1",
        status: "scheduled",
        interview_at: AT.toISOString(),
        duration_minutes: 45,
        meeting_url: "https://meet.google.com/abc",
        recording_status: "available",
        recording_url: "https://drive.example/rec",
      },
    });
    expect(repo.findOwnedApplicationPayerId).toHaveBeenCalledWith(APPLICATION, WORKER_A);
    expect(repo.findByApplication).toHaveBeenCalledWith(APPLICATION);
  });

  it("the worker id is the session identity, never a query value", async () => {
    const { base, repo } = await boot();
    const res = await fetch(
      `${base}/worker/applications/${APPLICATION}/online-interview?worker_id=${WORKER_B}`,
      { headers: { authorization: "Bearer token-a" } },
    );
    expect(res.status).toBe(200);
    expect(repo.findOwnedApplicationPayerId).toHaveBeenCalledWith(APPLICATION, WORKER_A);
  });

  it("the signed-in worker's own application without an interview: 200 { interview: null }", async () => {
    const { base, repo } = await boot({ interview: null });
    const res = await get(base, "token-a");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ interview: null });
    expect(repo.findByApplication).toHaveBeenCalledWith(APPLICATION);
  });

  it("someone else's application: neutral 404 and the interview is never read", async () => {
    const { base, repo } = await boot();
    const res = await get(base, "token-b");
    expect(res.status).toBe(404);
    const body = await res.text();
    expect(body).not.toContain("meet.google.com");
    expect(repo.findByApplication).not.toHaveBeenCalled();
  });

  it("switch off: neutral 404 before any read", async () => {
    const { base, repo, rollout } = await boot({ mode: "off" });
    const res = await get(base, "token-a");
    expect(res.status).toBe(404);
    expect(rollout.isLiveForServiceCaller).toHaveBeenCalledWith("online_interviews");
    expect(repo.findOwnedApplicationPayerId).not.toHaveBeenCalled();
    expect(repo.findByApplication).not.toHaveBeenCalled();
  });

  it("pilot company not on the list: neutral 404 and the interview is never read", async () => {
    const { base, repo } = await boot({ ownerEnabled: false });
    const res = await get(base, "token-a");
    expect(res.status).toBe(404);
    expect(repo.findByApplication).not.toHaveBeenCalled();
  });

  it("unresolved tenancy: neutral 404 and the interview is never read", async () => {
    const { base, repo } = await boot({ tenancyNull: true });
    const res = await get(base, "token-a");
    expect(res.status).toBe(404);
    expect(repo.findByApplication).not.toHaveBeenCalled();
  });

  it("malformed application id is 400 and no session is 401", async () => {
    const { base, repo } = await boot();
    expect((await get(base, "token-a", "not-a-uuid")).status).toBe(400);
    expect((await get(base, null)).status).toBe(401);
    expect(repo.findOwnedApplicationPayerId).not.toHaveBeenCalled();
  });

  it("a revoked consent is 403 and the service is never called", async () => {
    const { base, repo } = await boot({ consentRevoked: true });
    expect((await get(base, "token-a")).status).toBe(403);
    expect(repo.findOwnedApplicationPayerId).not.toHaveBeenCalled();
  });
});
