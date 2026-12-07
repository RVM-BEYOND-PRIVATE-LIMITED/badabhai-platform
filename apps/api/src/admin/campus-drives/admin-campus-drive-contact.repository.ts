import { Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { auditLogs, campusDriveRequests, type Database } from "@badabhai/db";
import { DATABASE } from "../../database/database.module";
import { ADMIN_ACTION_CODES } from "../admin-action-codes";

/** The `audit_logs.entity_type` of a campus-drive request. */
export const CAMPUS_DRIVE_REQUEST_ENTITY = "campus_drive_request";

/** One request as the erasure needs it: the contact stays ciphertext here. */
export interface LockedDriveRequest {
  id: string;
  payerId: string;
  contactNameEnc: string | null;
  contactErasedAt: Date | null;
}

/**
 * #2991 — THE ADMIN ERASURE OF ONE CAMPUS-DRIVE CONTACT. DATABASE ACCESS ONLY.
 *
 * The erase itself is `CampusDriveContactErasureRepository.eraseRequest` (the one place the erased
 * shape lives); this repository holds the row lock and the audit row around it. No statement here
 * binds the contact: the lock binds the id, the audit row the id, the company id and the reason.
 */
@Injectable()
export class AdminCampusDriveContactRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  withTransaction<T>(work: (tx: Database) => Promise<T>): Promise<T> {
    return this.db.transaction(work as (tx: unknown) => Promise<T>);
  }

  /** The request, `FOR UPDATE`, so two erasures of one request serialise. Undefined if unknown. */
  async lockRequest(requestId: string, tx: Database): Promise<LockedDriveRequest | undefined> {
    const [row] = await tx
      .select({
        id: campusDriveRequests.id,
        payerId: campusDriveRequests.payerId,
        contactNameEnc: campusDriveRequests.contactNameEnc,
        contactErasedAt: campusDriveRequests.contactErasedAt,
      })
      .from(campusDriveRequests)
      .where(eq(campusDriveRequests.id, requestId))
      .for("update");
    return row;
  }

  /** The audit row: the admin, the request, its company and the reason. Never the contact. */
  async writeAudit(
    tx: Database,
    input: { adminId: string; requestId: string; payerId: string; reasonText: string },
  ): Promise<void> {
    await tx.insert(auditLogs).values({
      actorType: "admin",
      actorId: input.adminId,
      action: ADMIN_ACTION_CODES.campus_drive_contact_erased,
      entityType: CAMPUS_DRIVE_REQUEST_ENTITY,
      entityId: input.requestId,
      metadata: { reason_text: input.reasonText, payer_id: input.payerId },
    });
  }
}
