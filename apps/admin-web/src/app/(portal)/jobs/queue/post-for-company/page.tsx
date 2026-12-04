import Link from "next/link";
import { requireCapability } from "../../../../../lib/auth";
import { can } from "../../../../../lib/auth/capabilities";
import { listPayers } from "../../../../../lib/entities";
import { PageHeader } from "../../../../../components/page-header";
import { StaffPostingForm } from "./staff-posting-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Post for a company" };

/**
 * #3118 — staff create a job in a company's account. The job is a DRAFT: the company publishes it
 * from its own list through the normal publish, so this screen sends no payment and opens nothing.
 */
export default async function PostForCompanyPage() {
  const session = await requireCapability("manage_postings");
  let companies: Awaited<ReturnType<typeof listPayers>>["items"] = [];
  if (can(session.capabilities, "read_entities")) {
    try {
      const page = await listPayers({ role: "employer", status: "active", limit: 50 });
      companies = page.items;
    } catch {
      companies = [];
    }
  }

  return (
    <div className="page page--reading">
      <PageHeader
        title="Post for a company"
        description="Create a draft job in a company's account; the company publishes it."
        back={{ href: "/jobs/queue", label: "Job approval queue" }}
      />
      {companies.length === 0 ? (
        <section className="panel">
          <div className="state">
            <h2 className="state__title">No active company to post for</h2>
            <p className="state__body">
              A staff-posted job needs an active company. Register or reinstate one on the
              companies screen first.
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
          companies={companies.map((company) => ({
            id: company.id,
            name: company.org_name ?? company.id,
          }))}
        />
      )}
    </div>
  );
}
