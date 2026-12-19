import { describe, it, expect } from "vitest";
import { DraftProfileSchema, type DraftProfile } from "@badabhai/ai-contracts";
import type { WorkerPackAnswer } from "@badabhai/db";
import { MACHINE_ROW_LABELS, overlayFreshCapabilityLines } from "./resume-draft-overlay";
import { TRADE_RESUME_MAPS } from "./trade-resume-map";

const PROFILE_TIME = new Date("2026-09-01T10:00:00Z");
const LATER_TIME = new Date("2026-09-18T12:00:00Z");

const BASE_DRAFT: DraftProfile = DraftProfileSchema.parse({
  skills: ["old-skill-1", "old-skill-2"],
  skill_labels: ["Old Label A", "Old Label B"],
  machines: ["old-machine-1"],
  resume_profile: {
    domain_label: "CNC",
    role_label: "Operator",
    skills: ["model-skill-1", "model-skill-2"],
    experiences: [],
    shift: null,
    current_city: null,
    preferred_locations: [],
    availability: null,
    expected_salary: null,
  },
});

function answer(over: Partial<WorkerPackAnswer>): WorkerPackAnswer {
  return {
    id: "ans-1",
    workerId: "w-1",
    chatSessionId: null,
    packId: "qp_cnc_turning",
    packVersion: 1,
    questionKey: "turning_machine",
    answerText: null,
    answerNumber: null,
    answerBool: null,
    answerOptionKeys: null,
    answerOtherText: null,
    answerOtherTextPolished: null,
    answerOtherTextPolishedDeclined: false,
    status: "answered",
    source: "form",
    answeredAt: PROFILE_TIME,
    ...over,
  } as WorkerPackAnswer;
}

/** CNC turning attributes that produce both chip and tick rows. */
const CNC_ATTRIBUTES = {
  turning_machine: ["cnc_lathe", "conventional_lathe"],
  controller_brand: ["fanuc", "siemens"],
  material_worked: ["mild_steel", "alloy_steel"],
  programming_level: "edit_program",
  drawing_reading: "gdt",
  tolerance_band: "0.02",
  sector_worked: ["automotive", "general_engg"],
  advanced_capability: ["live_tooling", "bar_feeder"],
};

