import Link from "next/link";
import { requireCapability } from "../../../../../lib/auth";
import { can } from "../../../../../lib/auth/capabilities";
import { postingTradeChoices } from "../../../../../lib/posting-trade-choices";
import { listPostableCompanies, type PostableCompanies } from "../../../../../lib/staff-posting";
import { getTradeRelease } from "../../../../../lib/trade-release";
import { PageHeader } from "../../../../../components/page-header";
import { StaffPostingForm } from "./staff-posting-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Post for a company" };

/**
 * #3118 — staff create a job in a company's account. The job is a DRAFT, so creating it takes no
 * payment and opens nothing. The company publishes it from its own list, or the operator publishes
 * it right here (#3274).
 *
 * The picker lists `active` and `pending` companies: the ones moved from Campus stay `pending`
 * until their first sign-in (#2754), and the API accepts both.
 */
export default async function PostForCompanyPage() {
  const session = await requireCapability("manage_postings");
  const none: PostableCompanies = { companies: [], more: false, searchAvailable: true };
  let postable = none;
  if (can(session.capabilities, "read_entities")) {
    try {
      postable = await listPostableCompanies();
    } catch {
      postable = none;
    }
  }

  // Only a super admin may read the trade switches; without them the newer trades are offered
  // apart, marked as depending on the switch.
  let switchedOn: ReadonlySet<string> | null = null;
  if (can(session.capabilities, "manage_trade_release")) {
    try {
      const trades = await getTradeRelease();
      switchedOn = new Set(
        trades.filter((t) => t.release?.posting_enabled).map((t) => t.role_kind),
      );
    } catch {
      switchedOn = null;
    }
  }

  return (
    <div className="page page--reading">
      <PageHeader
        title="Post for a company"
        description="Draft a job in a company's account, then publish it now or leave it to the company."
        back={{ href: "/jobs/queue", label: "Job approval queue" }}
      />
      {postable.companies.length === 0 ? (
        <section className="panel">
          <div className="state">
            <h2 className="state__title">No company to post for</h2>
            <p className="state__body">
              A staff-posted job needs an active or pending company, and none is listed here.
              Register or reinstate one on the companies screen first.
            </p>
            <div className="state__actions">
              <Link className="btn btn--ghost" href="/companies">
                Open companies
              </Link>
            </div>
          </div>
        </section>
      ) : (
        <StaffPostingForm
          companies={postable.companies}
          moreCompanies={postable.more}
          searchAvailable={postable.searchAvailable}
          trades={postingTradeChoices(switchedOn)}
        />
      )}
    </div>
  );
}
