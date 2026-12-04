import { NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import {
  AcceptStudentMoveConsentSchema,
  StudentMoveConsentStateQuerySchema,
} from "./student-move-consent.controller";
import {
  consentPathOf,
  CURRENT_CAMPUS_CANDIDATE_CONSENT_VERSION,
  CURRENT_STUDENT_MOVE_CONSENT_VERSION,
  type LiveMoveConsent,
  type StudentMoveConsentRepository,
} from "./student-move-consent";
import { StudentMoveConsentService } from "./student-move-consent.service";

/**
 * #3125 — the student's own move consent: the switch, Agree (who, when, which text), "Not now"
 * (nothing), withdraw, and a missing table. The table and the import's read of it run against
 * Postgres in `campus-link/institute-tag-rules.db.test.ts`.
 */

const W = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const AT = new Date("2026-12-04T05:00:00.000Z");

function harness(opts: {
  on?: boolean;
  candidateOn?: boolean;
  live?: LiveMoveConsent | null;
  linkedAt?: Date | null;
}) {
  let live = opts.live ?? null;
  const repo = {
    live: vi.fn(async () => live),
    linkedAt: vi.fn(async () => opts.linkedAt ?? null),
    record: vi.fn(async (input: { textVersion: string }) => {
      live = { id: "c-1", textVersion: input.textVersion, acceptedAt: AT };
      return live;
    }),
    withdraw: vi.fn(async () => (live ? 1 : 0)),
  };
  const pii = { hashIp: vi.fn((ip: string) => `iphash:${ip}`) };
  const service = new StudentMoveConsentService(
    repo as unknown as StudentMoveConsentRepository,
    pii as never,
    {
      STUDENT_MOVE_CONSENT_ENABLED: opts.on ?? true,
      CAMPUS_CANDIDATE_MOVE_ENABLED: opts.candidateOn ?? false,
    },
  );
  return { service, repo, pii };
}

describe("StudentMoveConsentService (#3125)", () => {
  it("off (or no config at all): every call is a 404 and nothing is read", async () => {
    const { service, repo } = harness({ on: false });
    await expect(service.state(W)).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.accept(W, CURRENT_STUDENT_MOVE_CONSENT_VERSION, "1.2.3.4", "ua"),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.withdraw(W)).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.live).not.toHaveBeenCalled();
    const bare = new StudentMoveConsentService(repo as never, {} as never);
    await expect(bare.state(W)).rejects.toBeInstanceOf(NotFoundException);
  });

  it("state: the current text version, no consent yet, not linked", async () => {
    const { service } = harness({});
    expect(await service.state(W)).toEqual({
      text_version: CURRENT_STUDENT_MOVE_CONSENT_VERSION,
      consent: null,
      linked_at: null,
    });
  });

  it("Agree records who, when and which text (with the hashed IP); a repeat is not a second row", async () => {
    const { service, repo } = harness({});
    const first = await service.accept(W, CURRENT_STUDENT_MOVE_CONSENT_VERSION, "1.2.3.4", "ua/1");
    expect(first).toEqual({
      text_version: CURRENT_STUDENT_MOVE_CONSENT_VERSION,
      accepted_at: AT.toISOString(),
      created: true,
    });
    expect(repo.record).toHaveBeenCalledWith({
      workerId: W,
      textVersion: CURRENT_STUDENT_MOVE_CONSENT_VERSION,
      ipHash: "iphash:1.2.3.4",
      userAgent: "ua/1",
    });
    const again = await service.accept(
      W,
      CURRENT_STUDENT_MOVE_CONSENT_VERSION,
      undefined,
      undefined,
    );
    expect(again.created).toBe(false);
    expect(repo.record).toHaveBeenCalledTimes(1);
  });

  it("state after a link: his consent and when his Campus record was linked", async () => {
    const linkedAt = new Date("2026-12-05T10:00:00.000Z");
    const { service } = harness({
      live: { id: "c-1", textVersion: CURRENT_STUDENT_MOVE_CONSENT_VERSION, acceptedAt: AT },
      linkedAt,
    });
    expect(await service.state(W)).toEqual({
      text_version: CURRENT_STUDENT_MOVE_CONSENT_VERSION,
      consent: {
        text_version: CURRENT_STUDENT_MOVE_CONSENT_VERSION,
        accepted_at: AT.toISOString(),
      },
      linked_at: linkedAt.toISOString(),
    });
  });

  it("withdraw says whether anything was live", async () => {
    expect(await harness({}).service.withdraw(W)).toEqual({ withdrawn: false });
    const live = { id: "c-1", textVersion: CURRENT_STUDENT_MOVE_CONSENT_VERSION, acceptedAt: AT };
    expect(await harness({ live }).service.withdraw(W)).toEqual({ withdrawn: true });
  });

  it("on before the migration: 503, never a 500", async () => {
    const { service, repo } = harness({});
    repo.live.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "42P01" }));
    await expect(service.state(W)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it("the body accepts only the current text version, and nothing else", () => {
    const ok = { text_version: CURRENT_STUDENT_MOVE_CONSENT_VERSION };
    expect(AcceptStudentMoveConsentSchema.safeParse(ok).success).toBe(true);
    expect(
      AcceptStudentMoveConsentSchema.safeParse({ text_version: "student_move_v0" }).success,
    ).toBe(false);
    expect(AcceptStudentMoveConsentSchema.safeParse({ ...ok, worker_id: W }).success).toBe(false);
    expect(AcceptStudentMoveConsentSchema.safeParse({}).success).toBe(false);
  });
});

