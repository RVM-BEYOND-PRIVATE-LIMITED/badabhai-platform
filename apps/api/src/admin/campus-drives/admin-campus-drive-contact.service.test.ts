import { describe, expect, it } from "vitest";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import type { RequestContext } from "../../common/request-context";
import { testPii } from "../../campus-drives/campus-drive-requests.test-support";
import type { AuthenticatedAdmin } from "../admin-auth.guard";
import type { LockedDriveRequest } from "./admin-campus-drive-contact.repository";
import { AdminCampusDriveContactService } from "./admin-campus-drive-contact.service";

/**
 * #2991 — the erasure's rules over fakes: the order of the writes in the one transaction, the 404,
 * the harmless repeat, the reason that names the contact, and that nothing written carries the
 * contact. The real statements, the lock and the feed are in `campus-drives.db.test.ts`.
 */

const REQUEST = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const COMPANY = "7d3f2a10-5b8e-4c1d-9a6f-0e2b4c6d8f10";
const ADMIN: AuthenticatedAdmin = {
  id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  role: "ops_admin",
  sid: "s",
};
const CTX: RequestContext = {
  correlationId: "1f0e0d0c-0b0a-4908-8706-050403020100",
  requestId: "req-2991",
};
const NAME = "Ashafix Patiltwo";
const PHONE = "+919000029910";
const REASON = "The contact person asked us by letter to erase their details";
const pii = testPii();

function harness(row: LockedDriveRequest | undefined) {
  const steps: string[] = [];
  const written: unknown[] = [];
  const repo = {
    withTransaction: async <T>(work: (tx: never) => Promise<T>) => {
      steps.push("begin");
      try {
        const out = await work("tx" as never);
        steps.push("commit");
        return out;
      } catch (err) {
        steps.push("rollback");
        throw err;
      }
    },
    lockRequest: async () => {
      steps.push("lock");
      return row;
    },
    writeAudit: async (_tx: unknown, input: unknown) => {
      steps.push("audit");
      written.push(input);
    },
  };
  const erasure = {
    eraseRequest: async () => {
      steps.push("erase");
      return true;
    },
  };
  const events = {
    emit: async (params: { event_name: string }) => {
      steps.push(`event:${params.event_name}`);
      written.push(params);
      return params;
    },
  };
  const service = new AdminCampusDriveContactService(
    repo as never,
    erasure as never,
    pii,
    events as never,
  );
  return { service, steps, written };
}

const live = (): LockedDriveRequest => ({
  id: REQUEST,
  payerId: COMPANY,
  contactNameEnc: pii.encrypt(NAME),
  contactErasedAt: null,
});

describe("AdminCampusDriveContactService.eraseContact", () => {
  it("writes the audit row, both events, then the erase LAST, in one transaction", async () => {
    const { service, steps } = harness(live());
    await expect(
      service.eraseContact(ADMIN, REQUEST, { reason_text: REASON }, CTX),
    ).resolves.toEqual({ campus_drive_request_id: REQUEST, changed: true });
    expect(steps).toEqual([
      "begin",
      "lock",
      "audit",
      "event:campus_drive.contact_erased",
      "event:admin.action_performed",
      "erase",
      "commit",
    ]);
  });

  it("records the admin, the request, the company and the reason, and never the contact", async () => {
    const { service, written } = harness(live());
    await service.eraseContact(ADMIN, REQUEST, { reason_text: REASON }, CTX);
    expect(written[0]).toEqual({
      adminId: ADMIN.id,
      requestId: REQUEST,
      payerId: COMPANY,
      reasonText: REASON,
    });
    expect(written[1]).toMatchObject({
      event_name: "campus_drive.contact_erased",
      actor: { actor_type: "admin", actor_id: ADMIN.id },
      payload: { campus_drive_request_id: REQUEST, payer_id: COMPANY },
    });
    expect(written[2]).toMatchObject({
      event_name: "admin.action_performed",
      payload: {
        admin_id: ADMIN.id,
        action_code: "campus_drive_contact_erased",
        target_type: "campus_drive_request",
        target_id: REQUEST,
      },
    });
    const all = JSON.stringify(written);
    expect(all).not.toContain(NAME);
    expect(all).not.toContain("Ashafix");
    expect(all).not.toContain(PHONE);
  });

  it("an unknown request is 404 and writes nothing", async () => {
    const { service, steps } = harness(undefined);
    await expect(
      service.eraseContact(ADMIN, REQUEST, { reason_text: REASON }, CTX),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(steps).toEqual(["begin", "lock", "rollback"]);
  });

  it("a repeat on an erased contact is harmless: changed false, no audit, no event, no write", async () => {
    const { service, steps } = harness({
      id: REQUEST,
      payerId: COMPANY,
      contactNameEnc: null,
      contactErasedAt: new Date(),
    });
    await expect(
      service.eraseContact(ADMIN, REQUEST, { reason_text: REASON }, CTX),
    ).resolves.toEqual({ campus_drive_request_id: REQUEST, changed: false });
    expect(steps).toEqual(["begin", "lock", "commit"]);
  });

  it("a reason that names the contact is 400, and nothing is written", async () => {
    const { service, steps } = harness(live());
    await expect(
      service.eraseContact(
        ADMIN,
        REQUEST,
        { reason_text: "Ashafix asked us by letter to erase the details" },
        CTX,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(steps).toEqual(["begin", "lock", "rollback"]);
  });

  it("the 400 does not echo the name", async () => {
    const { service } = harness(live());
    const err = await service
      .eraseContact(
        ADMIN,
        REQUEST,
        { reason_text: "Contact Patiltwo asked us to erase details" },
        CTX,
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(JSON.stringify((err as BadRequestException).getResponse())).not.toContain("Patiltwo");
  });
});
