import { createHash } from "node:crypto";
import type { z } from "zod";
import type {
  PostingTradeCatalogueRow,
  PostingTradeDetail,
} from "../posting-trades/posting-trades.service";
import type { CampusTradeCatalogueSchema, CampusTradeFormSchema } from "./campus-link.contract";

/**
 * #3204 B1 — the Campus profile form's view of the posting catalogue. The rows come from
 * `PostingTradesService`, the same code the company posting form reads; this file only shapes them
 * for Campus and stamps each answer with its version.
 *
 * THE VERSION IS THE CONTENT. `catalogue_version` / `form_version` are the sha256 of the answer's
 * canonical JSON (keys sorted, arrays in order), so every server gives the same string for the same
 * answer, a restart changes nothing, and any change a student could see changes it. Campus stores it
 * with each answer (ADR-0067 amendment of 11 Dec 2026: "answers carry the catalogue version").
 *
 * The ladder drops the payer form's `priceTier` (owner ruling Q12): the unlock price tier is a
 * company matter, and an answer never carries data its reader does not need.
 */

type CampusCatalogue = z.input<typeof CampusTradeCatalogueSchema>;
type CampusForm = z.input<typeof CampusTradeFormSchema>;

/** JSON with every object's keys sorted, recursively. Arrays keep their order. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** sha256 hex of the canonical JSON. */
export function contentVersion(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

export function toCampusCatalogue(rows: readonly PostingTradeCatalogueRow[]): CampusCatalogue {
  const trades = rows.map((row) => ({
    role_kind: row.role_kind,
    role_label: row.role_label,
    department: row.department,
    department_label: row.department_label,
    kind: row.kind,
  }));
  return { catalogue_version: contentVersion(trades), trades };
}

export function toCampusForm(detail: PostingTradeDetail): CampusForm {
  const body = {
    role_kind: detail.role_kind,
    role_label: detail.role_label,
    department: detail.department,
    match_skill_id: detail.match_skill_id,
    ladder: detail.ladder.map((rung) => ({
      rung: rung.rung,
      months_floor: rung.monthsFloor,
      evidence: rung.evidence,
      confirmed: rung.confirmed,
    })),
    questions: detail.questions.map((q) => ({
      question_key: q.question_key,
      prompt: q.prompt,
      answer_type: q.answer_type,
      options: q.options.map((o) => ({
        option_key: o.option_key,
        value: o.value,
        label: o.label,
        match: o.match,
        match_skill_ids: [...o.match_skill_ids],
      })),
    })),
  };
  return { ...body, form_version: contentVersion(body) };
}
