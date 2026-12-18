import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { getPostingDetail, getPostingTradeForm, listMatchSkills } from "../../../../../lib/payer-api";
import { requirePayer } from "../../../../../lib/auth";
import type { MatchSkillWire, PostingTradeDetailWire } from "../../../../../lib/contracts";
import { TRADE_REQUIRED_PARAM, isTradeRequiredParam } from "../../../../../lib/posting-trades";
import {
  COMPANY_APPROVAL_PARAM,
  isCompanyApprovalParam,
} from "../../../../../lib/company-approval-messages";
import { readPostingTradeCatalogue } from "../../../../../lib/posting-trades.server";
import { Badge } from "../../../../../components/ds";
import { PageHeader } from "../../../../../components/page-header";
import { EditPostingForm } from "./edit-posting-form";
import { rethrowNavigation } from "../../../../../lib/navigation-signal";

export const dynamic = "force-dynamic";

/**
 * Edit-posting page (PR-B) — prefilled from the caller's OWN posting via the LIVE
 * `GET /payer/job-postings/:id` detail read (XB-A; unknown OR not-owned → neutral 404 →
 * `notFound()`). Passes the full CardFields as `initial` (both to seed the form AND to drive the
 * `clear` diff), the match vocabulary + the posting's own match selection (so the skill picker
 * prefills), and the status (draft → Publish is offered; open/paused → Save changes only).
 */

/** A count INSIDE the stored band, as the edit seed ("2-5" → 2, "1" → 1, "25+" → 26). */
function bandRepresentativeCount(band: string): number {
  if (band.endsWith("+")) {
    const n = parseInt(band, 10);
    return Number.isNaN(n) ? 1 : n + 1;
  }
  const n = parseInt(band, 10);
  return Number.isNaN(n) || n <= 0 ? 1 : n;
}

export default async function EditPostingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  /** `?trade=required` — a publish refused for want of one of the 16 trades (#2645). */
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requirePayer();
  const { id } = await params;
  const query = (await searchParams) ?? {};
  // Fail closed on a non-uuid segment BEFORE it reaches the authed API path.
  if (!z.string().uuid().safeParse(id).success) notFound();
  // Company-only: an agent's older posting is view-only (owner ruling 2026-10-01) → its details.
  if (session.role === "agent") redirect(`/postings/${id}`);
  const detail = await getPostingDetail(id);
  if (!detail) notFound();

  // The match vocabulary is only needed for the DRAFT publish picker; a fetch failure must not
  // block editing a live posting, so it degrades to an empty list (the picker simply doesn't show).
  let matchSkills: MatchSkillWire[] = [];
  try {
    matchSkills = await listMatchSkills();
  } catch (err) {
    rethrowNavigation(err);
    matchSkills = [];
  }

  // #3020 — the catalogue rows for the picker. A failure never blocks an edit of the rest of the
  // posting (an untouched role is not sent); the picker names the cause with a Retry.
  const { trades: postingTrades, problem: postingTradesProblem } =
    await readPostingTradeCatalogue();

  const { summary, card, description } = detail;
  const storedRoleKind = card.role_kind ?? null;
  const storedRoleInCatalogue = postingTrades.some(
    (trade) => trade.role_kind === storedRoleKind,
  );
  // A stored trade the catalogue no longer offers must still load (and save). Fetch its form by
  // itself; if that also fails, the form keeps the stored label/rung read-only.
  let initialTradeForm: PostingTradeDetailWire | null = null;
  if (storedRoleKind !== null && storedRoleKind !== "" && !storedRoleInCatalogue) {
    try {
      initialTradeForm = await getPostingTradeForm(storedRoleKind);
    } catch (err) {
      rethrowNavigation(err);
      initialTradeForm = null;
    }
  }
  const storedRoleLabel =
    detail.roleLabel ?? initialTradeForm?.role_label ?? storedRoleKind ?? null;

  // The page head leads the FORM column, so the card-preview rail starts beside it at the top.
  // Back to the posting by its own name — its details page's H1, and the applicants page's back
  // label: one label per destination.
  const lead = (
    <>
      <PageHeader
        back={{ href: `/postings/${id}`, label: summary.roleTitle }}
        title="Edit posting"
        description={`Change the role, location, pay, timing, chips or description for ${summary.roleTitle} — the card preview updates as you edit.`}
        status={
          summary.status === "draft" ? (
            <Badge tone="neutral" upper>
              draft
            </Badge>
          ) : undefined
        }
      />
    </>
  );

  return (
    <EditPostingForm
      // KEYED ON THE SAVED REVISION: a form seeded from an older copy of this posting (a cached
      // page restored by Back after a save, a refresh after a concurrent edit) remounts from the
      // current one instead of keeping stale values — and a stale `initial` for the clear diff.
      key={detail.updatedAt}
      payerId={session.payerId}
      postingId={id}
      status={summary.status}
      matchSkills={matchSkills}
      postingTrades={postingTrades}
      postingTradesProblem={postingTradesProblem}
      initialTradeForm={initialTradeForm}
      storedRoleLabel={storedRoleLabel}
      storedRoleInCatalogue={storedRoleInCatalogue}
      tradeRequired={isTradeRequiredParam(query[TRADE_REQUIRED_PARAM])}
      approvalBlocked={isCompanyApprovalParam(query[COMPANY_APPROVAL_PARAM])}
      matchSelection={{
        matchSkillIds: detail.matchSkillIds,
        untickedRelatedIds: detail.untickedRelatedIds,
      }}
      initial={{
        roleTitle: summary.roleTitle,
        vacanciesHint: bandRepresentativeCount(summary.vacancyBand),
        locationLabel: summary.locationLabel,
        description,
        roleKind: card.role_kind,
        city: card.city,
        area: card.area,
        payMin: card.pay_min,
        payMax: card.pay_max,
        payType: card.pay_type,
        minExperienceYears: card.min_experience_years,
        maxExperienceYears: card.max_experience_years,
        shift: card.shift,
        neededBy: card.needed_by,
        requirements: card.requirements,
        benefits: card.benefits,
        tradeLevel: detail.tradeLevel,
        tradeAnswers: detail.tradeAnswers,
      }}
      lead={lead}
    />
  );
}
