import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import type { PayloadInputOf } from "@badabhai/event-schema";
import type { Database } from "@badabhai/db";
import { CampusDriveContactErasureRepository } from "../../campus-drives/campus-drive-contact-erasure.repository";
import { PiiCryptoService } from "../../common/pii-crypto.service";
import type { RequestContext } from "../../common/request-context";
import { EventsService } from "../../events/events.service";
import type { AuthenticatedAdmin } from "../admin-auth.guard";
import { ADMIN_ACTION_CODES } from "../admin-action-codes";
import {
  AdminCampusDriveContactRepository,
  CAMPUS_DRIVE_REQUEST_ENTITY,
} from "./admin-campus-drive-contact.repository";
import type {
  AdminEraseDriveContactDto,
  AdminEraseDriveContactResult,
} from "./admin-campus-drive-contact.dto";

/** A name part shorter than this is too common to refuse a reason over ("Al", "Om"). */
const MIN_NAME_PART = 3;
/** Splits on anything that is not a letter, a combining mark (Devanagari vowel signs) or a digit. */
const WORD_BREAK = /[^\p{L}\p{M}\p{N}]+/u;

function wordsOf(text: string): string[] {
  return text.normalize("NFKC").toLocaleLowerCase().split(WORD_BREAK).filter(Boolean);
}

/**
 * Does the admin's reason carry the contact's name (any part of it of {@link MIN_NAME_PART} or more
 * characters, as a whole word, case-insensitive)? The reason is stored on `audit_logs`, which no
 * erasure reaches, so it must not keep the name the erasure removes. Pure.
 */
export function reasonNamesContact(reason: string, contactName: string): boolean {
  const words = new Set(wordsOf(reason));
  return wordsOf(contactName).some((part) => part.length >= MIN_NAME_PART && words.has(part));
}

/**
 * #2991 — AN ADMIN ERASES THE CONTACT PERSON ON ONE CAMPUS-DRIVE REQUEST, at that person's own DPDP
 * request (they may have no BadaBhai login, so no self-serve route reaches them).
 *
 * In ONE transaction, after a `FOR UPDATE` on the request:
 *   1. an unknown id is a 404; an already-erased contact is a no-op (`changed: false`, nothing
 *      written, no event), so a repeat is harmless;
 *   2. a reason that names the contact is a 400 (the hard-identifier rule in the DTO covers the
 *      phone); the name is decrypted for that comparison only and never logged or returned;
 *   3. the `audit_logs` row (admin, request, company, reason — no contact), then
 *      `campus_drive.contact_erased` and `admin.action_performed`, actor = the session admin;
 *   4. LAST, the erase itself: name and phone NULL, `contact_erased_at` and `updated_at` stamped.
 *      Last so the `updated_at` Campus pages on is taken after everything above (Campus re-reads a
 *      window behind its last `changed_at`; the archive's re-stamp follows the same rule).
 *
 * Campus's next feed read carries the request with `contact: null`, and Campus drops its copy.
 */
@Injectable()
export class AdminCampusDriveContactService {
  private readonly logger = new Logger(AdminCampusDriveContactService.name);

  constructor(
    private readonly repo: AdminCampusDriveContactRepository,
    private readonly erasure: CampusDriveContactErasureRepository,
    private readonly pii: PiiCryptoService,
    private readonly events: EventsService,
  ) {}

  async eraseContact(
    admin: AuthenticatedAdmin,
    requestId: string,
    dto: AdminEraseDriveContactDto,
    ctx: RequestContext,
  ): Promise<AdminEraseDriveContactResult> {
    const changed = await this.repo.withTransaction(async (tx) => {
      const row = await this.repo.lockRequest(requestId, tx);
      if (!row) throw new NotFoundException("Campus drive request not found");
      if (row.contactErasedAt !== null || row.contactNameEnc === null) return false;
      if (reasonNamesContact(dto.reason_text, this.pii.decrypt(row.contactNameEnc))) {
        throw new BadRequestException("reason_text must not contain the contact's name");
      }

      await this.repo.writeAudit(tx, {
        adminId: admin.id,
        requestId,
        payerId: row.payerId,
        reasonText: dto.reason_text,
      });
      await this.emitErased(tx, admin.id, requestId, row.payerId, ctx);
      await this.emitAction(tx, admin.id, requestId, row.payerId, ctx);
      // The row is locked and not yet erased, so this changes it; anything else is a broken
      // invariant, and throwing rolls the audit row and both events back with it.
      if (!(await this.erasure.eraseRequest(requestId, tx))) {
        throw new Error("campus-drive contact erasure changed no row under its own lock");
      }
      return true;
    });

    if (changed) {
      this.logger.log(
        `campus-drive contact erased request=${requestId.slice(0, 8)}… admin=${admin.id.slice(0, 8)}…`,
      );
    }
    return { campus_drive_request_id: requestId, changed };
  }

  private emitErased(
    tx: Database,
    adminId: string,
    requestId: string,
    payerId: string,
    ctx: RequestContext,
  ): Promise<unknown> {
    const payload: PayloadInputOf<"campus_drive.contact_erased"> = {
      campus_drive_request_id: requestId,
      payer_id: payerId,
    };
    return this.events.emit({
      event_name: "campus_drive.contact_erased",
      actor: { actor_type: "admin", actor_id: adminId },
      subject: { subject_type: "payer", subject_id: payerId },
      payload,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
      // An erasure happens once per request: it is never undone.
      idempotencyKey: `campus_drive.contact_erased:${requestId}`,
      tx,
    });
  }

  private emitAction(
    tx: Database,
    adminId: string,
    requestId: string,
    payerId: string,
    ctx: RequestContext,
  ): Promise<unknown> {
    const actionCode = ADMIN_ACTION_CODES.campus_drive_contact_erased;
    const payload: PayloadInputOf<"admin.action_performed"> = {
      admin_id: adminId,
      action_code: actionCode,
      target_type: CAMPUS_DRIVE_REQUEST_ENTITY,
      target_id: requestId,
    };
    return this.events.emit({
      event_name: "admin.action_performed",
      actor: { actor_type: "admin", actor_id: adminId },
      subject: { subject_type: "payer", subject_id: payerId },
      payload,
      correlationId: ctx.correlationId,
      requestId: ctx.requestId,
      idempotencyKey: `admin_action:${actionCode}:${adminId}:${requestId}:${ctx.requestId}`,
      tx,
    });
  }
}
