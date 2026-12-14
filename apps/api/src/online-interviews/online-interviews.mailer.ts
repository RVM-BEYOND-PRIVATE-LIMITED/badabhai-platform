import { Injectable, Logger } from "@nestjs/common";
import { EmailNotificationService } from "../notifications/email-notification.service";

/** What an interview email is about. */
export type InterviewNoticeKind = "scheduled" | "rescheduled" | "cancelled";

export interface InterviewNotice {
  readonly kind: InterviewNoticeKind;
  readonly jobTitle: string;
  readonly companyName: string;
  readonly interviewAt: Date;
  readonly durationMinutes: number;
  /** Null when Google could not make the Meet space: the email says the link will follow. */
  readonly meetingUrl: string | null;
}

/** `Mon, 15 Dec 2026, 11:30 am IST`. */
export function formatInterviewTime(at: Date): string {
  const text = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(at);
  return `${text} IST`;
}

/**
 * The student's email (the Campus job portal's "interview scheduled" email, in BadaBhai's words).
 * Pure. It says the interview is recorded (owner ruling 2026-12-14: Campus students' interviews are
 * recorded, as on Campus).
 */
export function composeStudentInterviewEmail(n: InterviewNotice): {
  subject: string;
  lines: string[];
} {
  const when = formatInterviewTime(n.interviewAt);
  if (n.kind === "cancelled") {
    return {
      subject: `Interview cancelled: ${n.jobTitle} at ${n.companyName}`,
      lines: [
        `Your online interview for ${n.jobTitle} at ${n.companyName}, set for ${when}, has been cancelled.`,
        "You do not need to join. If a new time is set, we will email you again.",
      ],
    };
  }
  return {
    subject:
      n.kind === "rescheduled"
        ? `Interview moved: ${n.jobTitle} at ${n.companyName}`
        : `Online interview: ${n.jobTitle} at ${n.companyName}`,
    lines: [
      n.kind === "rescheduled"
        ? `Your online interview for ${n.jobTitle} at ${n.companyName} has a new time.`
        : `${n.companyName} has invited you to an online interview for ${n.jobTitle}.`,
      `When: ${when} (about ${n.durationMinutes} minutes).`,
      n.meetingUrl
        ? `Join on Google Meet: ${n.meetingUrl}`
        : "The Google Meet link will be sent to you separately.",
      "Join a few minutes early from a quiet place, with your camera and microphone on.",
      "This interview is recorded, so the company can review it.",
    ],
  };
}

/**
 * The company's copy. It names the job, the time and the link, NEVER the student (the employer-side
 * disclosure rule: the company sees the applicant on BadaBhai, as its access allows).
 */
export function composeCompanyInterviewEmail(n: InterviewNotice): {
  subject: string;
  lines: string[];
} {
  const when = formatInterviewTime(n.interviewAt);
  if (n.kind === "cancelled") {
    return {
      subject: `Interview cancelled: ${n.jobTitle}`,
      lines: [`The online interview for ${n.jobTitle} set for ${when} has been cancelled.`],
    };
  }
  return {
    subject:
      n.kind === "rescheduled"
        ? `Interview moved: ${n.jobTitle}`
        : `Online interview set: ${n.jobTitle}`,
    lines: [
      n.kind === "rescheduled"
        ? `An online interview for ${n.jobTitle} has a new time.`
        : `An online interview for ${n.jobTitle} has been set with a Campus student who applied.`,
      `When: ${when} (about ${n.durationMinutes} minutes).`,
      n.meetingUrl ? `Join on Google Meet: ${n.meetingUrl}` : "The Google Meet link will follow.",
      "The interview is recorded. The recording appears on the applicant in your BadaBhai account once it is ready.",
    ],
  };
}

/**
 * #3227 — the interview emails, sent after the interview is saved. NEVER THROWS: a failed email
 * logs one line (the kind and ids, never an address) and the interview stands.
 */
@Injectable()
export class OnlineInterviewsMailer {
  private readonly logger = new Logger(OnlineInterviewsMailer.name);

  constructor(private readonly email: EmailNotificationService) {}

  async sendToStudent(to: string, n: InterviewNotice, interviewId: string): Promise<boolean> {
    return this.send(to, composeStudentInterviewEmail(n), "worker", interviewId, n.kind);
  }

  async sendToCompany(to: string, n: InterviewNotice, interviewId: string): Promise<boolean> {
    return this.send(to, composeCompanyInterviewEmail(n), "payer", interviewId, n.kind);
  }

  private async send(
    to: string,
    { subject, lines }: { subject: string; lines: string[] },
    principal: "worker" | "payer",
    interviewId: string,
    kind: InterviewNoticeKind,
  ): Promise<boolean> {
    try {
      await this.email.send({
        to,
        subject,
        text: lines.join("\n\n"),
        html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
        principal,
        purpose: "online_interview",
      });
      return true;
    } catch (err) {
      this.logger.warn(
        `online interview email failed interview=${interviewId} kind=${kind} to=${principal} ` +
          `(${err instanceof Error ? err.name : "unknown"})`,
      );
      return false;
    }
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
