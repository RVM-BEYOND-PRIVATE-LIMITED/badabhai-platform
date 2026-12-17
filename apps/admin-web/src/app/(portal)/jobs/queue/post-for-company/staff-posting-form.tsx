"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { ACTION_ICON, Icon } from "@badabhai/icons";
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
import type { PostingTradeChoices } from "../../../../../lib/posting-trade-choices";
import type { PostableCompany } from "../../../../../lib/staff-posting";
import { PublishStaffDraft } from "../../[id]/publish-staff-draft";
import {
  createStaffPostingAction,
  searchPostableCompaniesAction,
  type StaffPostingOutcome,
} from "./actions";

/** The job just created. `maybeLive`: a publish got no clear answer, so only the job page knows. */
interface CreatedJob {
  postingId: string;
  orgLabel: string;
  hasTrade: boolean;
  state: "draft" | "maybeLive" | "live";
}

const CREATED_LINK: Readonly<Record<CreatedJob["state"], string>> = {
  draft: "Open the draft job",
  maybeLive: "Open the job to check",
  live: "Open the live job",
};

function createdText({ orgLabel, hasTrade, state }: CreatedJob): string {
  if (state === "live") {
    return `The job is live in the name of ${orgLabel}. The company is emailed if it has an address.`;
  }
  if (state === "maybeLive") {
    return `The job for ${orgLabel} may already be live. Open it to check before publishing again.`;
  }
  return hasTrade
    ? `Draft created for ${orgLabel}. It is not live yet: publish it now, or leave it for the company.`
    : `Draft created for ${orgLabel} without a trade, so it can't be published from here. The company picks a trade, then publishes it.`;
}

/** No answer at all (offline, or a deploy mid-session). */
const SEARCH_UNANSWERED = "Couldn't reach BadaBhai. Try the search again.";

/** What the picker calls a company: its name, or its id when no name was disclosed. */
const companyLabel = (company: PostableCompany) => company.name ?? company.id;

const PAY_TYPES = [
  { value: "in_hand", label: "In hand (monthly)" },
  { value: "ctc", label: "CTC" },
  { value: "stipend", label: "Stipend" },
] as const;

/**
 * #3118 — the staff "post for a company" form. The job is a DRAFT in the company's account, so no
 * payment is taken here. Once it is created, #3274 offers "Publish now"; the company can also
 * publish it from its own list.
 *
 * No company is chosen for the operator: with publish one click away, a company picked by default
 * would put a job live under the wrong name.
 */
