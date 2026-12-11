import { describe, expect, it } from "vitest";
import type {
  PostingTradeCatalogueRow,
  PostingTradeDetail,
} from "../posting-trades/posting-trades.service";
import { CampusTradeCatalogueSchema, CampusTradeFormSchema } from "./campus-link.contract";
import {
  canonicalJson,
  contentVersion,
  toCampusCatalogue,
  toCampusForm,
} from "./campus-trades.mapper";

const ROW: PostingTradeCatalogueRow = {
  role_kind: "cnc_turner",
  role_label: "CNC Turner",
  department: "machining",
  department_label: "Machining",
  kind: "shop_floor",
};

const DETAIL = {
  role_kind: "cnc_turner",
  role_label: "CNC Turner",
  pack_id: "qp_cnc_turning",
  match_skill_id: "mskill_cnc_turner",
  department: "machining",
  ladder: [
    {
      rung: "trainee",
      monthsFloor: "0-1",
      evidence: "ITI, helper signals",
      confirmed: false,
      priceTier: "lower",
    },
  ],
  questions: [
    {
      question_key: "turning_operation",
      prompt: "Kaunse turning operation aap karte hain?",
      answer_type: "multi_select",
      options: [
        {
          option_key: "facing_od",
          value: "facing_od",
          label: "Facing aur OD turning",
          match: false,
          match_skill_ids: [],
        },
      ],
    },
  ],
} as unknown as PostingTradeDetail;

describe("canonicalJson / contentVersion (#3204 B1)", () => {
  it("ignores key order and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: [2, 1] })).toBe(canonicalJson({ a: [2, 1], b: 1 }));
    expect(canonicalJson({ a: [1, 2] })).not.toBe(canonicalJson({ a: [2, 1] }));
    expect(contentVersion({ b: 1, a: 2 })).toBe(contentVersion({ a: 2, b: 1 }));
    expect(contentVersion({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("toCampusCatalogue (#3204 B1)", () => {
  it("answers the catalogue's rows in order, under a version of their content", () => {
    const answer = toCampusCatalogue([ROW]);
    expect(CampusTradeCatalogueSchema.safeParse(answer).success).toBe(true);
    expect(answer.trades).toEqual([ROW]);
    expect(answer.catalogue_version).toBe(contentVersion([ROW]));
  });

  it("gives the same version for the same rows, and a new one when a trade is added or relabelled", () => {
    const base = toCampusCatalogue([ROW]).catalogue_version;
    expect(toCampusCatalogue([{ ...ROW }]).catalogue_version).toBe(base);
    expect(toCampusCatalogue([{ ...ROW, role_label: "CNC Lathe" }]).catalogue_version).not.toBe(
      base,
    );
    expect(
      toCampusCatalogue([ROW, { ...ROW, role_kind: "vmc_milling", role_label: "VMC Milling" }])
        .catalogue_version,
    ).not.toBe(base);
    expect(toCampusCatalogue([]).catalogue_version).not.toBe(base);
  });
});

describe("toCampusForm (#3204 B1)", () => {
  it("maps the ladder to snake case and drops the payer form's price tier and pack id", () => {
    const answer = toCampusForm(DETAIL);
    expect(CampusTradeFormSchema.safeParse(answer).success).toBe(true);
    expect(answer.ladder).toEqual([
      { rung: "trainee", months_floor: "0-1", evidence: "ITI, helper signals", confirmed: false },
    ]);
    expect(JSON.stringify(answer)).not.toMatch(/priceTier|price_tier|pack_id/);
  });

  it("stamps the version of everything else it answers", () => {
    const { form_version, ...rest } = toCampusForm(DETAIL);
    expect(form_version).toBe(contentVersion(rest));
  });

  it("changes the version when an option changes, and only then", () => {
    const base = toCampusForm(DETAIL).form_version;
    expect(toCampusForm(structuredClone(DETAIL)).form_version).toBe(base);
    const changed = structuredClone(DETAIL);
    changed.questions[0]!.options[0]!.label = "Facing";
    expect(toCampusForm(changed).form_version).not.toBe(base);
    // A price tier is not in the answer, so changing it does not move the version.
    const priced = structuredClone(DETAIL);
    (priced.ladder[0] as { priceTier: string }).priceTier = "higher";
    expect(toCampusForm(priced).form_version).toBe(base);
  });
});