describe("overlayFreshCapabilityLines", () => {
  it("returns unchanged when packId is null", () => {
    const result = overlayFreshCapabilityLines({
      draft: BASE_DRAFT,
      packAnswers: [answer({ answeredAt: LATER_TIME })],
      profileCreatedAt: PROFILE_TIME,
      packId: null,
      attributes: CNC_ATTRIBUTES,
    });
    expect(result.overlaidMachines).toBe(false);
    expect(result.overlaidSkills).toBe(false);
    expect(result.draft).toBe(BASE_DRAFT);
  });

  it("returns unchanged when no answer postdates the profile", () => {
    const result = overlayFreshCapabilityLines({
      draft: BASE_DRAFT,
      packAnswers: [answer({ answeredAt: PROFILE_TIME })],
      profileCreatedAt: PROFILE_TIME,
      packId: "qp_cnc_turning",
      attributes: CNC_ATTRIBUTES,
    });
    expect(result.overlaidMachines).toBe(false);
    expect(result.overlaidSkills).toBe(false);
    expect(result.draft).toBe(BASE_DRAFT);
  });

  it("returns unchanged when all fresh answers are unanswered", () => {
    const result = overlayFreshCapabilityLines({
      draft: BASE_DRAFT,
      packAnswers: [answer({ status: "unanswered", answeredAt: LATER_TIME })],
      profileCreatedAt: PROFILE_TIME,
      packId: "qp_cnc_turning",
      attributes: CNC_ATTRIBUTES,
    });
    expect(result.overlaidMachines).toBe(false);
    expect(result.overlaidSkills).toBe(false);
    expect(result.draft).toBe(BASE_DRAFT);
  });

  it("overlays machines and skills when answers postdate the profile", () => {
    const result = overlayFreshCapabilityLines({
      draft: BASE_DRAFT,
      packAnswers: [answer({ answeredAt: LATER_TIME })],
      profileCreatedAt: PROFILE_TIME,
      packId: "qp_cnc_turning",
      attributes: CNC_ATTRIBUTES,
    });
    expect(result.overlaidMachines).toBe(true);
    expect(result.overlaidSkills).toBe(true);
    expect(result.draft.machines).not.toEqual(BASE_DRAFT.machines);
    expect(result.draft.skill_labels).not.toEqual(BASE_DRAFT.skill_labels);
    expect(result.draft.machines.length).toBeGreaterThan(0);
    expect(result.draft.skill_labels.length).toBeGreaterThan(0);
  });

  it("includes Controller values in the machines line", () => {
    const result = overlayFreshCapabilityLines({
      draft: BASE_DRAFT,
      packAnswers: [answer({ answeredAt: LATER_TIME })],
      profileCreatedAt: PROFILE_TIME,
      packId: "qp_cnc_turning",
      attributes: CNC_ATTRIBUTES,
    });
    // Controller_brand values (fanuc, siemens) appear in chip/tick rows
    // labelled "Controllers", which feeds the machines line.
    const allMachines = result.draft.machines.join(" ");
    expect(allMachines).toContain("Fanuc");
    expect(allMachines).toContain("Siemens");
  });

  it("excludes fact rows from both lines", () => {
    const result = overlayFreshCapabilityLines({
      draft: BASE_DRAFT,
      packAnswers: [answer({ answeredAt: LATER_TIME })],
      profileCreatedAt: PROFILE_TIME,
      packId: "qp_cnc_turning",
      attributes: CNC_ATTRIBUTES,
    });
    // Fact rows (single measurements like tolerance_band) produce no chips/ticks.
    // The skill and machine lines should not contain raw tolerance values.
    const allText = [...result.draft.machines, ...result.draft.skill_labels].join(" ");
    expect(allText).not.toContain("0.02");
  });

  it("clears resume_profile.skills when skills overlay fires", () => {
    const result = overlayFreshCapabilityLines({
      draft: BASE_DRAFT,
      packAnswers: [answer({ answeredAt: LATER_TIME })],
      profileCreatedAt: PROFILE_TIME,
      packId: "qp_cnc_turning",
      attributes: CNC_ATTRIBUTES,
    });
    expect(result.draft.resume_profile).not.toBeNull();
    expect(result.draft.resume_profile!.skills).toEqual([]);
  });

  it("does not touch resume_profile.skills when no skills overlay", () => {
    // Empty attributes → no capability rows → no overlay
    const result = overlayFreshCapabilityLines({
      draft: BASE_DRAFT,
      packAnswers: [answer({ answeredAt: LATER_TIME })],
      profileCreatedAt: PROFILE_TIME,
      packId: "qp_cnc_turning",
      attributes: {},
    });
    expect(result.overlaidMachines).toBe(false);
    expect(result.overlaidSkills).toBe(false);
    expect(result.draft.resume_profile!.skills).toEqual([
      "model-skill-1",
      "model-skill-2",
    ]);
  });

  it("preserves other draft fields unchanged", () => {
    const result = overlayFreshCapabilityLines({
      draft: BASE_DRAFT,
      packAnswers: [answer({ answeredAt: LATER_TIME })],
      profileCreatedAt: PROFILE_TIME,
      packId: "qp_cnc_turning",
      attributes: CNC_ATTRIBUTES,
    });
    expect(result.draft.canonical_trade_id).toBe(BASE_DRAFT.canonical_trade_id);
    expect(result.draft.education).toEqual(BASE_DRAFT.education);
    expect(result.draft.domain_label).toBe(BASE_DRAFT.domain_label);
    expect(result.draft.role_label).toBe(BASE_DRAFT.role_label);
    expect(result.draft.resume_profile!.domain_label).toBe("CNC");
    expect(result.draft.resume_profile!.role_label).toBe("Operator");
  });

  it("deduplicates values across chip and tick rows", () => {
    // A value appearing in both chip and tick rows should appear only once.
    const result = overlayFreshCapabilityLines({
      draft: BASE_DRAFT,
      packAnswers: [answer({ answeredAt: LATER_TIME })],
      profileCreatedAt: PROFILE_TIME,
      packId: "qp_cnc_turning",
      attributes: CNC_ATTRIBUTES,
    });
    const allSkills = result.draft.skill_labels;
    expect(allSkills.length).toBe(new Set(allSkills).size);
  });

  it("handles a mix of stale and fresh answers", () => {
    const result = overlayFreshCapabilityLines({
      draft: BASE_DRAFT,
      packAnswers: [
        answer({ answeredAt: PROFILE_TIME }),           // stale
        answer({ answeredAt: LATER_TIME }),             // fresh → triggers overlay
      ],
      profileCreatedAt: PROFILE_TIME,
      packId: "qp_cnc_turning",
      attributes: CNC_ATTRIBUTES,
    });
    expect(result.overlaidSkills).toBe(true);
  });

  it("returns unchanged for an unmapped packId", () => {
    const result = overlayFreshCapabilityLines({
      draft: BASE_DRAFT,
      packAnswers: [answer({ answeredAt: LATER_TIME })],
      profileCreatedAt: PROFILE_TIME,
      packId: "qp_welding",
      attributes: CNC_ATTRIBUTES,
    });
    // qp_welding has no entry in TRADE_RESUME_MAPS → buildTradeCapabilityRows
    // returns empty chip/tick/fact → no overlay.
    expect(result.overlaidMachines).toBe(false);
    expect(result.overlaidSkills).toBe(false);
    expect(result.draft).toBe(BASE_DRAFT);
  });

  it("puts a welder's equipment on the Machines line, not under Skills (#2257)", () => {
    const result = overlayFreshCapabilityLines({
      draft: BASE_DRAFT,
      packAnswers: [answer({ packId: "qp_welding_trade", answeredAt: LATER_TIME })],
      profileCreatedAt: PROFILE_TIME,
      packId: "qp_welding_trade",
      attributes: { welding_equipment: ["tig_machine"], welding_process: ["tig"] },
    });
    expect(result.draft.machines).toEqual(["TIG set"]);
    expect(result.draft.skill_labels).not.toContain("TIG set");
  });
});

