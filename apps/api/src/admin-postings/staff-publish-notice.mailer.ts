import { Injectable, Logger } from "@nestjs/common";
import { PiiCryptoService } from "../common/pii-crypto.service";
import { EmailNotificationService } from "../notifications/email-notification.service";
import { PayersRepository } from "../payers/payers.repository";
import { MOVE_NOTICE_SUPPORT_EMAIL } from "../payers/campus-import/move-notice";

/** The email for one staff publish. Pure: no I/O. */
export function composeStaffPublishNotice(roleTitle: string): {
  subject: string;
  lines: string[];
} {
  return {
    subject: "A job was published for your company on BadaBhai",
    lines: [
      `RVM's placement team published the job "${roleTitle}" on BadaBhai for your company. It is now open to applicants.`,
      "Sign in to BadaBhai to see it on your Jobs page, where you can edit or close it.",
      `If you did not expect this, write to ${MOVE_NOTICE_SUPPORT_EMAIL}.`,
    ],
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * #3266 (owner ruling 16 Dec 2026) — tell the company that an admin published a job for it. The
 * recipient is the email on file of the company's root login; a phone-only company gets no email
 * (the job shows on its Jobs page). Decrypted here, at the boundary, never logged.
 *
 * BEST-EFFORT BY CONTRACT: the publish has committed when this runs. A failure is logged with the
 * opaque posting id and the error class, and swallowed.
 */
@Injectable()
export class StaffPublishNoticeMailer {
  private readonly logger = new Logger(StaffPublishNoticeMailer.name);

  constructor(
    private readonly payers: PayersRepository,
    private readonly pii: PiiCryptoService,
    private readonly email: EmailNotificationService,
  ) {}

  async notify(companyId: string, postingId: string, roleTitle: string): Promise<void> {
    try {
      const row = await this.payers.findById(companyId);
      if (!row || row.emailEnc === null) {
        this.logger.log(
          `staff publish notice skipped posting=${postingId} reason=${row ? "no_email" : "no_row"}`,
        );
        return;
      }
      const to = this.pii.decrypt(row.emailEnc);
      const { subject, lines } = composeStaffPublishNotice(roleTitle);
      await this.email.send({
        to,
        subject,
        text: lines.join("\n\n"),
        html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
        principal: "payer",
        purpose: "staff_publish_notice",
      });
    } catch (err) {
      this.logger.error(
        `staff publish notice failed posting=${postingId} reason=${err instanceof Error ? err.name : "unknown"}`,
      );
    }
  }
}
