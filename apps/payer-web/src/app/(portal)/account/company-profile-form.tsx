"use client";

import { useState, useTransition } from "react";
import type { FormEvent } from "react";
import { useRouter } from "next/navigation";
import { e164PhoneSchema } from "@badabhai/validators";
import {
  AGENCY_TYPES,
  COMPANY_SIZE_BANDS,
  GSTIN_RE,
  type AgencyType,
  type CompanyProfile,
  type CompanySizeBand,
} from "../../../lib/contracts";
import { Button, Checkbox, Input, Select, Toast } from "../../../components/ds";
import { useToast } from "../../../components/ds/toast-provider";
import { usePortalNavigation } from "../../../components/portal-navigation";
import { saveCompanyProfileAction } from "./company-profile-actions";
import {
  COMPANY_PROFILE_CONTACT_ON_FILE,
  COMPANY_PROFILE_GSTIN_ON_FILE,
  COMPANY_PROFILE_SAVED,
} from "./company-profile-messages";

/**
 * Self-serve company registration form (#3098).
 *
 * Prefills the NON-PII fields the API returns (website, HQ, industry/size or agency kind/cities,
 * hiring/operating locations). GSTIN, company phone, contact person, address and company email
 * are WRITE-ONLY: the API returns presence flags only, so those inputs start blank every time
 * and must be re-entered to save (the backend requires GSTIN/phone/contact).
 *
 * Client validation mirrors the backend DTO for inline UX; the server is the authority. The
 * only differential message is a duplicate-GSTIN 409, which the action hands back to keep the
 * form resend-friendly; every other failure is one neutral message.
 */

export interface CompanyProfileFormProps {
  kind: "employer" | "agent";
  profile: CompanyProfile;
  /**
   * #3103 — where to continue after a successful save. The ONBOARDING screen passes the
   * dashboard: the destination's server render re-reads `/payer/me` (fresh, `no-store`), so the
   * completed registration is seen and the gate lets the payer through. The /account EDIT surface
   * omits it and stays on the page (refresh in place).
   */
  successHref?: string;
}

interface FormValues {
  gstNumber: string;
  phone: string;
  contactPerson: string;
  address: string;
  website: string;
  email: string;
  hqCity: string;
  hqState: string;
  industry: string;
  companySize: string;
  hiringLocations: string;
  agencyType: string;
  operatingCities: string;
  recruiterCount: string;
  termsAccepted: boolean;
}

type FieldErrors = Partial<Record<keyof FormValues, string>>;

const GSTIN_ERROR = "Enter a valid 15-character GSTIN, e.g. 22AAAAA0000A1Z5.";
const PHONE_ERROR = "Enter a valid phone number, e.g. +919876543210.";
const CONTACT_ERROR = "Enter the contact person’s name (2–100 characters).";
const HQ_CITY_ERROR = "Enter the head-office city (2–100 characters).";
const HQ_STATE_ERROR = "Enter the head-office state (2–100 characters).";
const WEBSITE_ERROR = "Enter a valid website URL starting with http:// or https://.";
const EMAIL_ERROR = "Enter a valid email address.";
const INDUSTRY_ERROR = "Enter your industry (2–100 characters).";
const SIZE_ERROR = "Choose your company size.";
const AGENCY_TYPE_ERROR = "Choose your agency type.";
const RECRUITER_ERROR = "Enter a whole number of recruiters (0–100,000).";
const TERMS_ERROR = "Accept the terms of service and privacy policy to continue.";

/** Field id used for the first-invalid focus move. */
const FIELD_ID: Record<keyof FormValues, string> = {
  gstNumber: "company-profile-gstin",
  phone: "company-profile-phone",
  contactPerson: "company-profile-contact",
  address: "company-profile-address",
  website: "company-profile-website",
  email: "company-profile-email",
  hqCity: "company-profile-hq-city",
  hqState: "company-profile-hq-state",
  industry: "company-profile-industry",
  companySize: "company-profile-size",
  hiringLocations: "company-profile-hiring-locations",
  agencyType: "company-profile-agency-type",
  operatingCities: "company-profile-operating-cities",
  recruiterCount: "company-profile-recruiter-count",
  termsAccepted: "company-profile-terms",
};

