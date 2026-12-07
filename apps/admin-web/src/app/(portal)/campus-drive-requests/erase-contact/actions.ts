"use server";

import { z } from "zod";
import { uuidSchema } from "@badabhai/validators";
import { isAdminForbidden, isAdminRequestError } from "../../../../lib/admin-http";
import { describeAdminActionError } from "../../../../lib/describe-admin-error";
import { eraseCampusDriveContact } from "../../../../lib/campus-drive-contact";

const reasonSchema = z.string().trim().min(15).max(500);

/**
 * The shared admin reason rule, plus the contact's name. The portal cannot know the name (this
 * screen never receives it), so it can only state the rule; the server makes the final refusal.
 */
const REASON_RULE =
  "The reason was refused. Keep it 15–500 characters, with no phone, email or other ID, and do not include the contact's name.";

export type EraseContactResult =
  | { ok: true; changed: boolean; requestId: string }
  | {
      ok: false;
      code: "invalid_id" | "reason" | "forbidden" | "gone" | "error";
      message: string;
    };

/**
 * #3156 — erase the contact on one campus-drive request.
 *
 * `changed: false` is not an error: the contact was already erased (by this route, or because the
 * login that typed it was deleted), nothing was written, and a repeat is safe. A 400 keeps the
 * admin's typed reason on screen so they can fix it without retyping.
 */
export async function eraseContactAction(
  requestId: string,
  reasonText: string,
): Promise<EraseContactResult> {
  const id = requestId.trim();
  if (!uuidSchema.safeParse(id).success) {
    return {
      ok: false,
      code: "invalid_id",
      message: "That is not a drive-request id. Paste the full uuid.",
    };
  }

  const reason = reasonText.trim();
  if (!reasonSchema.safeParse(reason).success) {
    return {
      ok: false,
      code: "reason",
      message: "The reason must be 15–500 characters.",
    };
  }

  try {
    const res = await eraseCampusDriveContact(id, reason);
    return { ok: true, changed: res.changed, requestId: res.campus_drive_request_id };
  } catch (err) {
    if (isAdminForbidden(err)) {
      return {
        ok: false,
        code: "forbidden",
        message: "Your role cannot erase a drive-request contact.",
      };
    }
    if (isAdminRequestError(err) && err.status === 404) {
      return {
        ok: false,
        code: "gone",
        message: "No drive request has that id.",
      };
    }
    if (isAdminRequestError(err) && (err.status === 400 || err.status === 422)) {
      return { ok: false, code: "reason", message: REASON_RULE };
    }
    return { ok: false, code: "error", message: describeAdminActionError(err) };
  }
}
