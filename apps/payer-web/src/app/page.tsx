import { redirect } from "next/navigation";
import { payerAuth } from "../lib/auth";
import {
  COMPANY_PROFILE_ONBOARDING_PATH,
  needsCompanyProfile,
} from "../lib/company-profile-gate";

export const dynamic = "force-dynamic";

/**
 * Root: send a logged-in payer to the dashboard, otherwise to login. #3103 — a payer whose
 * company registration is incomplete lands on the compulsory onboarding step instead.
 */
export default async function Home() {
  const session = await payerAuth().currentSession();
  if (!session) redirect("/login");
  redirect(needsCompanyProfile(session) ? COMPANY_PROFILE_ONBOARDING_PATH : "/dashboard");
}
