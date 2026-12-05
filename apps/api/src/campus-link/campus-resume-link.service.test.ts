import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import type { ServerConfig } from "@badabhai/config";
import type { JobPostingAudience } from "@badabhai/db";
import { CampusResumeLinkService } from "./campus-resume-link.service";
import {
  CampusResumeLinkUnavailableError,
  type CampusResumeLinkLookup,
} from "./campus-resume-link.client";
import type { CampusResumeContext } from "./campus-resume-link.repository";

/** #3119 item 5 — which résumé a company gets for one (worker, posting). */

const WORKER = "11111111-1111-4111-8111-111111111111";
const POSTING = "22222222-2222-4222-8222-222222222222";
const APP = "33333333-3333-4333-8333-333333333333";
const LINK = {
  url: "https://x.example/signed?token=s",
  expiresInSeconds: 600,
  contentType: "application/pdf",
};

function setup(opts: {
  enabled?: boolean;
  context?: CampusResumeContext | null;
  answer?: CampusResumeLinkLookup | Error;
}) {
  const repo = {
    contextFor: vi.fn(async () =>
      opts.context === undefined
        ? { audience: "rvm_students", campusApplicationId: APP }
        : opts.context,
    ),
  };
  const client = {
    resumeLink: vi.fn(async () => {
      const a = opts.answer ?? { kind: "link", link: LINK };
      if (a instanceof Error) throw a;
      return a;
    }),
  };
  const service = new CampusResumeLinkService(
    { CAMPUS_RESUME_LINK_ENABLED: opts.enabled ?? true } as ServerConfig,
    repo as never,
    client as never,
  );
  return { service, repo, client };
}

const audience = (a: string) => ({ audience: a as JobPostingAudience, campusApplicationId: APP });

describe("CampusResumeLinkService.sourceFor", () => {
  it("switch off: today's BadaBhai résumé, nothing read, Campus never called", async () => {
    const t = setup({ enabled: false });
    expect(await t.service.sourceFor(WORKER, POSTING)).toEqual({ kind: "badabhai" });
    expect(t.repo.contextFor).not.toHaveBeenCalled();
    expect(t.client.resumeLink).not.toHaveBeenCalled();
  });

  it("no posting context (a search disclosure): BadaBhai résumé", async () => {
    const t = setup({});
    expect(await t.service.sourceFor(WORKER, null)).toEqual({ kind: "badabhai" });
    expect(t.repo.contextFor).not.toHaveBeenCalled();
  });

  it.each(["badabhai_workers", "both"])("a %s job keeps the BadaBhai résumé", async (a) => {
    const t = setup({ context: audience(a) });
    expect(await t.service.sourceFor(WORKER, POSTING)).toEqual({ kind: "badabhai" });
    expect(t.client.resumeLink).not.toHaveBeenCalled();
  });

  it("an unknown posting keeps today's path (which refuses it on its own)", async () => {
    const t = setup({ context: null });
    expect(await t.service.sourceFor(WORKER, POSTING)).toEqual({ kind: "badabhai" });
  });

  it("a Campus-only job: Campus's link to his own résumé, asked by his Campus application id", async () => {
    const t = setup({});
    expect(await t.service.sourceFor(WORKER, POSTING)).toEqual({ kind: "campus_link", link: LINK });
    expect(t.repo.contextFor).toHaveBeenCalledWith(WORKER, POSTING);
    expect(t.client.resumeLink).toHaveBeenCalledWith(APP, POSTING);
  });

  it("a Campus-only job he has no live Campus application on: not available, Campus not asked", async () => {
    const t = setup({ context: { audience: "rvm_students", campusApplicationId: null } });
    expect(await t.service.sourceFor(WORKER, POSTING)).toEqual({
      kind: "campus_not_available",
      retryable: false,
    });
    expect(t.client.resumeLink).not.toHaveBeenCalled();
  });

  it("Campus refuses: not available, not retryable", async () => {
    const t = setup({ answer: { kind: "refused" } });
    expect(await t.service.sourceFor(WORKER, POSTING)).toEqual({
      kind: "campus_not_available",
      retryable: false,
    });
  });

  it("Campus down or misconfigured: not available, retryable", async () => {
    for (const failure of [
      "timeout",
      "network",
      "http_status",
      "contract",
      "not_configured",
    ] as const) {
      const t = setup({ answer: new CampusResumeLinkUnavailableError(failure) });
      expect(await t.service.sourceFor(WORKER, POSTING)).toEqual({
        kind: "campus_not_available",
        retryable: true,
      });
    }
  });

  it("any other error is not swallowed", async () => {
    const t = setup({ answer: new Error("db down") });
    await expect(t.service.sourceFor(WORKER, POSTING)).rejects.toThrow("db down");
  });
});
