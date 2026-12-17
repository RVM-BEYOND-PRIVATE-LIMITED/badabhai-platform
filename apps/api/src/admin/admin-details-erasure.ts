import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { AdminUser } from "@badabhai/db";
import { PiiCryptoService } from "../common/pii-crypto.service";
import { reasonNamesPerson } from "./reason-names-person";

/**
 * #3243 (ADR-0074 §10) — the rules of erasing an admin's name and email on a DPDP request, kept
 * out of the large actions service so the decrypt allow-list (admin-static-guards) pins this one
 * small file rather than a whole service.
 */

/**
 * The `email_hash` tombstone prefix. A keyed HMAC is 64 lowercase hex characters, so a value
 * starting with this can never be the hash of any email.
 */
export const ADMIN_ERASED_EMAIL_HASH_PREFIX = "erased:";

/**
 * What an erased admin's `email_enc` holds. Deliberately not a decryptable token: a reader that
 * tries to decrypt it fails closed instead of reading an address.
 */
export const ADMIN_ERASED_EMAIL_ENC = "erased";

/** True when this admin's name and email have been erased. */
export function isAdminDetailsErased(row: Pick<AdminUser, "emailHash">): boolean {
  return row.emailHash.startsWith(ADMIN_ERASED_EMAIL_HASH_PREFIX);
}

/**
 * The erasure reason lands on `audit_logs`, which outlives the erasure, so it must not name the
 * person being erased. The DTO already refuses a whole email or phone; this refuses any part of
 * the stored name or of the email's local part (the #2991 rule, {@link reasonNamesPerson}: 3+
 * characters, whole word, any case). Both are decrypted in memory for the comparison only: never
 * logged, returned or stored, and the 400 does not say which word matched.
 *
 * Fail closed: a value that cannot be read cannot be checked, so the erasure stops (503). If a
 * stored value can never decrypt (a retired key), the API reference names the manual path.
 */
@Injectable()
export class AdminErasureReasonCheck {
  private readonly logger = new Logger(AdminErasureReasonCheck.name);

  constructor(private readonly pii: PiiCryptoService) {}

  assertReasonDoesNotIdentify(
    row: Pick<AdminUser, "nameEnc" | "emailEnc">,
    reasonText: string,
  ): void {
    const name = row.nameEnc === null ? null : this.read(row.nameEnc);
    const emailLocalPart = this.read(row.emailEnc).split("@")[0] ?? "";
    for (const value of [name, emailLocalPart]) {
      if (value !== null && reasonNamesPerson(reasonText, value)) {
        throw new BadRequestException("reason_text must not contain the admin's name or email");
      }
    }
  }

  private read(token: string): string {
    try {
      return this.pii.decrypt(token);
    } catch {
      this.logger.error("admin erasure: a stored value could not be read; erasure refused");
      throw new ServiceUnavailableException("The erasure could not be checked; try again later");
    }
  }
}
