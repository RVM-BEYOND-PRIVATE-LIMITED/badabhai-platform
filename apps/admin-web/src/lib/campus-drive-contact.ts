import "server-only";
import { z } from "zod";
import { adminFetch } from "./admin-http";

/**
 * #3156 — erase one campus-drive request's contact person (DPDP)
 * (`docs/api/admin-campus-drive-contact-erasure-api-reference.md`).
 *
 * A campus-drive request gives RVM's Campus a copy of the company's contact person (name and
 * phone). When that person asks BadaBhai to erase their details and has no BadaBhai login, an
 * admin erases them here. The request itself stays; Campus reads `contact: null` on its next
 * pull and drops its own copy.
 *
 * `manage_companies` (super_admin + ops_admin) is the route's own guard. There is no switch.
 */
export const eraseCampusDriveContactResultSchema = z.object({
  campus_drive_request_id: z.string(),
  /** False on a repeat: the contact was already erased, and nothing was written. */
  changed: z.boolean(),
});
export type EraseCampusDriveContactResult = z.infer<
  typeof eraseCampusDriveContactResultSchema
>;

export function eraseCampusDriveContact(
  requestId: string,
  reasonText: string,
): Promise<EraseCampusDriveContactResult> {
  return adminFetch(
    `/admin/campus-drive-requests/${encodeURIComponent(requestId)}/erase-contact`,
    {
      method: "POST",
      body: { reason_text: reasonText },
      schema: eraseCampusDriveContactResultSchema,
    },
  );
}