export function StaffPostingForm({
  companies,
  moreCompanies,
  searchAvailable,
  trades,
}: {
  companies: readonly PostableCompany[];
  /** More companies can be posted for than are listed: the name search finds them. */
  moreCompanies: boolean;
  /** Whether this environment can search company names at all. */
  searchAvailable: boolean;
  trades: PostingTradeChoices;
}) {
  const [options, setOptions] = useState<readonly PostableCompany[]>(companies);
  const [search, setSearch] = useState("");
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const [searching, startSearch] = useTransition();
  const [companyId, setCompanyId] = useState("");
  const [orgLabel, setOrgLabel] = useState("");
  const [roleTitle, setRoleTitle] = useState("");
  const [roleKind, setRoleKind] = useState("");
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
  const [created, setCreated] = useState<CreatedJob | null>(null);
  const [pending, startTransition] = useTransition();
  const createdRef = useRef<HTMLDivElement>(null);

  // The new job's card takes focus, and is scrolled into view with it, when it appears and again
  // when the job goes live: the "Publish now" button that held focus is gone by then.
  const createdId = created?.postingId;
  const live = created?.state === "live";
  useEffect(() => {
    if (createdId) createdRef.current?.focus();
  }, [createdId, live]);

  const venue = interviewHasVenue((interviewMode || null) as InterviewMode | null);

  function choose(id: string, from: readonly PostableCompany[]) {
    setCompanyId(id);
    const company = from.find((c) => c.id === id);
    setOrgLabel(company?.name ?? "");
  }

  function findCompany() {
    if (searching) return;
    const term = search.trim();
    setSearchNote("Searching…");
    startSearch(async () => {
      const found = await searchPostableCompaniesAction(term).catch(
        () => ({ ok: false, error: SEARCH_UNANSWERED }) as const,
      );
      if (!found.ok) {
        setSearchNote(found.error);
        return;
      }
      if (found.companies.length === 0) {
        // The list and the choice stay as they were: an empty result is not a new list.
        setSearchNote(`No active or pending company matches "${term}".`);
        return;
      }
      setOptions(found.companies);
      const only = found.companies.length === 1 ? found.companies[0] : undefined;
      choose(only?.id ?? "", found.companies);
      setSearchNote(
        only
          ? `Found ${companyLabel(only)}.`
          : found.more
            ? `Only the newest ${found.companies.length} are listed. Search for a more exact name, or choose one below.`
            : `${found.companies.length} companies listed. Choose one below.`,
      );
    });
  }

  const number = (value: string): number | undefined => {
    if (value.trim() === "") return undefined;
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  };

  function submit(event: React.FormEvent) {
    event.preventDefault();
    // Not while a search runs: its result may replace the chosen company.
    if (pending || searching) return;
    setOutcome(null);
    // An earlier draft keeps its card until a new one exists, so a refusal never drops its link.
    startTransition(async () => {
      const result = await createStaffPostingAction({
        companyId,
        orgLabel,
        roleTitle,
        ...(roleKind ? { roleKind } : {}),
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
      // No page refresh, here or after the publish: this form already holds what it shows, and a
      // refresh re-reads up to 50 company names from the admin's hourly name budget for nothing.
      if (result.ok && result.postingId) {
        setCreated({
          postingId: result.postingId,
          orgLabel,
          hasTrade: roleKind !== "",
          state: "draft",
        });
      }
    });
  }

  return (
    <section className="panel">
      <div className="panel__head">
        <div className="panel__text">
          <h2 className="panel__title">Draft a job for a company</h2>
          <p className="panel__sub">
            Publish the draft here once it is created, or leave it for the company to publish from
            its own job list. A job in a trade RVM trains then waits in the approval queue like any
            company job.
          </p>
        </div>
      </div>

      <form className="form panel__body" onSubmit={submit} aria-busy={pending}>
        <div className="bank-search">
          <label className="field">
            <span className="field__label">Find a company by name</span>
            <input
              className="field__input"
              type="search"
              value={search}
              maxLength={100}
              autoComplete="off"
              aria-describedby="company-search-note"
              disabled={!searchAvailable}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                // Enter searches; it must not submit the half-filled job form around this field.
                if (e.key !== "Enter") return;
                e.preventDefault();
                findCompany();
              }}
            />
          </label>
          <button
            type="button"
            className="btn btn--ghost"
            disabled={searching || !searchAvailable}
            onClick={findCompany}
          >
            <Icon name={ACTION_ICON.search} />
            <span>{searching ? "Searching…" : "Search"}</span>
          </button>
        </div>
        <p className="field__help" id="company-search-note" role="status">
          {searchNote ??
            (!moreCompanies
              ? "Every active and pending company is listed below."
              : searchAvailable
                ? "Only the newest companies are listed below. Search a whole word of the name to find another."
                : "Only the newest companies are listed below, and name search is not set up in this environment.")}
        </p>

        <div className="form-grid">
          <label className="field">
            <span className="field__label">Company</span>
            <select
              className="field__input"
              value={companyId}
              onChange={(e) => {
                choose(e.target.value, options);
                setOutcome(null);
              }}
              // A search may replace the choice when it lands, so none is taken while it runs.
              disabled={searching}
              required
            >
              <option value="" disabled>
                Choose a company
              </option>
              {options.map((company) => (
                <option key={company.id} value={company.id}>
                  {company.pending ? `${companyLabel(company)} (pending)` : companyLabel(company)}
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
            <span className="field__label">Trade</span>
            <select
              className="field__input"
              value={roleKind}
              aria-describedby="staff-posting-trade-help"
              onChange={(e) => setRoleKind(e.target.value)}
            >
              <option value="">Not set: the company picks it</option>
              <optgroup label="Open for posting">
                {trades.open.map((trade) => (
                  <option key={trade.value} value={trade.value}>
                    {trade.label}
                  </option>
                ))}
              </optgroup>
              {trades.ifSwitchedOn.length > 0 ? (
                <optgroup label="Newer trades (only if switched on)">
                  {trades.ifSwitchedOn.map((trade) => (
                    <option key={trade.value} value={trade.value}>
                      {trade.label}
                    </option>
                  ))}
                </optgroup>
              ) : null}
            </select>
            <span className="field__help" id="staff-posting-trade-help">
              Needed to publish the job from here. It can&rsquo;t be added later on this console.
            </span>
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
          <button className="btn btn--primary" type="submit" disabled={pending || searching}>
            {pending ? "Creating draft…" : "Create draft job"}
          </button>
        </div>
      </form>

      {/* Beside the Create button, not above the long form where its result would be off screen. */}
      {outcome ? <AdminActionResultBanner outcome={outcome} eventsLink={null} /> : null}
      {created ? (
        <div className="panel__body" ref={createdRef} tabIndex={-1}>
          <p role="status">{createdText(created)}</p>
          <div className="state__actions">
            {created.state !== "live" && created.hasTrade ? (
              <PublishStaffDraft
                postingId={created.postingId}
                orgLabel={created.orgLabel}
                onPublished={() => setCreated({ ...created, state: "live" })}
                onMaybeLive={() => setCreated({ ...created, state: "maybeLive" })}
              />
            ) : null}
            <Link className="btn btn--ghost" href={`/jobs/${created.postingId}`}>
              {CREATED_LINK[created.state]}
            </Link>
          </div>
        </div>
      ) : null}
    </section>
  );
}
