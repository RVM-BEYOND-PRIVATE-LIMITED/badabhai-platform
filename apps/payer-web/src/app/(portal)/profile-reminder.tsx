"use client";

import { useEffect, useState } from "react";
import { Button } from "../../components/ds";
import { InlineNotice } from "../../components/ds/feedback";
import { PortalLink } from "../../components/portal-link";

const DISMISS_KEY = "bb-company-details-reminder-dismissed";

const FIELD_LABELS: Readonly<Record<string, string>> = {
  gst_number: "GSTIN",
  phone: "company phone",
  contact_person: "contact person",
  hq_city: "head-office city",
  hq_state: "head-office state",
  industry: "industry",
  company_size: "company size",
  agency_type: "agency type",
  terms_accepted: "terms of service",
};

/**
 * #3122 — the never-blocking company-details reminder. It shows once each time the company opens
 * the app (per browser session), can be dismissed, and points at the company profile. The API
 * decides what is missing; this screen only names it.
 */
export function ProfileReminder({
  missingFields,
  movedFromCampus,
}: {
  missingFields: readonly string[];
  movedFromCampus: boolean;
}) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (missingFields.length === 0) return;
    if (sessionStorage.getItem(DISMISS_KEY) === "1") return;
    setShown(true);
  }, [missingFields.length]);

  if (!shown) return null;
  const labels = missingFields.map((field) => FIELD_LABELS[field] ?? field.replaceAll("_", " "));

  return (
    <div className="profile-reminder" role="status">
      <InlineNotice
        tone="warning"
        title={movedFromCampus ? "Finish the company details we moved from Campus" : "Finish your company details"}
        action={
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              sessionStorage.setItem(DISMISS_KEY, "1");
              setShown(false);
            }}
          >
            Dismiss
          </Button>
        }
      >
        <p>
          Please add: <strong>{labels.join(", ")}</strong>. It does not block anything — your
          postings stay live.
        </p>
        <PortalLink
          className="bb-link"
          href="/account#company-profile"
          pendingLabel="Company profile"
        >
          Go to company profile
        </PortalLink>
      </InlineNotice>
    </div>
  );
}