describe("MACHINE_ROW_LABELS — the split stays true to the trade maps (#2257)", () => {
  /** Chip/tick rows only: fact rows never reach either text line. */
  const listRows = TRADE_RESUME_MAPS.flatMap((map) =>
    map.capability
      .filter((row) => row.kind !== "fact")
      .map((row) => ({ packId: map.pack_id, label: row.label })),
  );

  it("names only labels some trade's sheet actually prints", () => {
    const printed = new Set(listRows.map((row) => row.label));
    for (const label of MACHINE_ROW_LABELS) expect(printed.has(label), label).toBe(true);
  });

  it("gives every trade with a machine question a Machines-line row", () => {
    // The exceptions ask no machine question at all: a draughtsman's software and an
    // inspector's instruments are capability, not machines. A new trade must land on one side.
    // Track A #4: a 3D designer's software is capability the same way — the seat is not a
    // machine the worker runs.
    const NO_MACHINE_QUESTION = new Set([
      "qp_cad_drafting",
      "qp_quality_inspection",
      "qp_cad_design_3d",
      // Phase 2 #6: a PLC technician's brand is a platform he programs, not a machine he runs.
      "qp_plc_automation",
      // Phase 2 #7: an EDM is a machine, so this trade DOES print a Machines line.
      // Phase 2 #10: a supervisor's machines are a COUNT under his charge, not machines he runs.
      "qp_production_supervisor",
      // #3012 Wave 1 desk trades whose capability is method, not equipment: a quality
      // engineer's instruments are capability the inspector's way; a process engineer's
      // processes and software the draughtsman's and PLC's way; an NPD engineer's parts, a
      // PPC engineer's plants and a purchase engineer's categories are scope, not machines.
      "qp_quality_engineer",
      "qp_process_engineer",
      "qp_npd_engineer",
      "qp_ppc",
      "qp_purchase",
      // #3016 Wave 2 lab / instrument trades whose capability is measurement, not equipment:
      // a calibration technician's masters, a material lab's testers and an instrumentation
      // technician's instruments are capability the inspector's way.
      "qp_calibration",
      "qp_material_lab",
      "qp_instrumentation",
      // #3017 Wave 3 desk trades whose capability is scope, not equipment: safety sites,
      // project types, sales lines, store types, dispatch functions, CAE domains and piping
      // software are capability the draughtsman's and PLC's way. Service equipment IS equipment,
      // so qp_service_engineer DOES print a Machines line.
      "qp_safety_ehs",
      "qp_project_site",
      "qp_technical_sales",
      "qp_stores",
      "qp_dispatch_logistics",
      "qp_cae_fea",
      "qp_piping_design",
      // #3278: desk trades whose capability is software and project types, not equipment.
      "qp_civil_structural_design",
      "qp_architectural_design",
    ]);
    for (const { pack_id } of TRADE_RESUME_MAPS) {
      const hasMachineRow = listRows.some(
        (row) => row.packId === pack_id && MACHINE_ROW_LABELS.has(row.label),
      );
      expect(hasMachineRow, pack_id).toBe(!NO_MACHINE_QUESTION.has(pack_id));
    }
  });
});