function initialValues(profile: CompanyProfile): FormValues {
  return {
    gstNumber: "",
    phone: "",
    contactPerson: "",
    address: "",
    website: profile.website ?? "",
    email: "",
    hqCity: profile.hq_city ?? "",
    hqState: profile.hq_state ?? "",
    industry: profile.industry ?? "",
    companySize: profile.company_size ?? "",
    hiringLocations: profile.hiring_locations.join(", "),
    agencyType: profile.agency_type ?? "",
    operatingCities: profile.operating_cities.join(", "),
    recruiterCount: profile.recruiter_count == null ? "" : String(profile.recruiter_count),
    termsAccepted: false,
  };
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isRecruiterCount(value: string): boolean {
  if (!/^\d+$/.test(value)) return false;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 100_000;
}

function splitCities(value: string): string[] {
  return value
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function validate(values: FormValues, kind: "employer" | "agent"): FieldErrors {
  const errors: FieldErrors = {};
  if (!GSTIN_RE.test(values.gstNumber.trim().toUpperCase())) errors.gstNumber = GSTIN_ERROR;
  if (!e164PhoneSchema.safeParse(values.phone.trim()).success) errors.phone = PHONE_ERROR;
  if ([...values.contactPerson.trim()].length < 2 || values.contactPerson.trim().length > 100) {
    errors.contactPerson = CONTACT_ERROR;
  }
  if ([...values.hqCity.trim()].length < 2 || values.hqCity.trim().length > 100) {
    errors.hqCity = HQ_CITY_ERROR;
  }
  if ([...values.hqState.trim()].length < 2 || values.hqState.trim().length > 100) {
    errors.hqState = HQ_STATE_ERROR;
  }
  if (values.website.trim() && !isHttpUrl(values.website.trim())) errors.website = WEBSITE_ERROR;
  if (values.email.trim() && !isEmail(values.email.trim())) errors.email = EMAIL_ERROR;
  if (kind === "employer") {
    if ([...values.industry.trim()].length < 2 || values.industry.trim().length > 100) {
      errors.industry = INDUSTRY_ERROR;
    }
    if (!COMPANY_SIZE_BANDS.includes(values.companySize as CompanySizeBand)) {
      errors.companySize = SIZE_ERROR;
    }
  } else {
    if (!AGENCY_TYPES.includes(values.agencyType as AgencyType)) {
      errors.agencyType = AGENCY_TYPE_ERROR;
    }
    if (values.recruiterCount.trim() && !isRecruiterCount(values.recruiterCount.trim())) {
      errors.recruiterCount = RECRUITER_ERROR;
    }
  }
  if (!values.termsAccepted) errors.termsAccepted = TERMS_ERROR;
  return errors;
}

function buildPayload(values: FormValues, kind: "employer" | "agent") {
  const common = {
    gst_number: values.gstNumber.trim().toUpperCase(),
    phone: values.phone.trim(),
    contact_person: values.contactPerson.trim(),
    hq_city: values.hqCity.trim(),
    hq_state: values.hqState.trim(),
    website: values.website.trim() || null,
    address: values.address.trim() || undefined,
    email: values.email.trim() || undefined,
    terms_accepted: true as const,
  };
  if (kind === "employer") {
    const cities = splitCities(values.hiringLocations);
    return {
      ...common,
      industry: values.industry.trim(),
      company_size: values.companySize as CompanySizeBand,
      ...(cities.length > 0 ? { hiring_locations: cities } : {}),
    };
  }
  const cities = splitCities(values.operatingCities);
  return {
    ...common,
    agency_type: values.agencyType as AgencyType,
    ...(cities.length > 0 ? { operating_cities: cities } : {}),
    ...(values.recruiterCount.trim()
      ? { recruiter_count: Number(values.recruiterCount.trim()) }
      : {}),
  };
}

export function CompanyProfileForm({ kind, profile, successHref }: CompanyProfileFormProps) {
  const router = useRouter();
  const { navigate } = usePortalNavigation();
  const toast = useToast();
  const [values, setValues] = useState<FormValues>(initialValues(profile));
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function setField<K extends keyof FormValues>(key: K, value: FormValues[K]) {
    setValues((prev) => ({ ...prev, [key]: value }));
    if (fieldErrors[key]) setFieldErrors((prev) => ({ ...prev, [key]: undefined }));
    if (error) setError(null);
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const errors = validate(values, kind);
    setFieldErrors(errors);
    const firstInvalid = (Object.keys(errors) as (keyof FormValues)[])[0];
    if (firstInvalid) {
      if (typeof document !== "undefined") {
        document.getElementById(FIELD_ID[firstInvalid])?.focus();
      }
      return;
    }

    const payload = buildPayload(values, kind);
    startTransition(async () => {
      const res = await saveCompanyProfileAction(payload);
      if (res.ok) {
        toast.show({ tone: "success", message: COMPANY_PROFILE_SAVED });
        // Write-only fields are not echoed back, so clear them; keep non-PII values on screen.
        setValues((prev) => ({
          ...prev,
          gstNumber: "",
          phone: "",
          contactPerson: "",
          address: "",
          email: "",
          termsAccepted: false,
        }));
        // Onboarding continues into the portal (cued navigation); the edit surface stays and
        // refreshes in place.
        if (successHref) {
          navigate(successHref, { pendingLabel: "Dashboard", replace: true, refresh: true });
        } else {
          router.refresh();
        }
      } else {
        if (res.duplicateGstin) {
          setFieldErrors((prev) => ({ ...prev, gstNumber: res.error }));
        }
        setError(res.error);
      }
    });
  }

  const gstHint = profile.has_gstin ? COMPANY_PROFILE_GSTIN_ON_FILE : undefined;
  const contactHint = profile.has_company_contact
    ? COMPANY_PROFILE_CONTACT_ON_FILE
    : undefined;

  return (
    <form className="form" onSubmit={onSubmit} noValidate>
      <div className="form__section">
        <p className="form__legend">Registration</p>
        <Input
          id={FIELD_ID.gstNumber}
          label="GSTIN"
          value={values.gstNumber}
          error={fieldErrors.gstNumber}
          hint={gstHint ?? "15 characters. Stored encrypted; we never show it back."}
          autoComplete="off"
          onChange={(e) => setField("gstNumber", e.target.value)}
        />
        <Input
          id={FIELD_ID.phone}
          label="Company phone"
          type="tel"
          inputMode="tel"
          placeholder="+91…"
          value={values.phone}
          error={fieldErrors.phone}
          hint={contactHint ?? "Stored encrypted; only a presence flag is shown back."}
          autoComplete="tel"
          onChange={(e) => setField("phone", e.target.value)}
        />
        <Input
          id={FIELD_ID.contactPerson}
          label="Contact person"
          value={values.contactPerson}
          error={fieldErrors.contactPerson}
          hint="The HR or company contact we can reach."
          autoComplete="name"
          onChange={(e) => setField("contactPerson", e.target.value)}
        />
        <Input
          id={FIELD_ID.hqCity}
          label="Head-office city"
          value={values.hqCity}
          error={fieldErrors.hqCity}
          autoComplete="address-level2"
          onChange={(e) => setField("hqCity", e.target.value)}
        />
        <Input
          id={FIELD_ID.hqState}
          label="Head-office state"
          value={values.hqState}
          error={fieldErrors.hqState}
          autoComplete="address-level1"
          onChange={(e) => setField("hqState", e.target.value)}
        />
      </div>

      <div className="form__section">
        <p className="form__legend">Optional details</p>
        <Input
          id={FIELD_ID.website}
          label="Website"
          optional
          type="url"
          placeholder="https://"
          value={values.website}
          error={fieldErrors.website}
          autoComplete="url"
          onChange={(e) => setField("website", e.target.value)}
        />
        <Input
          id={FIELD_ID.email}
          label="Company email"
          optional
          type="email"
          value={values.email}
          error={fieldErrors.email}
          hint="Stored encrypted; never shown back."
          autoComplete="email"
          onChange={(e) => setField("email", e.target.value)}
        />
        <Input
          id={FIELD_ID.address}
          label="Address"
          optional
          value={values.address}
          error={fieldErrors.address}
          hint="Stored encrypted; never shown back."
          autoComplete="street-address"
          onChange={(e) => setField("address", e.target.value)}
        />
      </div>

      {kind === "employer" ? (
        <div className="form__section">
          <p className="form__legend">Company hiring</p>
          <Input
            id={FIELD_ID.industry}
            label="Industry"
            value={values.industry}
            error={fieldErrors.industry}
            onChange={(e) => setField("industry", e.target.value)}
          />
          <Select
            id={FIELD_ID.companySize}
            label="Company size"
            value={values.companySize}
            error={fieldErrors.companySize}
            onChange={(e) => setField("companySize", e.target.value)}
          >
            <option value="">Select a band</option>
            {COMPANY_SIZE_BANDS.map((band) => (
              <option key={band} value={band}>
                {band} employees
              </option>
            ))}
          </Select>
          <Input
            id={FIELD_ID.hiringLocations}
            label="Hiring locations"
            optional
            value={values.hiringLocations}
            error={fieldErrors.hiringLocations}
            hint="Comma-separated cities. Defaults to your head-office city."
            onChange={(e) => setField("hiringLocations", e.target.value)}
          />
        </div>
      ) : (
        <div className="form__section">
          <p className="form__legend">Agency operations</p>
          <Select
            id={FIELD_ID.agencyType}
            label="Agency type"
            value={values.agencyType}
            error={fieldErrors.agencyType}
            onChange={(e) => setField("agencyType", e.target.value)}
          >
            <option value="">Select a type</option>
            {AGENCY_TYPES.map((type) => (
              <option key={type} value={type}>
                {type.replaceAll("_", " ")}
              </option>
            ))}
          </Select>
          <Input
            id={FIELD_ID.operatingCities}
            label="Operating cities"
            optional
            value={values.operatingCities}
            error={fieldErrors.operatingCities}
            hint="Comma-separated cities. Defaults to your head-office city."
            onChange={(e) => setField("operatingCities", e.target.value)}
          />
          <Input
            id={FIELD_ID.recruiterCount}
            label="Recruiters"
            optional
            inputMode="numeric"
            value={values.recruiterCount}
            error={fieldErrors.recruiterCount}
            onChange={(e) => setField("recruiterCount", e.target.value)}
          />
        </div>
      )}

      <div className="form__section">
        <Checkbox
          id={FIELD_ID.termsAccepted}
          name="terms_accepted"
          checked={values.termsAccepted}
          onChange={(e) => setField("termsAccepted", e.target.checked)}
          label="I accept BadaBhai’s terms and privacy policy."
        />
        {fieldErrors.termsAccepted ? (
          <p className="bb-field__error" role="alert">
            {fieldErrors.termsAccepted}
          </p>
        ) : null}
      </div>

      <div className="form-actions">
        <Button type="submit" iconLeft="floppy-disk" disabled={pending} loading={pending}>
          {pending ? "Saving…" : "Save company profile"}
        </Button>
      </div>

      <div aria-live="polite" className="form-status">
        {error ? (
          <Toast tone="danger" title="Couldn’t save">
            {error}
          </Toast>
        ) : null}
      </div>
    </form>
  );
}
