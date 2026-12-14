import "reflect-metadata";
import { describe, it, expect, vi, beforeEach, type MockInstance } from "vitest";
import { Logger } from "@nestjs/common";
import { MockMemberInviteMailer, RealMemberInviteMailer } from "./member-invite.mailer";

const EMAIL = "hire@acmestaffing.example";
const ACCEPT_URL = "mock://invite/accept?token=tok-raw-0123456789abcdef";

/** Fake crypto mirroring PiiCryptoService.hmac (the mailer only needs the hash prefix). */
const pii = { hmac: (v: string) => `hmac<${v}>` };

describe("MockMemberInviteMailer — default alpha mailer, no send, PII-free logs", () => {
  let logSpy: MockInstance<Logger["log"]>;
  beforeEach(() => {
    logSpy = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
  });

  it("does NOT send and logs neither the email, the accept link, nor the token", async () => {
    const mailer = new MockMemberInviteMailer(pii as never);
    await mailer.send({ email: EMAIL, acceptUrl: ACCEPT_URL });
    const logged = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).not.toContain(EMAIL);
    expect(logged).not.toContain("acmestaffing");
    expect(logged).not.toContain("tok-raw-0123456789abcdef");
    // It DOES log a safe hash prefix + a mock status marker.
    expect(logged).toContain("status=mock");
  });

  // #3178 — the inviter must never be told an email went when the mock sent nothing.
  it("reports `not_sent`", async () => {
    const mailer = new MockMemberInviteMailer(pii as never);
    await expect(mailer.send({ email: EMAIL, acceptUrl: ACCEPT_URL })).resolves.toBe("not_sent");
  });
});

describe("RealMemberInviteMailer — composes the invite and hands it to the email pipeline", () => {
  it("reports `sent` once the pipeline accepted the message, addressed to the invitee", async () => {
    const send = vi.fn(async () => undefined);
    const mailer = new RealMemberInviteMailer({ send } as never);
    await expect(mailer.send({ email: EMAIL, acceptUrl: ACCEPT_URL })).resolves.toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
    const msg = (send.mock.calls[0] as unknown as [Record<string, string>])[0];
    expect(msg.to).toBe(EMAIL);
    expect(msg.purpose).toBe("team_invite");
    // The accept link appears in the email body only.
    expect(msg.text).toContain(ACCEPT_URL);
    expect(msg.subject).not.toContain(ACCEPT_URL);
  });

  it("propagates a pipeline failure (never reports a send that did not happen)", async () => {
    const send = vi.fn(async () => {
      throw new Error("delivery failed");
    });
    const mailer = new RealMemberInviteMailer({ send } as never);
    await expect(mailer.send({ email: EMAIL, acceptUrl: ACCEPT_URL })).rejects.toThrow();
  });
});