describe("StudentMoveConsentService — outside Campus candidates (#3127)", () => {
  const CAND = CURRENT_CAMPUS_CANDIDATE_CONSENT_VERSION;

  it("each text names its path, and the two never mix", () => {
    expect(consentPathOf(CURRENT_STUDENT_MOVE_CONSENT_VERSION)).toBe("rvm_student");
    expect(consentPathOf(CAND)).toBe("campus_candidate");
    expect(consentPathOf("student_move_v0")).toBeNull();
  });

  it("candidate switch off (the default): the candidate path is a 404, the RVM path is not", async () => {
    const { service, repo } = harness({});
    await expect(service.state(W, "campus_candidate")).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.accept(W, CAND, "1.2.3.4", "ua")).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(repo.live).not.toHaveBeenCalled();
    expect((await service.state(W)).text_version).toBe(CURRENT_STUDENT_MOVE_CONSENT_VERSION);
    expect(repo.live).toHaveBeenCalledWith(W, "rvm_student");
  });

  it("candidate switch on, main switch off: still a 404", async () => {
    const { service } = harness({ on: false, candidateOn: true });
    await expect(service.state(W, "campus_candidate")).rejects.toBeInstanceOf(NotFoundException);
  });

  it("on: the candidate screen gets its own text and reads only its own consent", async () => {
    const { service, repo } = harness({ candidateOn: true });
    expect(await service.state(W, "campus_candidate")).toEqual({
      text_version: CAND,
      consent: null,
      linked_at: null,
    });
    expect(repo.live).toHaveBeenCalledWith(W, "campus_candidate");
  });

  it("on: Agree with the candidate text records that text", async () => {
    const { service, repo } = harness({ candidateOn: true });
    const out = await service.accept(W, CAND, "1.2.3.4", "ua/1");
    expect(out).toEqual({ text_version: CAND, accepted_at: AT.toISOString(), created: true });
    expect(repo.live).toHaveBeenCalledWith(W, "campus_candidate");
    expect(repo.record).toHaveBeenCalledWith(expect.objectContaining({ textVersion: CAND }));
  });

  it("the body takes either current text; the query takes either path and nothing else", () => {
    expect(AcceptStudentMoveConsentSchema.safeParse({ text_version: CAND }).success).toBe(true);
    expect(StudentMoveConsentStateQuerySchema.parse({})).toEqual({ for: "rvm_student" });
    expect(StudentMoveConsentStateQuerySchema.parse({ for: "campus_candidate" })).toEqual({
      for: "campus_candidate",
    });
    expect(StudentMoveConsentStateQuerySchema.safeParse({ for: "agency" }).success).toBe(false);
    expect(
      StudentMoveConsentStateQuerySchema.safeParse({ for: "rvm_student", x: "1" }).success,
    ).toBe(false);
  });
});
