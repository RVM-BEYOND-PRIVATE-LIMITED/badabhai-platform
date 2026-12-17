import "reflect-metadata";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createEvent, type CreateEventInput } from "@badabhai/event-schema";
import type { RequestContext } from "../common/request-context";
import type { EventsService } from "../events/events.service";
import type { PiiCryptoService } from "../common/pii-crypto.service";
import { AdminErasureReasonCheck } from "./admin-details-erasure";
import type { AdminRepository } from "./admin.repository";
import type { AdminActionsRepository } from "./admin-actions.repository";
import type { AdminCampusLinkRepository } from "./campus-sso/admin-campus-link.repository";
import { AdminActionsService } from "./admin-actions.service";
import { AdminEraseDetailsSchema } from "./admin-actions.dto";
import { AdminActionsController } from "./admin-actions.controller";
import { ZodValidationPipe } from "../common/pipes/zod-validation.pipe";

/**
 * #3243 (ADR-0074 §10) — erase a Campus-created admin's name and email on a DPDP request.
 * Pins the service rules: scope (Campus-created only), idempotency, one transaction holding the
 * erase + the link's session end + the audit reason + ONE value-free event, the reason never
 * naming the person, and fail-closed on every step.
 */

const CTX: RequestContext = {
  requestId: "req-3243",
  correlationId: "11111111-1111-4111-8111-111111111111",
};
const SUPER = "aaaaaaaa-0000-4000-8000-000000000001";
const TARGET = "eeeeeeee-0000-4000-8000-000000000005";
const NAME = "Asha Patil";
const EMAIL = "asha.patil@campus.test";
const NAME_ENC = "v1.cipher-of-name";
const EMAIL_ENC = "v1.cipher-of-email";
const EMAIL_HASH = "a".repeat(64);
const REASON = {
  reason_code: "dpdp_erasure_request",
  reason_text: "The person asked us by letter to erase their details",
} as const;

const FAKE_TX = { __tx: true } as unknown;

function target(over: Record<string, unknown> = {}) {
  return {
    id: TARGET,
    role: "analyst",
    status: "active",
    emailEnc: EMAIL_ENC,
    emailHash: EMAIL_HASH,
    nameEnc: NAME_ENC,
    ...over,
  };
}

function make() {
  const admins = {
    findById: vi.fn(async () => target()),
    eraseDetails: vi.fn(async () => ({
      ...target(),
      status: "suspended",
      emailHash: `erased:${"b".repeat(64)}`,
      emailEnc: "erased",
      nameEnc: null,
    })),
    withTransaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(FAKE_TX)),
  };
  const actions = { writeAdminAuditReason: vi.fn(async () => undefined) };
  const events = { emit: vi.fn(async () => undefined) };
  const links = {
    findByAdminId: vi.fn(async () => ({
      adminId: TARGET,
      roleSource: "campus",
      badabhaiSuspendedAt: null,
      sessionEpoch: 0,
    })),
    lockCampusOwned: vi.fn(async () => ({ adminId: TARGET, roleSource: "campus" })),
    endSessionsForErasure: vi.fn(async () => ({ adminId: TARGET, sessionEpoch: 1 })),
  };
  const pii = {
    decrypt: vi.fn((token: string): string =>
      token === NAME_ENC ? NAME : token === EMAIL_ENC ? EMAIL : "?",
    ),
  };
  const service = new AdminActionsService(
    actions as unknown as AdminActionsRepository,
    admins as unknown as AdminRepository,
    events as unknown as EventsService,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    undefined,
    undefined,
    links as unknown as AdminCampusLinkRepository,
    new AdminErasureReasonCheck(pii as unknown as PiiCryptoService),
  );
  return { admins, actions, events, links, pii, service };
}

let m: ReturnType<typeof make>;
beforeEach(() => {
  m = make();
});

function nothingWritten() {
  expect(m.admins.eraseDetails).not.toHaveBeenCalled();
  expect(m.links.endSessionsForErasure).not.toHaveBeenCalled();
  expect(m.actions.writeAdminAuditReason).not.toHaveBeenCalled();
  expect(m.events.emit).not.toHaveBeenCalled();
}

