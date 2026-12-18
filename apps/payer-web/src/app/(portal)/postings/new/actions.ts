"use server";

import { createPostingInputSchema, matchSelectionInputSchema } from "../../../../lib/contracts";
import { createPosting, publishPostingWithChoice } from "../../../../lib/payer-api";
import { isPayerValidationError, isPostingTradeRequired } from "../../../../lib/payer-errors";
import {
  companyNotApprovedStatus,
  type CompanyApprovalStatus,
} from "../../../../lib/company-approval-messages";
import {
  mapPostingIssues,
  postingTradeRequiredFieldErrors,
} from "../../../../lib/posting-field-errors";
import { POSTING_TRADE_REQUIRED_MESSAGE } from "../../../../lib/posting-trades";
import { reachAfterPublish } from "../../../../lib/published-reach.server";
import { workerCardGap } from "../../../../lib/worker-card-gap";
import { rethrowNavigation } from "../../../../lib/navigation-signal";

/**
 * Create-posting Server Action (PR-B). The posting is bound to the SERVER-HELD session's payer
 * (XB-A) inside `createPosting` — the client never supplies a payer id. Free through launch.
 *
 * `createPostingInputSchema` (mirrored by the form) is the AUTHORITY here: it re-validates the card
 * fields (role_kind + city/pay/experience/shift/needed_by + the screened requirement/benefit chips)
 * AND re-runs the `description` PII screen — so a client that bypasses the inline check still cannot
 * smuggle a phone/email through.
 *
 * THE workerCardGap RULE (owner ruling: CREATE + PUBLISH only) is ALSO re-run here — the server is
 * the gap authority for this action, not just the browser. A thin posting (a card with a hole) is
 * refused BEFORE anything is created, so a live posting always traces to a full card.
 *
 * TWO CALLS, ONE BUTTON (ADR-0036). `POST /payer/job-postings` creates a DRAFT (with every card
 * field); `PATCH` attaches the match skills and publishes. "Post job" is create → publish. A FAILED
 * PUBLISH IS REPORTED AS A DRAFT, NOT A FAILURE (the posting exists — a retry would create a second).
 *
 * `reached` is the published posting's reach ("Reached N workers"), read via reach-preview right
 * after the publish; null when unpublished or when that read failed (the confirmation then shows
 * no count, never a guessed one).
 *
 * #2645 — A COMPANY JOB IS ALWAYS ONE OF THE 16 TRADES (#2635). This action refuses a MISSING role,
 * a presence-only backstop: the form checks the pick against the 16 the API served, this app keeps
 * no copy of that list, and which roles are postable is the API's call (it refuses any other role
 * with a 400). The trade form always rides the create (`{}` when no chip was picked), so the
 * server derives the match set from the trade. A publish the API
 * refuses with `posting_trade_required` leaves the created draft: `tradeRequired` tells the form to
 * open that draft's edit page at its trade picker.
 */
export type CreatePostingResult =
  | {
      ok: true;
      postingId: string;
      published: boolean;
      reached: number | null;
      /** #2938 — the paid posting tap's exact checkout body, when the server sent one. */
      checkout?: { packCode: string; expectedPriceInr: number; jobPostingId: string } | null;
      /** The publish was refused for want of one of the 16 trades (#2635); the draft exists. */
      tradeRequired?: true;
      /** The publish was refused by the company approval gate (#3285/#3290); the draft exists. */
      approvalStatus?: CompanyApprovalStatus;
    }
  | {
      ok: false;
      error: string;
      /** Per-field messages from a server validation 400 (#1912), keyed by form field. */
      fieldErrors?: Record<string, string>;
    };

