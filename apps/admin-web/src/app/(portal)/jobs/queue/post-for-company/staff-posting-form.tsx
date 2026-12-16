"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AdminActionResultBanner } from "../../../../../components/admin-action-result-banner";
import {
  POSTING_REASON_CATEGORIES,
  POSTING_VACANCY_BANDS,
} from "../../../../../lib/company-vocabulary";
import {
  EMPLOYMENT_TYPES,
  EMPLOYMENT_TYPE_LABELS,
  INTERVIEW_MODES,
  INTERVIEW_MODE_LABELS,
  interviewHasVenue,
  localInputToIso,
  type InterviewMode,
} from "../../../../../lib/job-design-vocabulary";
import { createStaffPostingAction, type StaffPostingOutcome } from "./actions";

interface CompanyOption {
  id: string;
  name: string;
}

const PAY_TYPES = [
  { value: "in_hand", label: "In hand (monthly)" },
  { value: "ctc", label: "CTC" },
  { value: "stipend", label: "Stipend" },
] as const;

/**
 * #3118 — the staff "post for a company" form. The job is a DRAFT in the company's account; the
 * company publishes it from its own list, so no payment is taken here.
 */
export function StaffPostingForm({ companies }: { companies: readonly CompanyOption[] }) {
  const router = useRouter();
  const [companyId, setCompanyId] = useState(companies[0]?.id ?? "");
  const [orgLabel, setOrgLabel] = useState(companies[0]?.name ?? "");
  const [roleTitle, setRoleTitle] = useState("");
  const [vacancyBand, setVacancyBand] = useState<string>(POSTING_VACANCY_BANDS[0] ?? "1");
  const [city, setCity] = useState("");
  const [locationLabel, setLocationLabel] = useState("");
  const [area, setArea] = useState("");
  const [payMin, setPayMin] = useState("");
  const [payMax, setPayMax] = useState("");
  const [payType, setPayType] = useState("");
  const [minExperience, setMinExperience] = useState("");
  const [maxExperience, setMaxExperience] = useState("");
  const [employmentType, setEmploymentType] = useState("");
  const [description, setDescription] = useState("");
  const [interviewMode, setInterviewMode] = useState("");
  const [interviewAddress, setInterviewAddress] = useState("");
  const [interviewAt, setInterviewAt] = useState("");
  const [reasonCategory, setReasonCategory] = useState<string>(
    POSTING_REASON_CATEGORIES[0]?.value ?? "other",
  );
  const [reasonText, setReasonText] = useState("");
  const [outcome, setOutcome] = useState<StaffPostingOutcome | null>(null);
  const [pending, startTransition] = useTransition();

  const venue = interviewHasVenue((interviewMode || null) as InterviewMode | null);

  function chooseCompany(id: string) {
    setCompanyId(id);
    const company = companies.find((c) => c.id === id);
    if (company) setOrgLabel(company.name);
    setOutcome(null);
  }

  const number = (value: string): number | undefined => {
    if (value.trim() === "") return undefined;
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  };

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending) return;
    setOutcome(null);
    startTransition(async () => {
      const result = await createStaffPostingAction({
        companyId,
        orgLabel,
        roleTitle,
        vacancyBand,
        ...(city.trim() ? { city: city.trim() } : {}),
        ...(locationLabel.trim() ? { locationLabel: locationLabel.trim() } : {}),
        ...(area.trim() ? { area: area.trim() } : {}),
        ...(number(payMin) !== undefined ? { payMin: number(payMin) } : {}),
        ...(number(payMax) !== undefined ? { payMax: number(payMax) } : {}),
        ...(payType ? { payType } : {}),
        ...(number(minExperience) !== undefined
          ? { minExperienceYears: number(minExperience) }
          : {}),
        ...(number(maxExperience) !== undefined
          ? { maxExperienceYears: number(maxExperience) }
          : {}),
        ...(employmentType ? { employmentType } : {}),
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(interviewMode ? { interviewMode } : {}),
        ...(venue && interviewAddress.trim()
          ? { interviewAddress: interviewAddress.trim() }
          : {}),
        ...(localInputToIso(interviewAt) ? { interviewAt: localInputToIso(interviewAt)! } : {}),
        reasonCategory,
        reasonText,
      });
      setOutcome(result);
      if (result.ok) router.refresh();
    });
  }

  return (
    <section className="panel">
      <div className="panel__head">
        <div className="panel__text">
          <h2 className="panel__title">Draft a job for a company</h2>
          <p className="panel__sub">
            The company publishes the draft from its own job list. A job in a trade RVM trains then
            waits in the approval queue like any company job.
          </p>
        </div>
      </div>

      {outcome ? <AdminActionResultBanner outcome={outcome} eventsLink={null} /> : null}
      {outcome?.ok && outcome.postingId ? (
        <p className="panel__body">
          <Link className="table__link" href={`/jobs/${outcome.postingId}`}>
            Open the draft job
          </Link>
        </p>
      ) : null}

      <form className="form panel__body" onSubmit={submit} aria-busy={pending}>
        <div className="form-grid">
          <label className="field">
            <span className="field__label">Company</span>
            <select
              className="field__input"
              value={companyId}
              onChange={(e) => chooseCompany(e.target.value)}
              required
            >
              {companies.map((company) => (
                <option key={company.id} value={company.id}>
                  {company.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Published as (org label)</span>
            <input
              className="field__input"
              value={orgLabel}
              maxLength={200}
              onChange={(e) => setOrgLabel(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Role title</span>
            <input
              className="field__input"
              value={roleTitle}
              maxLength={200}
              onChange={(e) => setRoleTitle(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Openings</span>
            <select
              className="field__input"
              value={vacancyBand}
              onChange={(e) => setVacancyBand(e.target.value)}
            >
              {POSTING_VACANCY_BANDS.map((band) => (
                <option key={band} value={band}>
                  {band}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">City</span>
            <input
              className="field__input"
              value={city}
              maxLength={80}
              onChange={(e) => setCity(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field__label">Area / locality</span>
            <input className="field__input" value={area} onChange={(e) => setArea(e.target.value)} />
          </label>
          <label className="field">
            <span className="field__label">Location note</span>
            <input
              className="field__input"
              value={locationLabel}
              maxLength={200}
              onChange={(e) => setLocationLabel(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field__label">Employment type</span>
            <select
              className="field__input"
              value={employmentType}
              onChange={(e) => setEmploymentType(e.target.value)}
            >
              <option value="">Not set</option>
              {EMPLOYMENT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {EMPLOYMENT_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Pay minimum (₹)</span>
            <input
              className="field__input"
              type="number"
              min={0}
              value={payMin}
              onChange={(e) => setPayMin(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field__label">Pay maximum (₹)</span>
            <input
              className="field__input"
              type="number"
              min={0}
              value={payMax}
              onChange={(e) => setPayMax(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field__label">Pay type</span>
            <select
              className="field__input"
              value={payType}
              onChange={(e) => setPayType(e.target.value)}
            >
              <option value="">Not set</option>
              {PAY_TYPES.map((type) => (
                <option key={type.value} value={type.value}>
                  {type.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Experience from (years)</span>
            <input
              className="field__input"
              type="number"
              min={0}
              max={60}
              value={minExperience}
              onChange={(e) => setMinExperience(e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field__label">Experience to (years)</span>
            <input
              className="field__input"
              type="number"
              min={0}
              max={60}
              value={maxExperience}
              onChange={(e) => setMaxExperience(e.target.value)}
            />
          </label>
        </div>

        <label className="field">
          <span className="field__label">Description</span>
          <textarea
            className="field__input"
            rows={4}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>

        <div className="form-grid">
          <label className="field">
            <span className="field__label">Interview mode</span>
            <select
              className="field__input"
              value={interviewMode}
              onChange={(e) => setInterviewMode(e.target.value)}
            >
              <option value="">Not set</option>
              {INTERVIEW_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {INTERVIEW_MODE_LABELS[mode]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Interview date and time</span>
            <input
              className="field__input"
              type="datetime-local"
              value={interviewAt}
              onChange={(e) => setInterviewAt(e.target.value)}
            />
          </label>
          {venue ? (
            <label className="field field--wide">
              <span className="field__label">Interview venue</span>
              <input
                className="field__input"
                maxLength={300}
                value={interviewAddress}
                onChange={(e) => setInterviewAddress(e.target.value)}
              />
              <span className="field__help">No phone number or email.</span>
            </label>
          ) : null}
        </div>

        <div className="form-grid">
          <label className="field">
            <span className="field__label">Reason category</span>
            <select
              className="field__input"
              value={reasonCategory}
              onChange={(e) => setReasonCategory(e.target.value)}
            >
              {POSTING_REASON_CATEGORIES.map((category) => (
                <option key={category.value} value={category.value}>
                  {category.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field field--wide">
            <span className="field__label">Reason (15–500 characters)</span>
            <textarea
              className="field__input"
              rows={2}
              maxLength={500}
              value={reasonText}
              onChange={(e) => setReasonText(e.target.value)}
              required
              minLength={15}
            />
          </label>
        </div>

        <div className="form-actions">
          <button className="btn btn--primary" type="submit" disabled={pending}>
            {pending ? "Creating draft…" : "Create draft job"}
          </button>
        </div>
      </form>
    </section>
  );
}
