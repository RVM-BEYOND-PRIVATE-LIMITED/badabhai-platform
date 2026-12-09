/**
 * #2754 item 10, #3121 — welcome credits on move day. Owner ruling 9 Dec 2026: EVERY company the
 * batch placed gets #2750's welcome credits (5) on move day, valid `validityDays` (the import's own
 * credit validity, 90 days by the 3 Dec ruling, so they end with its converted credits). The grant
 * goes through the one grant function (`WelcomeCreditsService.afterCompanyImported`, trigger
 * `company_import`): ONCE ever per company, behind the `credit_rules` switch per company (off,
 * nothing is granted: `rules_off`), and never for a barred account. #2750's verified and
 * approved-posting conditions do not apply to the move.
 *
 * The sign-up grant (`FreeTierService`) never fires for a moved company: the import creates
 * accounts with `PayersRepository.createOrGet`, not the sign-up path.
 *
 * A batch rollback takes the lot back for every account it archives (`rollback.ts`).
 *
 * The grant never fails the import: an error is the service's own `failed` outcome, and a later
 * trigger for the company retries.
 */
import type { RequestContext } from "../../common/request-context";
import type { WelcomeCreditsOutcome } from "../../credit-rules/welcome-credits.service";

export interface WelcomeOffer {
  afterCompanyImported(
    companyId: string,
    validityDays: number,
    ctx: RequestContext,
  ): Promise<WelcomeCreditsOutcome>;
}

export type WelcomeImportSummary = Partial<Record<WelcomeCreditsOutcome, number>>;

/** Offer the welcome grant to every placed company (Campus id → BadaBhai account), once each. */
export async function offerWelcomeCredits(
  welcome: WelcomeOffer,
  placedCompanies: ReadonlyMap<string, string>,
  validityDays: number,
  ctx: RequestContext,
): Promise<WelcomeImportSummary> {
  const summary: WelcomeImportSummary = {};
  for (const payerId of new Set(placedCompanies.values())) {
    const outcome = await welcome.afterCompanyImported(payerId, validityDays, ctx);
    summary[outcome] = (summary[outcome] ?? 0) + 1;
  }
  return summary;
}
