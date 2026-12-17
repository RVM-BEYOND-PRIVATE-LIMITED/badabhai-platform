import { describe, expect, it, vi } from "vitest";
import type { PiiCryptoService } from "../common/pii-crypto.service";
import type { EmailNotificationService } from "../notifications/email-notification.service";
import type { PayersRepository } from "../payers/payers.repository";
import { MOVE_NOTICE_SUPPORT_EMAIL } from "../payers/campus-import/move-notice";
import { StaffPublishNoticeMailer, composeStaffPublishNotice } from "./staff-publish-notice.mailer";

/** #3266 — the company is told when an admin published a job for it. Best effort, never fatal. */

const COMPANY = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const POSTING = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function build(row: { emailEnc: string | null } | undefined) {
  const payers = { findById: vi.fn(async () => row) };
  const pii = { decrypt: vi.fn((v: string) => v.replace(/^enc:/, "")) };
  const email = { send: vi.fn(async () => undefined) };
  const mailer = new StaffPublishNoticeMailer(
    payers as unknown as PayersRepository,
    pii as unknown as PiiCryptoService,
    email as unknown as EmailNotificationService,
  );
  return { mailer, payers, pii, email };
}

describe("composeStaffPublishNotice", () => {
  it("names the job, says where to see it, and where to write", () => {
    const { subject, lines } = composeStaffPublishNotice("CNC Operator");
    expect(subject).toBe("A job was published for your company on BadaBhai");
    expect(lines.join(" ")).toContain('"CNC Operator"');
    expect(lines.join(" ")).toContain("Jobs page");
    expect(lines.join(" ")).toContain(MOVE_NOTICE_SUPPORT_EMAIL);
  });
});

describe("StaffPublishNoticeMailer.notify", () => {
  it("sends to the company's email on file, as its own purpose, with the title escaped in HTML", async () => {
    const { mailer, email } = build({ emailEnc: "enc:hr@example.com" });
    await mailer.notify(COMPANY, POSTING, "Fitter <night shift>");
    expect(email.send).toHaveBeenCalledTimes(1);
    const [message] = email.send.mock.calls[0] as unknown as [
      { to: string; purpose: string; principal: string; html: string; text: string },
    ];
    expect(message).toMatchObject({ to: "hr@example.com", purpose: "staff_publish_notice", principal: "payer" });
    expect(message.html).toContain("Fitter &lt;night shift&gt;");
    expect(message.html).not.toContain("<night shift>");
  });

  it("a phone-only company, or no row, gets no email and nothing throws", async () => {
    for (const row of [{ emailEnc: null }, undefined]) {
      const { mailer, email } = build(row);
      await expect(mailer.notify(COMPANY, POSTING, "Fitter")).resolves.toBeUndefined();
      expect(email.send).not.toHaveBeenCalled();
    }
  });

  it("a failed send is swallowed: the publish already stands", async () => {
    const { mailer, email } = build({ emailEnc: "enc:hr@example.com" });
    email.send.mockRejectedValue(new Error("smtp down"));
    await expect(mailer.notify(COMPANY, POSTING, "Fitter")).resolves.toBeUndefined();
  });
});