describe("eraseAdminDetails (#3243)", () => {
  it("erases, ends sessions, writes the reason and emits ONE admin_details_erased — all on one tx", async () => {
    const res = await m.service.eraseAdminDetails(SUPER, TARGET, REASON, CTX);

    expect(res).toEqual({ target_id: TARGET, changed: true });
    expect(m.admins.withTransaction).toHaveBeenCalledTimes(1);
    expect(m.admins.eraseDetails).toHaveBeenCalledWith(TARGET, FAKE_TX);
    // Sessions end: the link's epoch moves and the BadaBhai suspension is made sticky.
    expect(m.links.endSessionsForErasure).toHaveBeenCalledWith(TARGET, SUPER, FAKE_TX);
    expect(m.actions.writeAdminAuditReason).toHaveBeenCalledWith(FAKE_TX, {
      adminId: SUPER,
      targetAdminId: TARGET,
      action: "admin_details_erased",
      reasonCode: "dpdp_erasure_request",
      reasonText: REASON.reason_text,
    });
    expect(m.events.emit).toHaveBeenCalledTimes(1);
  });

  it("the event is registry-valid, value-free and carries none of the erased values", async () => {
    await m.service.eraseAdminDetails(SUPER, TARGET, REASON, CTX);
    const [[emitted]] = m.events.emit.mock.calls as unknown as [[Record<string, unknown>]];

    expect(emitted).toMatchObject({
      event_name: "admin.action_performed",
      actor: { actor_type: "admin", actor_id: SUPER },
      subject: { subject_type: "admin_session", subject_id: TARGET },
      payload: {
        admin_id: SUPER,
        action_code: "admin_details_erased",
        target_type: "admin_session",
        target_id: TARGET,
      },
      tx: FAKE_TX,
    });
    const serialized = JSON.stringify({ ...emitted, tx: undefined });
    for (const leaked of [
      NAME,
      "Asha",
      "Patil",
      EMAIL,
      EMAIL_ENC,
      NAME_ENC,
      EMAIL_HASH,
      REASON.reason_text,
      "dpdp_erasure_request",
    ]) {
      expect(serialized).not.toContain(leaked);
    }
    // Built exactly as EventsService builds it: createEvent throws on a strict-schema violation.
    const built = createEvent<"admin.action_performed">({
      event_name: "admin.action_performed",
      payload: emitted.payload as CreateEventInput<"admin.action_performed">["payload"],
      source: "api",
      correlation_id: CTX.correlationId,
      metadata: { environment: "test", service: "api", request_id: CTX.requestId },
      ...({ actor: emitted.actor, subject: emitted.subject } as Pick<
        CreateEventInput<"admin.action_performed">,
        "actor" | "subject"
      >),
    });
    expect(built.payload.action_code).toBe("admin_details_erased");
  });

  it("the audit row carries the reason only, never the erased name or email", async () => {
    await m.service.eraseAdminDetails(SUPER, TARGET, REASON, CTX);
    const serialized = JSON.stringify(m.actions.writeAdminAuditReason.mock.calls);
    for (const leaked of [NAME, "Asha", "Patil", EMAIL, EMAIL_ENC, NAME_ENC, EMAIL_HASH]) {
      expect(serialized).not.toContain(leaked);
    }
  });

  it("an already-erased admin is a no-op: no second tombstone, no audit row, no event", async () => {
    m.admins.findById.mockResolvedValue(
      target({
        status: "suspended",
        emailHash: `erased:${"c".repeat(64)}`,
        emailEnc: "erased",
        nameEnc: null,
      }),
    );
    expect(await m.service.eraseAdminDetails(SUPER, TARGET, REASON, CTX)).toEqual({
      target_id: TARGET,
      changed: false,
    });
    nothingWritten();
  });

  it("a concurrent erasure that won the race leaves nothing to do (guarded UPDATE matched no row)", async () => {
    m.admins.eraseDetails.mockResolvedValue(undefined as never);
    expect(await m.service.eraseAdminDetails(SUPER, TARGET, REASON, CTX)).toEqual({
      target_id: TARGET,
      changed: false,
    });
    expect(m.links.endSessionsForErasure).not.toHaveBeenCalled();
    expect(m.actions.writeAdminAuditReason).not.toHaveBeenCalled();
    expect(m.events.emit).not.toHaveBeenCalled();
  });

  it("locks the link BEFORE touching admin_users (the lock order approve() and the receiver use)", async () => {
    await m.service.eraseAdminDetails(SUPER, TARGET, REASON, CTX);
    expect(m.links.lockCampusOwned).toHaveBeenCalledWith(TARGET, FAKE_TX);
    expect(m.links.lockCampusOwned.mock.invocationCallOrder[0]!).toBeLessThan(
      m.admins.eraseDetails.mock.invocationCallOrder[0]!,
    );
  });

  it("a reason carrying the email's local part (not the name) → 400, nothing written", async () => {
    m.pii.decrypt.mockImplementation((token: string) =>
      token === NAME_ENC ? NAME : token === EMAIL_ENC ? "apatil88@campus.test" : "?",
    );
    await expect(
      m.service.eraseAdminDetails(
        SUPER,
        TARGET,
        { ...REASON, reason_text: "Request from apatil88 received by letter today" },
        CTX,
      ),
    ).rejects.toThrow(BadRequestException);
    nothingWritten();
  });

  it("fail closed: no reason check wired → 503, nothing written", async () => {
    const bare = new AdminActionsService(
      m.actions as never,
      m.admins as never,
      m.events as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      m.links as never,
    );
    await expect(bare.eraseAdminDetails(SUPER, TARGET, REASON, CTX)).rejects.toThrow(
      ServiceUnavailableException,
    );
    nothingWritten();
  });

  it("unknown admin → 404, nothing written", async () => {
    m.admins.findById.mockResolvedValue(undefined as never);
    await expect(m.service.eraseAdminDetails(SUPER, TARGET, REASON, CTX)).rejects.toThrow(
      NotFoundException,
    );
    nothingWritten();
  });

  it("an admin Campus did not create → 409 (BadaBhai-owned link or no link)", async () => {
    m.links.findByAdminId.mockResolvedValue({ adminId: TARGET, roleSource: "badabhai" } as never);
    await expect(m.service.eraseAdminDetails(SUPER, TARGET, REASON, CTX)).rejects.toThrow(
      ConflictException,
    );
    m.links.findByAdminId.mockResolvedValue(undefined as never);
    await expect(m.service.eraseAdminDetails(SUPER, TARGET, REASON, CTX)).rejects.toThrow(
      ConflictException,
    );
    nothingWritten();
  });

  it("erasing yourself → 409, nothing written", async () => {
    await expect(m.service.eraseAdminDetails(SUPER, SUPER, REASON, CTX)).rejects.toThrow(
      ConflictException,
    );
    nothingWritten();
  });

  it("a reason that names the person → 400 that does not echo the name, nothing written", async () => {
    const err = await m.service
      .eraseAdminDetails(
        SUPER,
        TARGET,
        { ...REASON, reason_text: "patil asked us by letter to erase all of it" },
        CTX,
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(JSON.stringify((err as BadRequestException).getResponse())).not.toMatch(/patil|asha/i);
    nothingWritten();
  });

  it("an admin with no name on record skips the name check and is still erased", async () => {
    m.admins.findById.mockResolvedValue(target({ nameEnc: null }));
    expect((await m.service.eraseAdminDetails(SUPER, TARGET, REASON, CTX)).changed).toBe(true);
    // Only the email is read (for the local-part check); there is no name to read.
    expect(m.pii.decrypt.mock.calls).toEqual([[EMAIL_ENC]]);
  });

  it("fail closed: a stored name that will not decrypt → 503, nothing written", async () => {
    m.pii.decrypt.mockImplementation(() => {
      throw new Error("bad tag");
    });
    await expect(m.service.eraseAdminDetails(SUPER, TARGET, REASON, CTX)).rejects.toThrow(
      ServiceUnavailableException,
    );
    nothingWritten();
  });

  it("fail closed: the link is no longer Campus-owned under the lock → 409 inside the tx, nothing written", async () => {
    m.links.lockCampusOwned.mockResolvedValue(undefined as never);
    await expect(m.service.eraseAdminDetails(SUPER, TARGET, REASON, CTX)).rejects.toThrow(
      ConflictException,
    );
    expect(m.actions.writeAdminAuditReason).not.toHaveBeenCalled();
    expect(m.events.emit).not.toHaveBeenCalled();
  });

  it("fail closed: an emit failure propagates out of the transaction (rolls everything back)", async () => {
    m.events.emit.mockRejectedValue(new Error("events insert failed"));
    await expect(m.service.eraseAdminDetails(SUPER, TARGET, REASON, CTX)).rejects.toThrow(
      "events insert failed",
    );
  });
});

describe("AdminEraseDetailsSchema (#3243)", () => {
  it("accepts the fixed code and a 15–500 character reason", () => {
    expect(AdminEraseDetailsSchema.safeParse(REASON).success).toBe(true);
  });

  it.each([
    ["no reason", { reason_code: "dpdp_erasure_request" }],
    ["a short reason", { reason_code: "dpdp_erasure_request", reason_text: "too short" }],
    ["another code", { reason_code: "worker_suspend", reason_text: REASON.reason_text }],
    [
      "an email in the reason",
      { reason_code: "dpdp_erasure_request", reason_text: `Request came from ${EMAIL} by letter` },
    ],
    [
      "a phone in the reason",
      {
        reason_code: "dpdp_erasure_request",
        reason_text: "Request came by phone from 9876543210 today",
      },
    ],
    ["an extra key", { ...REASON, email: EMAIL }],
  ])("refuses %s", (_label, body) => {
    expect(AdminEraseDetailsSchema.safeParse(body).success).toBe(false);
  });
});

describe("AdminActionsController.eraseAdminDetails (#3243)", () => {
  it("delegates with the SESSION admin as actor and the path id as target (never a body id)", async () => {
    const service = {
      eraseAdminDetails: vi.fn(async () => ({ target_id: TARGET, changed: true })),
    };
    const controller = new AdminActionsController(
      service as unknown as AdminActionsService,
      {} as never,
    );
    const out = await controller.eraseAdminDetails(
      { id: SUPER, role: "super_admin", sid: "s" },
      { id: TARGET },
      REASON,
      CTX,
    );
    expect(out).toEqual({ target_id: TARGET, changed: true });
    expect(service.eraseAdminDetails).toHaveBeenCalledWith(SUPER, TARGET, REASON, CTX);
  });

  it("is POST admins/:id/erase-details, 200, behind the strict body schema", () => {
    const handler = AdminActionsController.prototype.eraseAdminDetails;
    expect(Reflect.getMetadata("path", handler)).toBe("admins/:id/erase-details");
    expect(Reflect.getMetadata("__httpCode__", handler)).toBe(200);
    expect(() =>
      new ZodValidationPipe(AdminEraseDetailsSchema).transform({
        reason_code: "dpdp_erasure_request",
      }),
    ).toThrow(BadRequestException);
  });
});
