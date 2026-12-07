import { requireCapability } from "../../../../lib/auth";
import { PageHeader } from "../../../../components/page-header";
import { EraseContactForm } from "./erase-contact-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Erase a drive-request contact" };

/**
 * #3156 — erase one campus-drive request's contact person (DPDP).
 *
 * A campus-drive request gives RVM's Campus a copy of the company's contact person. When that
 * person asks BadaBhai to erase their details and has no BadaBhai login, an admin erases them
 * here. The request itself stays; Campus drops its copy on its next pull.
 *
 * Gated on `manage_companies`, the route's own guard (super_admin + ops_admin). Support and
 * analyst never see the door; the server would answer 403 if they did. This screen never shows
 * the contact's details — the route returns ids only, and the admin already has the request id.
 */
export default async function EraseDriveContactPage() {
  await requireCapability("manage_companies");

  return (
    <div className="page page--reading">
      <PageHeader
        back={{ href: "/companies", label: "Companies" }}
        title="Erase a drive-request contact"
        description="Remove the contact person from one campus-drive request, on their own request."
        info={
          <>
            <p>
              Only the contact&apos;s name and phone are removed. The drive request keeps its
              dates, status and Campus reference, which belong to the company and the placement
              team.
            </p>
            <p>
              Campus reads the contact as empty on its next pull and drops its own copy. The
              erasure cannot be undone.
            </p>
          </>
        }
      />

      <section className="panel" aria-labelledby="erase-contact-heading">
        <div className="panel__head">
          <h2 className="panel__title" id="erase-contact-heading">
            Erase a contact
          </h2>
          <p className="panel__sub">
            The admin API has no list or search for drive requests, so enter the id you already
            hold.
          </p>
        </div>
        <EraseContactForm />
      </section>
    </div>
  );
}
