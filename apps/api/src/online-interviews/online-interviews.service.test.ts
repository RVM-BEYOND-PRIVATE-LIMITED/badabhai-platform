import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { ConflictException, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { OnlineInterviewsService, toView, toWorkerView } from "./online-interviews.service";
import {
  composeCompanyInterviewEmail,
  composeStudentInterviewEmail,
} from "./online-interviews.mailer";
import { normalizeEmail } from "./student-email";

/**
 * #3227 — online interviews for Campus students: the rules of the port (owner rulings 2026-12-14).
 * Every value is a FAKE fixture; the "cipher" is a reversible tag.
 */
const ACTOR = "aaaaaaaa-0000-4000-8000-000000000001";
const TENANT = "bbbbbbbb-0000-4000-8000-000000000002";
const POSTING = "cccccccc-0000-4000-8000-000000000003";
const WORKER = "dddddddd-0000-4000-8000-000000000004";
const APPLICATION = "eeeeeeee-0000-4000-8000-000000000005";
const ADMIN = "ffffffff-0000-4000-8000-000000000006";
const CTX = { correlationId: "99999999-0000-4000-8000-000000000009", requestId: "req-1" };
const AT = new Date("2026-12-20T06:00:00.000Z");

function row(over: Record<string, unknown> = {}) {
  return {
    id: "int-1",
    applicationId: APPLICATION,
    jobPostingId: POSTING,
    payerId: TENANT,
    workerId: WORKER,
    status: "scheduled",
    interviewAt: AT,
    durationMinutes: 45,
    meetingUrl: "https://meet.google.com/abc",
    meetSpaceName: "spaces/abc",
    scheduledBy: "company",
    scheduledById: ACTOR,
    recordingStatus: "not_started",
    recordingUrl: null,
    ...over,
  };
}

function make(
  opts: {
    mode?: "off" | "pilot" | "on";
    enabled?: boolean;
    student?: boolean;
    email?: boolean;
    configured?: boolean;
    space?: boolean;
    existing?: Record<string, unknown> | null;
    ownerApplication?: boolean;
    tenancyScope?: boolean;
  } = {},
) {
  const tx = { tx: true };
  const repo = {
    withTransaction: vi.fn(async (work: (t: unknown) => Promise<unknown>) => work(tx)),
    findOwnedPosting: vi.fn(async () => ({ id: POSTING, payerId: TENANT, title: "CNC Operator" })),
    findPosting: vi.fn(async () => ({ id: POSTING, payerId: TENANT, title: "CNC Operator" })),
    findApplicationId: vi.fn(async () => APPLICATION as string | null),
    findOwnedApplicationPayerId: vi.fn(async () =>
      opts.ownerApplication === false ? null : (TENANT as string | null),
    ),
    isActiveCampusStudent: vi.fn(async () => opts.student ?? true),
    studentEmail: vi.fn(async () =>
      opts.email === false ? undefined : { emailEnc: "enc(student@fake.test)" },
    ),
    findByApplication: vi.fn(async () => (opts.existing ? row(opts.existing) : undefined)),
    upsertInterview: vi.fn(async (_tx: unknown, v: Record<string, unknown>) => row({ ...v })),
    cancel: vi.fn(async () => row({ status: "cancelled", cancelledAt: new Date() })),
    upsertStudentEmail: vi.fn(async () => true),
    pollable: vi.fn(async () => [] as unknown[]),
    moveRecording: vi.fn(async (..._a: unknown[]) => true),
  };
  const mode = opts.mode ?? "pilot";
  const rollout = {
    isEnabledFor: vi.fn(async () => opts.enabled ?? true),
    isLiveForServiceCaller: vi.fn(() => mode !== "off"),
  };
  const tenancy = {
    resolve: vi.fn(async () => ({ actorPayerId: ACTOR, tenantKey: TENANT })),
    resolveReadOnly: vi.fn(async () =>
      opts.tenancyScope === false ? null : { actorPayerId: ACTOR, tenantKey: TENANT },
    ),
  };
  const payers = {
    findById: vi.fn(async () => ({
      orgNameEnc: "enc(Fake Industries)",
      emailEnc: "enc(hr@fake.test)",
    })),
  };
  const pii = {
    encrypt: (v: string) => `enc(${v})`,
    decrypt: (v: string) => v.replace(/^enc\((.*)\)$/s, "$1"),
    hmac: (v: string) => `h(${v})`,
  };
  const events = { emit: vi.fn(async (_e: unknown) => undefined) };
  const meet = {
    configured: opts.configured ?? true,
    organizerEmail: "interviews@fake-domain.test",
    createSpace: vi.fn(async () =>
      opts.space === false
        ? null
        : { name: "spaces/new", meetingUri: "https://meet.google.com/new", meetingCode: "new" },
    ),
    addMember: vi.fn(async (..._a: unknown[]) => true),
    listConferenceRecords: vi.fn(async () => [] as unknown[]),
    listRecordings: vi.fn(async () => [] as unknown[]),
  };
  const calendar = {
    upsert: vi.fn(async (..._a: unknown[]) => true),
    cancel: vi.fn(async (..._a: unknown[]) => true),
  };
  const mailer = {
    sendToStudent: vi.fn(async (..._a: unknown[]) => true),
    sendToCompany: vi.fn(async (..._a: unknown[]) => true),
  };
  const service = new OnlineInterviewsService(
    repo as never,
    rollout as never,
    tenancy as never,
    payers as never,
    pii as never,
    events as never,
    meet as never,
    calendar as never,
    mailer as never,
  );
  return { service, repo, rollout, meet, calendar, mailer, events, tx };
}

const company = { kind: "company" as const, actorPayerId: ACTOR };
const input = { postingId: POSTING, workerId: WORKER, interviewAt: AT };
const emitted = (events: { emit: { mock: { calls: unknown[][] } } }) =>
  events.emit.mock.calls.map(
    (c) => c[0] as { event_name: string; payload: Record<string, unknown>; actor: unknown },
  );

describe("scheduling (company)", () => {
  it("a Campus student with an email: a new Meet space, members added, the row + event, then both emails", async () => {
    const t = make();
    const view = await t.service.schedule(company, input, CTX);
    expect(t.meet.createSpace).toHaveBeenCalledTimes(1);
    expect(t.meet.addMember.mock.calls.map((c) => c[1])).toEqual([
      "interviews@fake-domain.test",
      "student@fake.test",
      "hr@fake.test",
    ]);
    expect(t.repo.upsertInterview).toHaveBeenCalledWith(
      t.tx,
      expect.objectContaining({
        applicationId: APPLICATION,
        payerId: TENANT,
        meetingUrl: "https://meet.google.com/new",
        meetSpaceName: "spaces/new",
        scheduledBy: "company",
        scheduledById: ACTOR,
        durationMinutes: 45,
      }),
    );
    const [event] = emitted(t.events);
    expect(event).toMatchObject({
      event_name: "online_interview.scheduled",
      actor: { actor_type: "payer", actor_id: ACTOR },
      payload: {
        is_reschedule: false,
        has_meet_link: true,
        scheduled_by: "company",
        payer_id: TENANT,
      },
    });
    // Faceless: no link, no email on the spine.
    expect(JSON.stringify(event)).not.toMatch(/meet\.google|@fake/);
    expect(t.mailer.sendToStudent).toHaveBeenCalledWith(
      "student@fake.test",
      expect.objectContaining({ kind: "scheduled", companyName: "Fake Industries" }),
      "int-1",
    );
    expect(t.mailer.sendToCompany).toHaveBeenCalledWith(
      "hr@fake.test",
      expect.objectContaining({ kind: "scheduled" }),
      "int-1",
    );
    expect(view.meeting_url).toBe("https://meet.google.com/new");
  });

  it("a reschedule keeps the space (no new one) and says rescheduled", async () => {
    const t = make({ existing: {} });
    await t.service.schedule(company, input, CTX);
    expect(t.meet.createSpace).not.toHaveBeenCalled();
    expect(emitted(t.events)[0]!.payload.is_reschedule).toBe(true);
    expect(t.mailer.sendToStudent.mock.calls[0]![1]).toMatchObject({ kind: "rescheduled" });
  });

  it("not a Campus student: 409, before Google is called or anything written", async () => {
    const t = make({ student: false });
    await expect(t.service.schedule(company, input, CTX)).rejects.toMatchObject({
      response: { code: "ONLINE_INTERVIEW_NOT_CAMPUS_STUDENT" },
    });
    expect(t.meet.createSpace).not.toHaveBeenCalled();
    expect(t.repo.upsertInterview).not.toHaveBeenCalled();
  });

  it("no email for the student: 409 ONLINE_INTERVIEW_NO_STUDENT_EMAIL", async () => {
    const t = make({ email: false });
    await expect(t.service.schedule(company, input, CTX)).rejects.toBeInstanceOf(ConflictException);
    expect(t.meet.createSpace).not.toHaveBeenCalled();
  });

  it("FAIL CLOSED on Google: no settings, or no space, is a 503 and nothing is saved or sent", async () => {
    for (const opts of [{ configured: false }, { space: false }]) {
      const t = make(opts);
      await expect(t.service.schedule(company, input, CTX)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(t.repo.upsertInterview).not.toHaveBeenCalled();
      expect(t.mailer.sendToStudent).not.toHaveBeenCalled();
    }
  });

  it("switch off for the company, another company's posting, or no application: the same 404", async () => {
    const off = make({ enabled: false });
    await expect(off.service.schedule(company, input, CTX)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(off.repo.findOwnedPosting).not.toHaveBeenCalled();

    const notOwned = make();
    notOwned.repo.findOwnedPosting.mockResolvedValueOnce(null as never);
    await expect(notOwned.service.schedule(company, input, CTX)).rejects.toBeInstanceOf(
      NotFoundException,
    );

    const noApp = make();
    noApp.repo.findApplicationId.mockResolvedValueOnce(null);
    await expect(noApp.service.schedule(company, input, CTX)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("a failed email never fails the interview", async () => {
    const t = make();
    t.mailer.sendToStudent.mockResolvedValueOnce(false);
    await expect(t.service.schedule(company, input, CTX)).resolves.toMatchObject({
      status: "scheduled",
    });
  });
});

describe("scheduling (admin)", () => {
  const admin = { kind: "admin" as const, adminId: ADMIN };

  it("any company's posting, following the OWNER's place on the switch", async () => {
    const t = make();
    await t.service.schedule(admin, input, CTX);
    expect(t.repo.findPosting).toHaveBeenCalledWith(POSTING);
    expect(t.rollout.isEnabledFor).toHaveBeenCalledWith("online_interviews", TENANT);
    expect(emitted(t.events)[0]).toMatchObject({
      actor: { actor_type: "admin", actor_id: ADMIN },
      payload: { scheduled_by: "admin" },
    });
  });

  it("the switch off everywhere: 404 before any read", async () => {
    const t = make({ mode: "off" });
    await expect(t.service.schedule(admin, input, CTX)).rejects.toBeInstanceOf(NotFoundException);
    expect(t.repo.findPosting).not.toHaveBeenCalled();
  });
});

describe("cancelling", () => {
  it("cancels, records online_interview.cancelled, removes the calendar event and tells both", async () => {
    const t = make();
    const view = await t.service.cancel(company, POSTING, WORKER, CTX);
    expect(view.status).toBe("cancelled");
    expect(view.meeting_url).toBeNull();
    expect(emitted(t.events)[0]).toMatchObject({
      event_name: "online_interview.cancelled",
      payload: { cancelled_by: "company" },
    });
    expect(t.calendar.cancel).toHaveBeenCalledWith("int-1");
    expect(t.mailer.sendToStudent.mock.calls[0]![1]).toMatchObject({ kind: "cancelled" });
  });

  it("nothing to cancel: 404 and no event", async () => {
    const t = make();
    t.repo.cancel.mockResolvedValueOnce(null as never);
    await expect(t.service.cancel(company, POSTING, WORKER, CTX)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(t.events.emit).not.toHaveBeenCalled();
  });
});

describe("the student's email (ADR-0073)", () => {
  it("stores it encrypted + hashed, with worker.institute_email_recorded and never the address", async () => {
    const t = make();
    await t.service.recordStudentEmail(WORKER, "  Student@Fake.TEST ", "campus_application", CTX);
    expect(t.repo.upsertStudentEmail).toHaveBeenCalledWith(t.tx, {
      workerId: WORKER,
      emailEnc: "enc(student@fake.test)",
      emailHash: "h(student@fake.test)",
      source: "campus_application",
    });
    const [event] = emitted(t.events);
    expect(event).toMatchObject({
      event_name: "worker.institute_email_recorded",
      payload: { worker_id: WORKER, source: "campus_application" },
    });
    expect(JSON.stringify(event)).not.toContain("@");
  });

  it("switch off everywhere, or not an email: nothing stored", async () => {
    const off = make({ mode: "off" });
    await off.service.recordStudentEmail(WORKER, "a@b.co", "student_import", CTX);
    expect(off.repo.upsertStudentEmail).not.toHaveBeenCalled();
    const bad = make();
    await bad.service.recordStudentEmail(WORKER, "not an email", "student_import", CTX);
    expect(bad.repo.upsertStudentEmail).not.toHaveBeenCalled();
  });

  it("unchanged address: no event; a write failure never throws", async () => {
    const t = make();
    t.repo.upsertStudentEmail.mockResolvedValueOnce(false);
    await t.service.recordStudentEmail(WORKER, "a@b.co", "student_import", CTX);
    expect(t.events.emit).not.toHaveBeenCalled();
    t.repo.withTransaction.mockRejectedValueOnce(new Error("db down"));
    await expect(
      t.service.recordStudentEmail(WORKER, "a@b.co", "student_import", CTX),
    ).resolves.toBeUndefined();
  });

  it("normalizeEmail is strict", () => {
    expect(normalizeEmail(" A@B.Co ")).toBe("a@b.co");
    for (const bad of [null, undefined, "", "a@b", "a b@c.d", "@c.d", "x".repeat(250) + "@c.de"]) {
      expect(normalizeEmail(bad)).toBeNull();
    }
  });
});

describe("the recording sweep (the Campus state machine)", () => {
  const NOW = new Date("2026-12-20T08:00:00.000Z");
  const due = (over: Record<string, unknown> = {}) => ({
    id: "int-1",
    applicationId: APPLICATION,
    payerId: TENANT,
    interviewAt: AT,
    recordingStatus: "not_started",
    meetSpaceName: "spaces/abc",
    ...over,
  });

  it("switch off: skipped, Google never asked", async () => {
    const t = make({ mode: "off" });
    expect(await t.service.sweepRecordings(10, NOW)).toEqual({
      skipped: true,
      considered: 0,
      moved: 0,
      errors: 0,
    });
    expect(t.repo.pollable).not.toHaveBeenCalled();
  });

  it("a live conference → live; an ended one without a file → processing; a file → available + recording_ready once", async () => {
    const t = make();
    t.repo.pollable.mockResolvedValue([due()]);
    t.meet.listConferenceRecords.mockResolvedValueOnce([
      { name: "conferenceRecords/c1", startTime: "2026-12-20T06:01:00Z" },
    ]);
    await t.service.sweepRecordings(10, NOW);
    expect(t.repo.moveRecording.mock.calls[0]![3]).toMatchObject({
      recordingStatus: "live",
      conferenceRecordName: "conferenceRecords/c1",
    });

    t.repo.pollable.mockResolvedValue([due({ recordingStatus: "live" })]);
    t.meet.listConferenceRecords.mockResolvedValueOnce([
      {
        name: "conferenceRecords/c1",
        startTime: "2026-12-20T06:01:00Z",
        endTime: "2026-12-20T06:40:00Z",
      },
    ]);
    t.meet.listRecordings.mockResolvedValueOnce([]);
    await t.service.sweepRecordings(10, NOW);
    expect(t.repo.moveRecording.mock.calls[1]![3]).toMatchObject({ recordingStatus: "processing" });

    t.repo.pollable.mockResolvedValue([due({ recordingStatus: "processing" })]);
    t.meet.listConferenceRecords.mockResolvedValueOnce([
      { name: "conferenceRecords/c1", endTime: "2026-12-20T06:40:00Z" },
    ]);
    t.meet.listRecordings.mockResolvedValueOnce([
      { name: "r1", driveDestination: { file: "f1", exportUri: "https://drive.google.com/x" } },
    ]);
    const result = await t.service.sweepRecordings(10, NOW);
    expect(t.repo.moveRecording.mock.calls[2]![3]).toMatchObject({
      recordingStatus: "available",
      recordingDriveFile: "f1",
      recordingUrl: "https://drive.google.com/x",
    });
    expect(emitted(t.events).map((e) => e.event_name)).toEqual([
      "online_interview.recording_ready",
    ]);
    expect(result.moved).toBe(1);
  });

  it("nobody joined a day later → not_recorded; a Google failure counts as an error", async () => {
    const t = make();
    t.repo.pollable.mockResolvedValue([due({ interviewAt: new Date("2026-12-18T06:00:00Z") })]);
    await t.service.sweepRecordings(10, NOW);
    expect(t.repo.moveRecording.mock.calls[0]![3]).toEqual({ recordingStatus: "not_recorded" });
    t.meet.listConferenceRecords.mockResolvedValueOnce(null as never);
    expect((await t.service.sweepRecordings(10, NOW)).errors).toBe(1);
  });
});

describe("worker read (#3231)", () => {
  it("own application with an interview: the view has no scheduled_by and emits nothing", async () => {
    const t = make({
      existing: { recordingStatus: "available", recordingUrl: "https://drive/x" },
    });
    const view = await t.service.getForWorker(WORKER, APPLICATION);
    expect(view).toEqual({
      id: "int-1",
      status: "scheduled",
      interview_at: AT.toISOString(),
      duration_minutes: 45,
      meeting_url: "https://meet.google.com/abc",
      recording_status: "available",
      recording_url: "https://drive/x",
    });
    expect(view).not.toHaveProperty("scheduled_by");
    expect(t.repo.findOwnedApplicationPayerId).toHaveBeenCalledWith(APPLICATION, WORKER);
    expect(t.rollout.isLiveForServiceCaller).toHaveBeenCalledWith("online_interviews");
    expect(t.rollout.isEnabledFor).toHaveBeenCalledWith("online_interviews", TENANT);
    expect(t.events.emit).not.toHaveBeenCalled();
  });

  it("own application without an interview: null", async () => {
    const t = make();
    expect(await t.service.getForWorker(WORKER, APPLICATION)).toBeNull();
    expect(t.repo.findByApplication).toHaveBeenCalledWith(APPLICATION);
  });

  it("someone else's or unknown application: 404 and the interview is never read", async () => {
    const t = make({ ownerApplication: false });
    await expect(t.service.getForWorker(WORKER, APPLICATION)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(t.repo.findByApplication).not.toHaveBeenCalled();
  });

  it("switch off everywhere: 404 before any read", async () => {
    const t = make({ mode: "off" });
    await expect(t.service.getForWorker(WORKER, APPLICATION)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(t.repo.findOwnedApplicationPayerId).not.toHaveBeenCalled();
    expect(t.repo.findByApplication).not.toHaveBeenCalled();
  });

  it("pilot with the owner company off the list, or tenancy unresolved: 404 and the interview is never read", async () => {
    for (const opts of [{ enabled: false }, { tenancyScope: false }]) {
      const t = make(opts);
      await expect(t.service.getForWorker(WORKER, APPLICATION)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(t.repo.findByApplication).not.toHaveBeenCalled();
    }
  });

  it("toWorkerView drops scheduled_by; a cancelled interview has no Meet link", () => {
    const view = toWorkerView(row({ status: "cancelled" }) as never);
    expect(view).not.toHaveProperty("scheduled_by");
    expect(view.meeting_url).toBeNull();
    expect(view.recording_url).toBeNull();
  });
});

describe("the view and the emails", () => {
  it("the recording link shows only once available; a cancelled interview shows no Meet link", () => {
    expect(toView(row() as never).recording_url).toBeNull();
    expect(
      toView(row({ recordingStatus: "available", recordingUrl: "https://drive/x" }) as never)
        .recording_url,
    ).toBe("https://drive/x");
    expect(toView(row({ status: "cancelled" }) as never).meeting_url).toBeNull();
  });

  it("the student's email names the company, the time in IST, the link and the recording", () => {
    const { subject, lines } = composeStudentInterviewEmail({
      kind: "scheduled",
      jobTitle: "CNC Operator",
      companyName: "Fake Industries",
      interviewAt: AT,
      durationMinutes: 45,
      meetingUrl: "https://meet.google.com/abc",
    });
    expect(subject).toBe("Online interview: CNC Operator at Fake Industries");
    const text = lines.join(" ");
    expect(text).toContain("IST");
    expect(text).toContain("https://meet.google.com/abc");
    expect(text).toContain("recorded");
  });

  it("the company's email never names the student", () => {
    const text = composeCompanyInterviewEmail({
      kind: "scheduled",
      jobTitle: "CNC Operator",
      companyName: "Fake Industries",
      interviewAt: AT,
      durationMinutes: 45,
      meetingUrl: "https://meet.google.com/abc",
    }).lines.join(" ");
    expect(text).toContain("a Campus student");
    expect(text).not.toMatch(/student@|Student Name/);
  });
});
