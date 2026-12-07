import { z } from "zod";
import { AdminPayerReasonTextSchema } from "../admin-payer-logins.dto";

/** `:id` is the campus-drive request's id. */
export const AdminCampusDriveRequestParamsSchema = z.object({ id: z.string().uuid() }).strict();
export type AdminCampusDriveRequestParamsDto = z.infer<typeof AdminCampusDriveRequestParamsSchema>;

/**
 * POST /admin/campus-drive-requests/:id/erase-contact — the written reason only. The shared admin
 * reason rule (15–500 characters, no email, phone or other hard identifier), because it is stored on
 * `audit_logs`, which no erasure reaches. The service also refuses a reason that names the contact.
 * The admin is the session's; no body field names one.
 */
export const AdminEraseDriveContactSchema = z
  .object({ reason_text: AdminPayerReasonTextSchema })
  .strict();
export type AdminEraseDriveContactDto = z.infer<typeof AdminEraseDriveContactSchema>;

export interface AdminEraseDriveContactResult {
  campus_drive_request_id: string;
  /** False on a repeat: the contact was already erased, and nothing was written. */
  changed: boolean;
}
