"use client";

import { useState, type ReactNode } from "react";
import { ACTION_ICON } from "@badabhai/icons";
import type { CompanyProfile } from "../../../lib/contracts";
import { Badge, Button } from "../../../components/ds";
import { CompanyProfileForm } from "./company-profile-form";
import { COMPANY_PROFILE_VERIFICATION_LABEL } from "./company-profile-messages";
import { companyApprovalBlockedMessage } from "../../../lib/company-approval-messages";

/**
 * #3109 — the Account company-profile panel: a READ-ONLY summary by default, with an
 * "Edit details" affordance that opens the same {@link CompanyProfileForm} in `edit` mode.
 *
 * The summary shows what the company submitted (its own record, phone masked to the last four)
 * instead of a blank re-entry form. A successful partial save re-reads the profile from the
 * PATCH response — the panel swaps straight back to the summary with the saved values.
 *
 * It draws the panel's head and body (UI revamp P4c): the page passes the head's words as
 * `children` (title + sub, in their `panel__text` wrapper) and the logo block as `logo`, and the
 * panel puts "Edit details" in the head beside them — the edit lives with the panel's title, not
 * under the last fact. While the form is open (editing, or no profile yet) the head has no button:
 * the form carries its own Save and Cancel.
 */

const VERIFICATION_TONE: Record<
  CompanyProfile["verification_status"],
  "success" | "warning" | "danger"
> = {
  pending: "warning",
  verified: "success",
  rejected: "danger",
  suspended: "danger",
};

const value = (v: string | null | undefined): string => (v && v.trim() ? v : "Not added");

const cities = (v: string[]): string => (v.length > 0 ? v.join(", ") : "Not added");

const phone = (profile: CompanyProfile): string => {
  const last4 = profile.contact?.company_phone_last4;
  return last4 ? `•••• ${last4}` : "Not added";
};

export function CompanyProfilePanel({
  profile,
  logo = null,
  children,
}: {
  profile: CompanyProfile;
  /** The company-logo block, drawn first in the body (null while logos are switched off). */
  logo?: ReactNode;
  /** The head's words: the page's title + sub, in their `panel__text` wrapper. */
  children: ReactNode;
}) {
  const [current, setCurrent] = useState(profile);
  const [editing, setEditing] = useState(false);
  const summary = current.has_profile && !editing;

  return (
    <>
      <div className="panel__head">
        {children}
        {summary ? (
          <div className="panel__actions">
            <Button
              type="button"
              variant="secondary"
              iconLeft={ACTION_ICON.edit}
              onClick={() => setEditing(true)}
            >
              Edit details
            </Button>
          </div>
        ) : null}
      </div>
      <div className="panel__body">
        {logo}
        {!current.has_profile ? (
          <CompanyProfileForm kind={current.kind} profile={current} />
        ) : editing ? (
          <CompanyProfileForm
            kind={current.kind}
            profile={current}
            mode="edit"
            onCancel={() => setEditing(false)}
            onSaved={(saved) => {
              setCurrent(saved);
              setEditing(false);
            }}
          />
        ) : (
          facts(current)
        )}
      </div>
    </>
  );
}

/**
 * The read-only facts: what the company submitted, the company phone masked to its last four. A
 * plain function, not a component, so the panel's element tree holds the list itself.
 */
function facts(current: CompanyProfile): ReactNode {
  const contact = current.contact ?? null;

  return (
    <dl className="kv">
      <dt className="kv__k">Verification</dt>
      <dd className="kv__v">
        <Badge tone={VERIFICATION_TONE[current.verification_status]} upper>
          {COMPANY_PROFILE_VERIFICATION_LABEL[current.verification_status]}
        </Badge>
        {current.verification_status !== "verified" ? (
          <p className="field__help">{companyApprovalBlockedMessage(current.verification_status)}</p>
        ) : null}
      </dd>
      <dt className="kv__k">GSTIN</dt>
      <dd className="kv__v bb-mono">{value(contact?.gst_number)}</dd>
      <dt className="kv__k">Company phone</dt>
      <dd className="kv__v bb-mono">{phone(current)}</dd>
      <dt className="kv__k">Contact person</dt>
      <dd className="kv__v">{value(contact?.contact_person)}</dd>
      <dt className="kv__k">Company email</dt>
      <dd className="kv__v">{value(contact?.company_email)}</dd>
      <dt className="kv__k">Address</dt>
      <dd className="kv__v">{value(contact?.address)}</dd>
      <dt className="kv__k">Head-office city</dt>
      <dd className="kv__v">{value(current.hq_city)}</dd>
      <dt className="kv__k">Head-office state</dt>
      <dd className="kv__v">{value(current.hq_state)}</dd>
      <dt className="kv__k">Website</dt>
      <dd className="kv__v">{value(current.website)}</dd>
      {current.kind === "employer" ? (
        <>
          <dt className="kv__k">Industry</dt>
          <dd className="kv__v">{value(current.industry)}</dd>
          <dt className="kv__k">Company size</dt>
          <dd className="kv__v">
            {current.company_size ? `${current.company_size} employees` : "Not added"}
          </dd>
          <dt className="kv__k">Hiring locations</dt>
          <dd className="kv__v">{cities(current.hiring_locations)}</dd>
        </>
      ) : (
        <>
          <dt className="kv__k">Agency type</dt>
          <dd className="kv__v">{value(current.agency_type?.replaceAll("_", " "))}</dd>
          <dt className="kv__k">Operating cities</dt>
          <dd className="kv__v">{cities(current.operating_cities)}</dd>
          <dt className="kv__k">Recruiters</dt>
          <dd className="kv__v">
            {current.recruiter_count == null ? "Not added" : String(current.recruiter_count)}
          </dd>
        </>
      )}
    </dl>
  );
}