export async function createPostingAction(input: {
  roleKind: string;
  roleTitle: string;
  locationLabel: string;
  description: string;
  vacancies: number;
  city: string;
  area: string;
  payMin?: number;
  payMax?: number;
  payType?: string;
  minExperienceYears?: number;
  maxExperienceYears?: number;
  shift?: string;
  neededBy?: string;
  requirements: string[];
  benefits: string[];
  /** Migration 0141 — the display-only rung and the selected chip answers. */
  tradeLevel?: string;
  tradeAnswers?: Record<string, string[]>;
  matchSkillIds: string[];
  untickedRelatedIds: string[];
  /** #2938 — the button the payer tapped; absent keeps today's single publish. */
  postingChoice?: "free" | "free_plus_pack";
  surface?: "web" | "app";
}): Promise<CreatePostingResult> {
  // #2645 — no role is refused BEFORE anything is created: a job without a trade could never go
  // live. Presence only (see above); the API decides whether a given role is one of the 16.
  if (!input.roleKind) {
    return {
      ok: false,
      error: POSTING_TRADE_REQUIRED_MESSAGE,
      fieldErrors: postingTradeRequiredFieldErrors(),
    };
  }
  const parsed = createPostingInputSchema.safeParse({
    roleKind: input.roleKind || undefined,
    roleTitle: input.roleTitle,
    locationLabel: input.locationLabel || undefined,
    description: input.description || undefined,
    vacancies: input.vacancies,
    city: input.city || undefined,
    area: input.area || undefined,
    payMin: input.payMin,
    payMax: input.payMax,
    payType: input.payType,
    minExperienceYears: input.minExperienceYears,
    maxExperienceYears: input.maxExperienceYears,
    shift: input.shift,
    neededBy: input.neededBy,
    requirements: input.requirements.length > 0 ? input.requirements : undefined,
    benefits: input.benefits.length > 0 ? input.benefits : undefined,
    tradeLevel: input.tradeLevel,
    // Always the trade form (#2645): `{}` still names the trade, so the server derives the set.
    tradeAnswers: input.tradeAnswers ?? {},
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join("; ") };
  }

  // GAP RULE (create/publish only) — the server re-runs it so the browser can never bypass it.
  const gap = workerCardGap({
    roleKind: parsed.data.roleKind ?? null,
    city: parsed.data.city ?? "",
    payMin: parsed.data.payMin ?? null,
    payMax: parsed.data.payMax ?? null,
    payType: parsed.data.payType ?? null,
    expMin: parsed.data.minExperienceYears ?? null,
    expMax: parsed.data.maxExperienceYears ?? null,
    shift: parsed.data.shift ?? null,
    neededBy: parsed.data.neededBy ?? null,
    description: parsed.data.description ?? "",
    requirements: parsed.data.requirements ?? [],
    benefits: parsed.data.benefits ?? [],
  });
  if (gap !== null) {
    return { ok: false, error: `${gap.title}: ${gap.message}` };
  }

  // The match half is validated BEFORE anything is created: a posting with no match skill would
  // publish and reach nobody, so refusing here keeps "published" and "reaching someone" the same.
  const selection = matchSelectionInputSchema.safeParse({
    matchSkillIds: input.matchSkillIds,
    untickedRelatedIds: input.untickedRelatedIds,
  });
  if (!selection.success) {
    return { ok: false, error: "Pick at least one skill so workers can find this job." };
  }

  let postingId: string;
  try {
    postingId = (await createPosting(parsed.data)).id;
  } catch (e) {
    rethrowNavigation(e);
    // #1912 — the server screens the worker-visible text too (it is the authority);
    // a refused `role_title` / `description` comes back as per-field issues. Attach
    // each to the field the payer typed into instead of one generic banner.
    if (isPayerValidationError(e)) {
      const { fieldErrors, rest } = mapPostingIssues(e.issues);
      if (Object.keys(fieldErrors).length > 0) {
        return {
          ok: false,
          error: rest.join("; ") || "Check the highlighted fields.",
          fieldErrors,
        };
      }
    }
    return { ok: false, error: "Could not create the posting right now. Please retry." };
  }

  try {
    const out = await publishPostingWithChoice(
      postingId,
      selection.data,
      input.postingChoice && input.surface
        ? { choice: input.postingChoice, surface: input.surface }
        : undefined,
    );
    const published = out !== null;
    const reached = published ? await reachAfterPublish(selection.data, parsed.data.roleKind) : null;
    const checkout = out?.choice?.checkout
      ? {
          packCode: out.choice.checkout.pack_code,
          expectedPriceInr: out.choice.checkout.expected_price_inr,
          jobPostingId: out.choice.checkout.origin_job_posting_id,
        }
      : null;
    return {
      ok: true,
      postingId,
      published,
      reached,
      ...(checkout ? { checkout } : {}),
    };
  } catch (e) {
    rethrowNavigation(e);
    const approval = companyNotApprovedStatus(e);
    if (approval) {
      return { ok: true, postingId, published: false, reached: null, approvalStatus: approval };
    }
    if (isPostingTradeRequired(e)) {
      return { ok: true, postingId, published: false, reached: null, tradeRequired: true };
    }
    return { ok: true, postingId, published: false, reached: null };
  }
}

export type PostingCheckoutResult =
  | { ok: true; orderId: string; keyId: string; amount: number; currency: string }
  | { ok: false; error: string };

/** #2938 — open the paid posting tap's checkout with the server's exact origin block. */
export async function createPostingCheckoutAction(input: {
  packCode: string;
  expectedPriceInr: number;
  jobPostingId: string;
}): Promise<PostingCheckoutResult> {
  const { createCreditOrder } = await import("../../../../lib/payer-api");
  try {
    const order = await createCreditOrder({
      packCode: input.packCode,
      expectedPriceInr: input.expectedPriceInr,
      origin: "posting_flow",
      originJobPostingId: input.jobPostingId,
    });
    if (!order) return { ok: false, error: "Checkout is unavailable right now." };
    return {
      ok: true,
      orderId: order.order_id,
      keyId: order.key_id,
      amount: order.amount,
      currency: order.currency,
    };
  } catch (err) {
    rethrowNavigation(err);
    return { ok: false, error: "Couldn't start checkout. Please retry." };
  }
}
