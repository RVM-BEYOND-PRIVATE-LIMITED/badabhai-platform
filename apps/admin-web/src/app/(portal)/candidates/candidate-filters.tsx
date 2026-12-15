"use client";

import { ACTION_ICON, Icon } from "@badabhai/icons";
import { FilterPanel } from "../../../components/filter-panel";
import { useUrlState } from "../../../components/use-url-state";
import type { CandidatesSummary } from "../../../lib/directory-summary";
import {
  candidateFilterChips,
  candidateFiltersToForm,
  candidateFormToFilters,
  withoutFilterChip,
  type CandidateFilterChip,
  type CandidateFacet,
  type CandidateSearchFilters,
} from "../../../lib/candidate-search-model";

/**
 * The Candidates filter panel (A7, #2577): every filter the search API accepts, with
 * human-labelled pickers built from the unfiltered summary facets. The common fields show;
 * the rest sit under "More filters" so the first row stays within reach.
 */

interface PickerOption {
  value: string;
  label: string;
  count: number;
}

export function CandidateFilters({
  filters,
  counts,
  summary,
  onApply,
}: {
  filters: CandidateSearchFilters;
  counts?: {
    by_status: CandidateFacet[];
    by_trade: CandidateFacet[];
    by_city: CandidateFacet[];
    by_profile_status: CandidateFacet[];
  };
  summary?: CandidatesSummary | null;
  onApply: (filters: CandidateSearchFilters) => void;
}) {
  const [form, setForm] = useUrlState(candidateFiltersToForm(filters), JSON.stringify(filters));

  function set(key: string, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function toggle(key: string, value: string) {
    setForm((current) => {
      const values = (current[key] ?? "")
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
      const next = values.includes(value) ? values.filter((v) => v !== value) : [...values, value];
      return { ...current, [key]: next.join(",") };
    });
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    onApply(candidateFormToFilters(form));
  }

  const field = (
    key: string,
    label: string,
    props: React.InputHTMLAttributes<HTMLInputElement> = {},
  ) => (
    <label className="field">
      <span className="field__label">{label}</span>
      <input
        className="field__input"
        value={form[key] ?? ""}
        onChange={(e) => set(key, e.target.value)}
        autoComplete="off"
        {...props}
      />
    </label>
  );

  const tri = (key: string, label: string) => (
    <label className="field">
      <span className="field__label">{label}</span>
      <select
        className="field__input"
        value={form[key] ?? ""}
        onChange={(e) => set(key, e.target.value)}
      >
        <option value="">Any</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </select>
    </label>
  );

  const select = (key: string, label: string, options: string[], labelize = (s: string) => s.replace(/_/g, " ")) => {
    const selected = form[key] ?? "";
    const selectedValues = selected.split(",").filter(Boolean);
    const known = new Set(options);
    const activeLabel = selectedValues.length > 0 ? selectedValues.map(labelize).join(" + ") : "";
    return (
      <label className="field">
        <span className="field__label">{label}</span>
        <select
          className="field__input"
          value={selected.includes(",") ? "" : selected}
          onChange={(e) => set(key, e.target.value)}
        >
          <option value="">{selectedValues.length > 0 ? `Any (${activeLabel} selected above)` : "Any"}</option>
          {selectedValues.length > 1 ? (
            <option value={selected}>{labelize(selectedValues.join(" + "))}</option>
          ) : null}
          {options.map((s) => (
            <option key={s} value={s}>
              {labelize(s)}
            </option>
          ))}
          {selectedValues
            .filter((v) => !known.has(v))
            .map((v) => (
              <option key={v} value={v}>
                {labelize(v)}
              </option>
            ))}
        </select>
      </label>
    );
  };

  const picker = (
    key: string,
    label: string,
    options: PickerOption[],
    fallback: React.InputHTMLAttributes<HTMLInputElement> = {},
  ) => {
    if (options.length === 0) return field(key, label, fallback);
    const selected = (form[key] ?? "")
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
    const selectedLabels = options.filter((o) => selected.includes(o.value)).map((o) => o.label);
    return (
      <div className="field">
        <span className="field__label" id={`cf-${key}-label`}>{label}</span>
        <details className="facet-picker">
          <summary className="field__input facet-picker__summary" aria-labelledby={`cf-${key}-label`}>
            <Icon name={ACTION_ICON.disclosure} className="disclosure__caret" />
            {selected.length > 0
              ? `${selectedLabels.length > 0 ? selectedLabels.join(", ") : `${selected.length} selected`}`
              : "Any"}
          </summary>
          <div className="facet-picker__panel">
            {options.map((option) => (
              <label key={option.value} className="facet-picker__option">
                <input
                  type="checkbox"
                  checked={selected.includes(option.value)}
                  onChange={() => toggle(key, option.value)}
                />
                <span>{option.label}</span>
                <span className="facet-picker__count">{option.count.toLocaleString("en-IN")}</span>
              </label>
            ))}
          </div>
        </details>
      </div>
    );
  };

  const chips = candidateFilterChips(filters);
  const labelledChips = chips.map((chip) => ({
    ...chip,
    label: chipLabel(chip, summary),
  }));

  return (
    <div className="bank-filters">
      <FilterPanel
        headingId="cf-heading"
        heading="Filter candidates"
        filters={candidateFiltersToForm(filters)}
      >
        <form className="filters" onSubmit={submit} role="search">
          {select("status", "Status", ["pending", "active", "suspended"], (s) => s.charAt(0).toUpperCase() + s.slice(1))}

          {picker(
            "trade_id",
            "Trade",
            (summary?.facets.trades ?? []).map((f) => ({ value: f.id, label: f.label, count: f.count })),
            { placeholder: "e.g. dom_welder" },
          )}

          {picker(
            "role_id",
            "Role",
            (summary?.facets.roles ?? []).map((f) => ({ value: f.id, label: f.label, count: f.count })),
            { placeholder: "e.g. role_tig_welder" },
          )}

          {field("min_experience_years", "Min experience (yrs)", {
            type: "number",
            min: 0,
            max: 60,
            step: 0.5,
          })}
          {field("max_experience_years", "Max experience (yrs)", {
            type: "number",
            min: 0,
            max: 60,
            step: 0.5,
          })}

          {picker(
            "state",
            "State",
            (summary?.facets.states ?? []).map((f) => ({ value: f.value, label: f.value, count: f.count })),
            { placeholder: "e.g. Maharashtra" },
          )}
          {picker(
            "city",
            "City",
            (summary?.facets.cities ?? []).map((f) => ({ value: f.value, label: f.value, count: f.count })),
            { placeholder: "e.g. Pune" },
          )}

          {select(
            "profile_status",
            "Profile",
            profileOptions(counts?.by_profile_status),
            (s) => s.replace(/_/g, " "),
          )}

          {tri("has_resume", "Has a resume")}
          {tri("employer_sharing_consent", "Sharing with employers")}
          {tri("institute_linked", "Moved student")}

          <details className="bank-filters__more">
            <summary className="btn btn--ghost btn--sm">
              <Icon name={ACTION_ICON.disclosure} className="disclosure__caret" />
              More filters
            </summary>
            <div className="filters bank-filters__more-grid">
              {picker(
                "language",
                "Language",
                (summary?.facets.languages ?? []).map((f) => ({ value: f.value, label: f.value, count: f.count })),
                { placeholder: "e.g. hindi" },
              )}
              {picker(
                "domain_id",
                "Domain",
                (summary?.facets.domains ?? []).map((f) => ({ value: f.id, label: f.label, count: f.count })),
              )}
              {picker(
                "availability_status",
                "Availability",
                (summary?.facets.availability ?? []).map((f) => ({ value: f.value, label: f.value.replace(/_/g, " "), count: f.count })),
              )}
              {picker(
                "shift_preference",
                "Shift",
                (summary?.facets.shifts ?? []).map((f) => ({ value: f.value, label: f.value.replace(/_/g, " "), count: f.count })),
              )}
              {picker(
                "education_level",
                "Education",
                (summary?.facets.education ?? []).map((f) => ({ value: f.value, label: f.value.replace(/_/g, " "), count: f.count })),
              )}
              {picker(
                "skills",
                "Skill",
                (summary?.facets.skills ?? []).map((f) => ({ value: f.value, label: f.value, count: f.count })),
                { placeholder: "e.g. TIG welding" },
              )}
              {field("role_experience_months_min", "Role experience min (months)", {
                type: "number",
                min: 0,
                max: 1200,
                step: 1,
              })}
              {field("role_experience_months_max", "Role experience max (months)", {
                type: "number",
                min: 0,
                max: 1200,
                step: 1,
              })}
              {select("form_level", "Form level", ["easy", "medium", "hard"], (s) => s.charAt(0).toUpperCase() + s.slice(1))}
              {field("last_active_from", "Active on or after (IST)", { type: "date" })}
              {field("last_active_to", "Active on or before (IST)", { type: "date" })}
              {field("registered_from", "Registered on or after (IST)", { type: "date" })}
              {field("registered_to", "Registered on or before (IST)", { type: "date" })}
              {tri("deletion_scheduled", "Deletion scheduled")}
              {tri("flagged", "Flagged")}
              {tri("is_test_account", "Test account")}
            </div>
          </details>

          <div className="filters__actions">
            <button className="btn btn--primary" type="submit">
              <Icon name={ACTION_ICON.filter} />
              Apply filters
            </button>
          </div>
        </form>
      </FilterPanel>

      <CandidateFilterChips
        chips={labelledChips}
        onRemove={(chip) => {
          const next = withoutFilterChip(filters, chip);
          setForm(candidateFiltersToForm(next));
          onApply(next);
        }}
      />
    </div>
  );
}

function chipLabel(chip: CandidateFilterChip, summary?: CandidatesSummary | null): string {
  if (chip.key === "trade_id" && chip.value) {
    const match = summary?.facets.trades.find((t) => t.id === chip.value);
    if (match) return `Trade: ${match.label}`;
  }
  if (chip.key === "role_id" && chip.value) {
    const match = summary?.facets.roles.find((r) => r.id === chip.value);
    if (match) return `Role: ${match.label}`;
  }
  if (chip.key === "domain_id" && chip.value) {
    const match = summary?.facets.domains.find((d) => d.id === chip.value);
    if (match) return `Domain: ${match.label}`;
  }
  return chip.label.replace(/_/g, " ");
}

/** The profile states known to the drawer, plus any facet value returned. */
function profileOptions(facets: CandidateFacet[] | undefined): string[] {
  const fixed = ["draft", "in_progress", "confirmed", "complete", "extracted"];
  const extra = (facets ?? []).map((f) => f.value).filter((v) => !fixed.includes(v));
  return [...fixed, ...extra];
}

/** The active filters as removable chips, with the #2577 add/remove motion. */
export function CandidateFilterChips({
  chips,
  onRemove,
}: {
  chips: readonly CandidateFilterChip[];
  onRemove: (chip: CandidateFilterChip) => void;
}) {
  if (chips.length === 0) return null;
  return (
    <ul className="chiprow bank-chips" aria-label="Active filters">
      {chips.map((chip) => (
        <li key={`${chip.key}:${chip.value ?? ""}`}>
          <button
            type="button"
            className="chip chip--action bank-chip"
            onClick={() => onRemove(chip)}
            aria-label={`Remove filter ${chip.label}`}
          >
            {chip.label}
            <span aria-hidden="true" className="bank-chip__x">
              ×
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
