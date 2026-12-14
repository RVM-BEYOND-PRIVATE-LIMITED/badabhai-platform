import type {
  MaskedResumeResult,
  RevealResult,
  UnlockContactWire,
  UnlockResult,
} from "./contracts";
import { insufficientCreditsMessage } from "./unlock-quotes";

/**
 * PURE response → view-state mapping for the unlock + masked-reveal UI (mirrors
 * apps/web's unlock-view.ts). This is the security-load-bearing module where the
 * NO-ORACLE guarantee is enforced (XB-C): every "unavailable" cause maps to the
 * SAME view with the SAME message. Adding a cause-specific branch here would
 * reverse the guarantee and is a defect. No I/O, no React, no secrets — unit-tested.
 */

/** The single neutral unlock message — identical for EVERY deny cause (XB-C). */
export const NEUTRAL_UNLOCK_MESSAGE =
  "Unavailable — this applicant can't be unlocked right now. The reason is intentionally not disclosed (no consent, capped, no credits, and already-unlocked all look identical).";

/** The single neutral routed-contact-reveal message (plain words, #2585 — no "routed"). */
export const NEUTRAL_CONTACT_MESSAGE =
  "Unavailable — this contact can't be opened right now. The reason is intentionally not disclosed (no consent, expired, capped all look identical).";

/** The single neutral masked-reveal message (WAITING masked-resume shim). */
export const NEUTRAL_REVEAL_MESSAGE =
  "Unavailable — this applicant's masked resume can't be shown right now. The reason is intentionally not disclosed.";

/**
 * The LIVE reveal view — a ROUTED contact handle ONLY. There is deliberately NO
 * phone/number/name field on this type, so a raw phone is a COMPILE error here, not
 * a review miss (the no-raw-phone guarantee is structural, ADR-0010 F-4 / XB-E).
 */
export type ContactView =
  | {
      kind: "routed";
      /** Opaque, non-reversible, expiring relay handle — NEVER a phone. */
      relayHandle: string;
      channel: "in_app_relay" | "proxy_number";
      expiresAt: string;
    }
  | { kind: "unavailable"; message: string };

/** Routed → routed view; EVERY neutral reveal response → the SAME unavailable view. */
export function mapContactResult(result: RevealResult): ContactView {
  if ("relay_handle" in result) {
    return {
      kind: "routed",
      relayHandle: result.relay_handle,
      channel: result.channel,
      expiresAt: result.expires_at,
    };
  }
  return { kind: "unavailable", message: NEUTRAL_CONTACT_MESSAGE };
}

export type UnlockView =
  | {
      kind: "granted";
      unlockId: string;
      expiresAt: string;
      /** #2750 — when this grant was opened, for the couldn't-reach 7-day window. */
      grantedAt?: string;
      /** #2747 — null = open for good (no "until" date); absent = an older server. */
      openUntil?: string | null;
      creditsCharged?: number;
    }
  | {
      kind: "insufficient";
      creditsNeeded: number;
      creditsAvailable: number;
      message: string;
    }
  | { kind: "week_limit"; message: string }
  | { kind: "daily_limit"; dailyLimit: number; message: string }
  | { kind: "unavailable"; message: string };

/** #2747 — what the contact read says. It carries the name and number for display only. */
export type ContactLookupView =
  | {
      kind: "contact";
      fullName: string | null;
      phone: string;
      openedAt: string | null;
    }
  /** The one neutral deny (HTTP 200) — show nothing new, give no reason. */
  | { kind: "unavailable" }
  /** The route is not there for this company (404): keep today's opened screen. */
  | { kind: "off" }
  /** The hourly disclosure cap (429) — polite, no cause. */
  | { kind: "limited" };

export type RevealView =
  | {
      kind: "masked";
      disclosureId: string;
      /**
       * Masked initials only — e.g. "R***** K." NEVER a full name (XB-E). OPTIONAL:
       * the LIVE disclosure wire has no initials field (masking lives inside the PDF
       * artifact); the card renders a neutral label when absent.
       */
      displayInitials?: string;
      /** Short-TTL signed URL to the résumé. No phone in the artifact. */
      resumeUrl: string;
      expiresAt: string;
      /**
       * #3119 item 5 — `campus_own` means this is the student's OWN résumé from
       * Campus (a Campus-only application), not a masked BadaBhai PDF. It is
       * opened or downloaded; the file type is whatever Campus stored.
       */
      source?: "campus_own";
      /** #3119 item 5 — the file type Campus named (e.g. `application/pdf`). */
      contentType?: string;
    }
  /**
   * #3119 item 5 — the student applied on Campus but has no résumé link to give.
   * `retryable` is true only when Campus could not be reached, so the screen can
   * offer "Try again later".
   */
  | { kind: "not_available"; retryable: boolean }
  | { kind: "unavailable"; message: string };

/** Granted → granted view; EVERY neutral response → the SAME unavailable view. */
export function mapUnlockResult(result: UnlockResult): UnlockView {
  if ("ok" in result && result.ok === true) {
    return {
      kind: "granted",
      unlockId: result.unlockId,
      expiresAt: result.expiresAt,
      openUntil: result.openUntil,
      ...(result.creditsCharged === undefined
        ? {}
        : { creditsCharged: result.creditsCharged }),
    };
  }
  if (result.status === "insufficient_credits") {
    return {
      kind: "insufficient",
      creditsNeeded: result.creditsNeeded,
      creditsAvailable: result.creditsAvailable,
      message: insufficientCreditsMessage(result.creditsNeeded, result.creditsAvailable),
    };
  }
  if (result.status === "worker_unavailable_this_week") {
    return {
      kind: "week_limit",
      message: "This worker isn't available this week. Try again in a few days.",
    };
  }
  if (result.status === "daily_limit_reached") {
    return {
      kind: "daily_limit",
      dailyLimit: result.dailyLimit,
      message: `You've opened ${result.dailyLimit} contacts today. You can open more tomorrow.`,
    };
  }
  return { kind: "unavailable", message: NEUTRAL_UNLOCK_MESSAGE };
}

/** A contact read → its view. `404` is `off` (today's screen); the neutral body is `unavailable`. */
export function mapContactLookup(result: UnlockContactWire | { off: true }): ContactLookupView {
  if ("off" in result) return { kind: "off" };
  if ("ok" in result && result.ok === true) {
    return {
      kind: "contact",
      fullName: result.full_name,
      phone: result.phone,
      openedAt: result.opened_at,
    };
  }
  return { kind: "unavailable" };
}

/**
 * Disclosed → masked view (initials + link, NO phone); the new Campus "not
 * available" answer → its own typed view; every neutral deny → the SAME
 * unavailable view.
 */
export function mapRevealResult(result: MaskedResumeResult): RevealView {
  if ("ok" in result && result.ok === true) {
    return {
      kind: "masked",
      disclosureId: result.disclosureId,
      displayInitials: result.displayInitials,
      resumeUrl: result.resumeUrl,
      expiresAt: result.expiresAt,
      ...(result.source === undefined ? {} : { source: result.source }),
      ...(result.contentType === undefined ? {} : { contentType: result.contentType }),
    };
  }
  if ("status" in result && result.status === "resume_not_available") {
    return { kind: "not_available", retryable: result.retryable };
  }
  return { kind: "unavailable", message: NEUTRAL_REVEAL_MESSAGE };
}
