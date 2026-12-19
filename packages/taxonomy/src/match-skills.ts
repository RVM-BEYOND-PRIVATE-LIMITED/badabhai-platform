/**
 * @badabhai/taxonomy — Matching V1 SKILL vocabulary (the `mskill_*` id space).
 *
 * CEO-ratified "BadaBhai Matching Algorithm V1" (2026-07-30). V1 draws a hard line
 * that the pre-V1 vocabulary blurred:
 *
 *   SKILL      = what a company POSTS A JOB FOR. Role-level. It is the ONLY thing
 *                matched on. That is this file (`mskill_*`).
 *   ATTRIBUTE  = what a worker can DO on the shop floor (turning, GD&T, Fanuc,
 *                micrometer). Shown on a profile, NEVER matched. That is the
 *                existing operation-level `SKILL_CORPUS` (`skill_*`) — untouched.
 *
 * A NEW id space is minted on purpose: `mskill_*` cannot collide with `skill_*`
 * (corpus attributes), `role_*` (canonical occupations) or `trade_*`. Every existing
 * export in this package keeps its id and its spelling — this file is ADDITIVE ONLY.
 *
 * IMMUTABILITY: an `mskill_*` id is permanent and never reused (same discipline as
 * ADR-0030 SG-5 for `skill_*`). The list grows; entries are appended, never renamed
 * and never reordered.
 *
 * PURE DATA. No PII, no clock, no I/O. Consumed by the deterministic
 * `@badabhai/match-engine` — never produced or read by an LLM (CLAUDE.md §2 #4).
 */

import type { TradeKey } from "./enums";
import type { IndustryId, RoleId } from "./index";
import type { SkillDomainId, SkillSource, SkillStatus } from "./skill-corpus";

/**
 * One V1 match skill — a postable, role-level job title, and a `skill` row with
 * `kind='match_skill'`.
 *
 * SHAPE FOLLOWS `SkillSeed` (skill-corpus.ts), NOT the `{id, name}` `TaxonomyNode`
 * convention: match skills and corpus attributes seed the SAME `skill` table, so they
 * must speak the same field names. `domain_id` and `source` are NOT NULL there.
 *
 * `source` is `"rvm"` for the whole vocabulary and that is not a placeholder. The spec
 * is explicit that this list and its relations are "curated by Akshit / RVM
 * instructors — trade truth, not engineering judgment". Labelling it `esco`/`onet`/
 * `nco` would claim a standards lineage it does not have.
 */
export interface MatchSkillSeed {
  skillId: string;
  labelEn: string;
  labelHi: string | null;
  industryId: IndustryId;
  domainId: SkillDomainId;
  source: SkillSource;
  status: SkillStatus;
}

/**
 * The V1 match-skill vocabulary.
 *
 * APPEND ONLY. Ordering is authoritative for nothing except readability, but the
 * ids are permanent, so entries are never removed and never re-spelled.
 *
 * `status` is `"active"` on every entry, deliberately. The corpus marks the
 * trade-widening skills `provisional`, but that flag is about CANONICALIZATION
 * confidence — how safely a free-text phrase resolves to the id. This is a different
 * question: "can a company post this vacancy today?", and for every entry the answer
 * is yes. Nothing reads `skill.status` on the match path today, so the risk runs one
 * way: a future `WHERE status = 'active'` would silently hide a postable trade.
 *
 * `labelHi` is `null` throughout — we have no ratified Hindi labels for these yet, and
 * the corpus records an absent label as `null` rather than an English fallback.
 */
export const MATCH_SKILLS = [
  // ---- CNC / machining family (the launch wedge) ----
  {
    skillId: "mskill_cnc_turner",
    labelEn: "CNC Turner",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-machining",
    source: "rvm",
    status: "active",
  },
  {
    skillId: "mskill_vmc_operator",
    labelEn: "VMC Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "vmc-machining",
    source: "rvm",
    status: "active",
  },
  {
    // `vmc-machining` names the VERTICAL centre specifically, so filing an HMC hand
    // there would mislabel him. `cnc-machining` is the general machining domain the
    // corpus already uses for turning/drilling/boring — the honest home for the
    // horizontal sibling until an `hmc-machining` slug earns its place.
    skillId: "mskill_hmc_operator",
    labelEn: "HMC Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-machining",
    source: "rvm",
    status: "active",
  },
  {
    skillId: "mskill_cnc_setter_operator",
    labelEn: "CNC Setter-Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-machining",
    source: "rvm",
    status: "active",
  },
  {
    skillId: "mskill_cnc_programmer",
    labelEn: "CNC Programmer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-programming",
    source: "rvm",
    status: "active",
  },
  {
    skillId: "mskill_cam_programmer",
    labelEn: "CAM Programmer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-programming",
    source: "rvm",
    status: "active",
  },
  {
    skillId: "mskill_cnc_grinding_operator",
    labelEn: "CNC Grinding Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "grinding",
    source: "rvm",
    status: "active",
  },
  {
    // The GENERIC CNC operator — names no machine family ON PURPOSE (same rationale as
    // `role_cnc_operator`, TD94): it is the honest landing spot for a worker or a job
    // that says only "CNC operator", and it must never displace a stated specialisation.
    // `general-machining` is the corpus's own occupation-anchor domain — an exact fit.
    skillId: "mskill_cnc_operator_general",
    labelEn: "CNC Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },

  // ---- Welding family ----
  {
    skillId: "mskill_mig_welder",
    labelEn: "MIG Welder",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "welding",
    source: "rvm",
    status: "active",
  },
  {
    skillId: "mskill_tig_welder",
    labelEn: "TIG Welder",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "welding",
    source: "rvm",
    status: "active",
  },
  {
    skillId: "mskill_arc_welder",
    labelEn: "Arc Welder",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "welding",
    source: "rvm",
    status: "active",
  },

  // ---- Fitting / quality ----
  {
    skillId: "mskill_fitter",
    labelEn: "Fitter",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fitting-assembly",
    source: "rvm",
    status: "active",
  },
  {
    skillId: "mskill_quality_inspector",
    labelEn: "Quality Inspector",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "metrology-quality",
    source: "rvm",
    status: "active",
  },

  // ---- Adjacent trades already carried by ROLES. Each sits in the SAME skill-domain
  // ---- as its corpus occupation anchor (`skill_plumber_occupation` etc.), so the
  // ---- domain-scoped search sees one consistent neighbourhood per trade.
  {
    skillId: "mskill_plumber",
    labelEn: "Plumber",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fitting-assembly",
    source: "rvm",
    status: "active",
  },
  {
    skillId: "mskill_carpenter",
    labelEn: "Carpenter",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fitting-assembly",
    source: "rvm",
    status: "active",
  },
  {
    // Middle Way E0 (Q3, owner-approved 2026-10-31): the generic ID meant 2D+3D
    // conflated. This row is now the 2D CAD Draughtsman (relabel only — the ID is
    // permanent); the 3D CAD Designer is APPENDED at the end of this list (like
    // #2022) so every earlier id keeps its position. Same bench: a design-desk
    // posting names the same floor.
    skillId: "mskill_designer",
    labelEn: "2D CAD Draughtsman",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-programming",
    source: "rvm",
    status: "active",
  },
  {
    skillId: "mskill_interior_designer",
    labelEn: "Interior Designer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-programming",
    source: "rvm",
    status: "active",
  },

  // ---- Quick commerce ----
  {
    // The founder's own worked example (E1): a man who rode for a quick-commerce
    // platform AND ran a CNC lathe. Without this id his delivery history has nowhere
    // to live, and the "delivery months contribute nothing to a factory job" rule is
    // untestable. It is a REAL row, not an illustration.
    //
    // `last-mile-delivery` is MINTED for him (skill-corpus.ts) rather than borrowing a
    // machining slug — see the note there.
    skillId: "mskill_delivery_rider",
    labelEn: "Delivery Rider",
    labelHi: null,
    industryId: "ind_quick_commerce",
    domainId: "last-mile-delivery",
    source: "rvm",
    status: "active",
  },

  // ---- Trades with a role form and, until #2022, no match skill ----
  // OWNER RULING (Prakash, 2026-10-06, #2022): mint one postable skill per trade form that
  // derived nothing. APPENDED, so every earlier id keeps its position.
  //
  // PACK-ONLY TODAY. None of these has a `role_*` or a corpus `skill_*` that bridges to it, so the
  // only path that derives one is the worker's own pack answers (`PACK_ANSWER_SKILLS`, which may
  // name these ids directly for exactly that reason — see the rules there). A free-text chat
  // worker does not reach them yet; that needs a role or an attribute bridge (a separate change).
  //
  // DOMAINS ARE BORROWED, NOT MINTED. `domain_id` is the legacy 11-slug metadata (ADR-0030). A
  // match skill carries no aliases, so the domain-scoped ANN never reads it for these rows. A new
  // slug ("electrical", "coating") would be a cross-package change — the 11-slug scope is part of
  // the `ai-contracts` skill-search body — for no retrieval effect. Each row takes the nearest
  // honest bench, stated where it is not obvious.
  {
    // A manual lathe / mill / drill / shaper hand. Kept SEPARATE from CNC Turner and VMC Operator
    // so a shop posting for manual work can target him without also reaching every CNC hand. The
    // corpus's occupation-anchor domain, the one the generic CNC operator uses.
    skillId: "mskill_conventional_machinist",
    labelEn: "Conventional Machinist",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    // Press tools, dies, jigs and gauges, built on the tool room's grinders, EDM and mills.
    skillId: "mskill_tool_die_maker",
    labelEn: "Tool & Die Maker",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    skillId: "mskill_sheet_metal_worker",
    labelEn: "Sheet Metal Worker",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },
  {
    // Metal forming only (owner ruling R4-a, 2026-09-24): moulding is not a press operator's.
    skillId: "mskill_press_operator",
    labelEn: "Press Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },
  {
    // Powder and liquid spray coating. `fabrication` is the bench the coated parts come off.
    skillId: "mskill_painter_coater",
    labelEn: "Painter / Powder Coater",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },
  {
    skillId: "mskill_maintenance_technician",
    labelEn: "Maintenance Technician",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "maintenance",
    source: "rvm",
    status: "active",
  },
  {
    // Plant electrical: panels, motors, drives, cabling. On a factory floor that work sits in the
    // maintenance department, which is the bench this borrows.
    skillId: "mskill_industrial_electrician",
    labelEn: "Industrial Electrician",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "maintenance",
    source: "rvm",
    status: "active",
  },
  {
    skillId: "mskill_assembly_line_worker",
    labelEn: "Assembly Line Worker",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fitting-assembly",
    source: "rvm",
    status: "active",
  },
  {
    // Middle Way E0 (Q3, owner-approved 2026-10-30): the generic Designer ID meant
    // 2D+3D conflated. The `mskill_designer` row now names the 2D draughtsman; this
    // APPENDED row is the 3D CAD Designer — parts, assemblies and surfacing in SolidWorks/Creo/
    // NX/CATIA, not 2D drafting. Appended (like #2022) so every earlier id keeps
    // its position, including the Q1-era first-18 slice the audit tests pin.
    // Related to the 2D draughtsman (same desk, either direction) but NOT merged:
    // a posting for GA drawings must not reach a surfacing modeller on the
    // strength of one shared word.
    skillId: "mskill_3d_designer",
    labelEn: "3D CAD Designer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-programming",
    source: "rvm",
    status: "active",
  },
  {
    // CEO Launch Pack v1 (RULED 2026-11-02, reconciled): the trade's permanent ID is
    // `mskill_cad_designer_3d`. `mskill_3d_designer` above (E0) stays live — the live
    // qp_cad_drafting 3D chips reach through it, and "never rename" forbids moving
    // them. The two are paired below (same trade, old/new IDs); the future
    // qp_cad_design_3d pack derives this ID directly (Track A #4). Same bench.
    skillId: "mskill_cad_designer_3d",
    labelEn: "3D CAD Designer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-programming",
    source: "rvm",
    status: "active",
  },
  {
    // CEO Launch Pack v1 (RULED 2026-11-02, reconciled): ONE welder trade. The three
    // process IDs above stay live (existing derivations reference them; "never
    // rename"), all related to this umbrella below; new assignments go here.
    // "No new assignments" to mig/tig/arc from this change forward.
    skillId: "mskill_welder",
    labelEn: "Welder",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "welding",
    source: "rvm",
    status: "active",
  },
  {
    // CEO Launch Plan Pack v1, Phase 2 #6 (sheet 14): the PLC / Automation Technician —
    // ladder logic, HMI/SCADA, VFD/servo and commissioning on automated lines and SPMs.
    // APPENDED, never inserted. The maintenance bench, beside the electrician it grows out
    // of. PAIRED by the CEO pack v2 ruling (section 5) with the electrician, instrumentation
    // and Robot Operator — the #2022 "deliberately unpaired" note below names the change.
    skillId: "mskill_plc_automation_tech",
    labelEn: "PLC / Automation Technician",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "maintenance",
    source: "rvm",
    status: "active",
  },
  {
    // CEO Launch Plan Pack v1, Phase 2 #7 (sheet 16): the EDM / Wire-cut Operator — wire-cut,
    // sinker and hole-drill EDM, from wire threading to programming. APPENDED, never inserted.
    // PAIRED by the CEO pack v2 ruling (section 5) with Tool & Die.
    skillId: "mskill_edm_wirecut_operator",
    labelEn: "EDM / Wire-cut Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-programming",
    source: "rvm",
    status: "active",
  },
  {
    // CEO Launch Plan Pack v1, Phase 2 #9 (sheet 22): the Injection-Moulding Operator / Setter —
    // runs, sets and optimises the plastics moulding machine. APPENDED, never inserted. Filed
    // under `fabrication` beside the press operator (no plastics skill domain exists, and the
    // painter set the precedent of a non-sheet-metal bench there). PAIRED by the CEO pack v2
    // ruling (section 5) with Blow Moulding, Extrusion and Rubber.
    skillId: "mskill_imm_operator",
    labelEn: "Injection Moulding Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },
  {
    // CEO Launch Plan Pack v1, Phase 2 #8 (sheet 17): the Heat-Treatment Technician — hardening,
    // carburising, nitriding, induction and annealing. APPENDED, never inserted. PAIRED by the
    // CEO pack v2 ruling (section 5) with Material Testing / Met Lab.
    skillId: "mskill_heat_treatment_tech",
    labelEn: "Heat-Treatment Technician",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },
  {
    // CEO Launch Plan Pack v1, Phase 2 #10 (sheet 23): the Production Supervisor — the shift,
    // section or line across trades. APPENDED, never inserted. Filed under the
    // `general-machining` OCCUPATION ANCHOR domain: supervision is an occupation, not a bench
    // technique, and no supervision domain exists. PAIRED by the CEO pack v2 ruling (section 5)
    // with the Production Engineer — the desk trade it promotes across to.
    skillId: "mskill_production_supervisor",
    labelEn: "Production Supervisor",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    // CEO Launch Plan Pack v1, Phase 2 #11 (sheet 19): the Foundry / Forging Operator — sand and
    // shell moulding, core making, melting, die casting, fettling and hammer / press / upset
    // forging. APPENDED, never inserted. PAIRED by the CEO pack v2 ruling (section 5) with
    // Foundry / Casting, Die Casting and Forging; kept as a legacy label, no new worker is
    // given it.
    skillId: "mskill_foundry_forging_operator",
    labelEn: "Foundry / Forging Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },

  // ---- CEO pack v2 (RULED 2026-11-23): one skill per NEW trade (#3001) ----
  // APPENDED, never inserted, so every earlier id keeps its position. PACK-ONLY like the
  // #2022 mint: no role or corpus attribute bridges to them yet, so the only path that
  // derives one is the worker's own pack answers (PACK_ANSWER_SKILLS, #3011).
  // DOMAINS ARE BORROWED, NOT MINTED (same discipline as #2022): `domain_id` is the legacy
  // 11-slug metadata with no retrieval effect for these rows. Machining trades take
  // `cnc-machining` (the general machining domain); fabrication, metrology-quality and
  // maintenance take their trade bench; desk trades and operators take the
  // `general-machining` occupation anchor (the production-supervisor precedent).
  {
    // T18: gear cutting, Hobbing and shaping included.
    skillId: "mskill_gear_cutting_operator",
    labelEn: "Gear Cutting Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T19: horizontal boring on HBMs.
    skillId: "mskill_boring_machine_operator",
    labelEn: "Boring Machine Operator (HBM)",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T20: honing, broaching and special-purpose machines.
    skillId: "mskill_spm_finishing_operator",
    labelEn: "Honing / Broaching / SPM Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T21: CNC router and engraving, ArtCAM included.
    skillId: "mskill_cnc_router_operator",
    labelEn: "CNC Router / Engraving Operator (ArtCAM)",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T22: structural fabrication and fitting.
    skillId: "mskill_fabricator",
    labelEn: "Fabricator / Structural Fitter",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },
  {
    // T23: tube bending and roll forming.
    skillId: "mskill_tube_bending_operator",
    labelEn: "Tube Bending / Roll Forming Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },
  {
    // T24: the foundry half of the split — casting, melting and fettling. The legacy
    // `mskill_foundry_forging_operator` stays live and related; new workers go here.
    skillId: "mskill_foundry_operator",
    labelEn: "Foundry / Casting Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },
  {
    // T25: pressure and gravity die casting.
    skillId: "mskill_die_casting_operator",
    labelEn: "Die Casting Operator (PDC / GDC)",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },
  {
    // T26: the forging half of the split — hammer, press and upset forging.
    skillId: "mskill_forging_operator",
    labelEn: "Forging Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },
  {
    // T28: plating and surface treatment.
    skillId: "mskill_plating_operator",
    labelEn: "Plating / Surface Treatment Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },
  {
    // T30: blow moulding.
    skillId: "mskill_blow_moulding_operator",
    labelEn: "Blow Moulding Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },
  {
    // T31: plastic extrusion.
    skillId: "mskill_plastic_extrusion_operator",
    labelEn: "Plastic Extrusion Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },
  {
    // T32: rubber moulding.
    skillId: "mskill_rubber_moulding_operator",
    labelEn: "Rubber Moulding Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "fabrication",
    source: "rvm",
    status: "active",
  },
  {
    // T33: CMM operation and programming. Binds the minted entry jd_rvm_cmm_operator (#3007).
    skillId: "mskill_cmm_operator",
    labelEn: "CMM Operator / Programmer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "metrology-quality",
    source: "rvm",
    status: "active",
  },
  {
    // T34: non-destructive testing.
    skillId: "mskill_ndt_technician",
    labelEn: "NDT Technician",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "metrology-quality",
    source: "rvm",
    status: "active",
  },
  {
    // T35: calibration and the metrology lab.
    skillId: "mskill_calibration_technician",
    labelEn: "Calibration / Metrology Lab Technician",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "metrology-quality",
    source: "rvm",
    status: "active",
  },
  {
    // T36: material testing and the metallurgy lab.
    skillId: "mskill_material_lab_technician",
    labelEn: "Material Testing / Met Lab Technician",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "metrology-quality",
    source: "rvm",
    status: "active",
  },
  {
    // T37: QA / QC / SQA engineering.
    skillId: "mskill_quality_engineer",
    labelEn: "Quality Engineer (QA / QC / SQA)",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "metrology-quality",
    source: "rvm",
    status: "active",
  },
  {
    // T39: robot operation and teaching.
    skillId: "mskill_robot_operator_programmer",
    labelEn: "Robot Operator / Programmer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "maintenance",
    source: "rvm",
    status: "active",
  },
  {
    // T40: instrumentation.
    skillId: "mskill_instrumentation_technician",
    labelEn: "Instrumentation Technician",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "maintenance",
    source: "rvm",
    status: "active",
  },
  {
    // T41: refrigeration and air conditioning.
    skillId: "mskill_hvac_rac_technician",
    labelEn: "Refrigeration & AC (HVAC) Technician",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "maintenance",
    source: "rvm",
    status: "active",
  },
  {
    // T42: boiler, compressor, DG and ETP utilities. Holds the licence gate.
    skillId: "mskill_utility_operator",
    labelEn: "Utility Operator (Boiler / Compressor / DG / ETP)",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "maintenance",
    source: "rvm",
    status: "active",
  },
  {
    // T43: maintenance engineering, a desk trade on the maintenance bench.
    skillId: "mskill_maintenance_engineer",
    labelEn: "Maintenance Engineer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "maintenance",
    source: "rvm",
    status: "active",
  },
  {
    // T44: field and machine service.
    skillId: "mskill_service_engineer",
    labelEn: "Service Engineer (Field / Machine Service)",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "maintenance",
    source: "rvm",
    status: "active",
  },
  {
    // T46: production engineering.
    skillId: "mskill_production_engineer",
    labelEn: "Production Engineer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T47: process and manufacturing engineering.
    skillId: "mskill_process_engineer",
    labelEn: "Process / Manufacturing Engineer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T48: new product development.
    skillId: "mskill_npd_engineer",
    labelEn: "NPD / Development Engineer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T49: safety and EHS. Related to nothing, by ruling (a statutory role nothing
    // substitutes for) — the only match skill with a curated empty set.
    skillId: "mskill_safety_officer",
    labelEn: "Safety / EHS Officer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T50: project and site engineering.
    skillId: "mskill_project_site_engineer",
    labelEn: "Project / Site Engineer (Mechanical)",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T51: technical sales and application engineering.
    skillId: "mskill_technical_sales_engineer",
    labelEn: "Technical Sales / Application Engineer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T52: production planning and control.
    skillId: "mskill_ppc_engineer",
    labelEn: "PPC / Production Planning Engineer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T53: stores.
    skillId: "mskill_store_keeper",
    labelEn: "Store Keeper / Stores Executive",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T54: purchase and vendor development.
    skillId: "mskill_purchase_engineer",
    labelEn: "Purchase / Vendor Development Engineer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T55: dispatch and logistics.
    skillId: "mskill_dispatch_logistics_executive",
    labelEn: "Dispatch / Logistics Executive",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T56: forklift and reach truck operation.
    skillId: "mskill_forklift_operator",
    labelEn: "Forklift / Reach Truck Operator",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T57: EOT crane operation and rigging.
    skillId: "mskill_crane_operator",
    labelEn: "EOT Crane Operator / Rigger",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "general-machining",
    source: "rvm",
    status: "active",
  },
  {
    // T59: CAE and FEA analysis, on the design desk.
    skillId: "mskill_cae_analyst",
    labelEn: "CAE / FEA Analyst",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-programming",
    source: "rvm",
    status: "active",
  },
  {
    // T60: piping design and drafting, on the design desk.
    skillId: "mskill_piping_designer",
    labelEn: "Piping Designer / Draughtsman",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-programming",
    source: "rvm",
    status: "active",
  },
  {
    // T61 (#3278): civil and structural design, on the design desk.
    skillId: "mskill_civil_structural_designer",
    labelEn: "Civil / Structural Designer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-programming",
    source: "rvm",
    status: "active",
  },
  {
    // T62 (#3278): architectural and interior design, on the design desk.
    skillId: "mskill_architectural_designer",
    labelEn: "Architectural / Interior Designer",
    labelHi: null,
    industryId: "ind_industrial_manufacturing",
    domainId: "cnc-programming",
    source: "rvm",
    status: "active",
  },
] as const satisfies readonly MatchSkillSeed[];

export type MatchSkillId = (typeof MATCH_SKILLS)[number]["skillId"];

const _MATCH_SKILL_BY_ID = new Map<string, MatchSkillSeed>(MATCH_SKILLS.map((s) => [s.skillId, s]));

/** Resolve a match skill by id. `undefined` for anything outside the closed set. */
export function getMatchSkill(id: string): MatchSkillSeed | undefined {
  return _MATCH_SKILL_BY_ID.get(id);
}

/** Closed-set membership test — the boundary guard for any caller-supplied id. */
export function isMatchSkillId(value: unknown): value is MatchSkillId {
  return typeof value === "string" && _MATCH_SKILL_BY_ID.has(value);
}

/**
 * English label for a match skill. `undefined` for an unknown id — callers that must
 * always render something use `labelForTaxonomyId`, which falls back to prettifying.
 */
export function matchSkillLabel(id: string): string | undefined {
  return _MATCH_SKILL_BY_ID.get(id)?.labelEn;
}

/** The industry a match skill belongs to (drives per-industry tenure). */
export function matchSkillIndustry(id: string): IndustryId | undefined {
  return _MATCH_SKILL_BY_ID.get(id)?.industryId;
}

/** One UNORDERED adjacency between two match skills. */
export type MatchSkillRelationPair = readonly [MatchSkillId, MatchSkillId];

/**
 * RELATED SKILLS — the flat, curated, SYMMETRIC relation. THE SOURCE OF TRUTH.
 *
 * This is trade truth, owned by the RVM instructors (Akshit's team), not a computed
 * similarity: "a man who runs a VMC can run an HMC". It is flat by design — no
 * hierarchy, no distance metric, no embedding. A related match is TIER 2; an exact
 * match is TIER 1 (see `@badabhai/match-engine`).
 *
 * ONE EDGE, LISTED ONCE. The relation is undirected, so it is authored as unordered
 * pairs rather than as a directed map: a symmetric map has to be written twice and can
 * therefore be written WRONG twice. `RELATED_MATCH_SKILLS` below is DERIVED from this
 * list, so the two cannot drift, and the `skill_related` seeder expands each pair into
 * its two directed rows itself — it REJECTS a pair listed twice.
 *
 * Curating a relation means answering ONE question: "would a shop that posted A
 * seriously consider a man whose trade is B?" Where the honest answer is no, there is
 * no pair. An absent relation is a legitimate curation result, never an oversight:
 * `mskill_carpenter` has none (an interior designer specifies the work, they do not do
 * it), and `mskill_delivery_rider` has none — that emptiness is what makes E1 true
 * ("delivery months contribute nothing to a factory job"), so it must never be filled
 * in to widen reach.
 *
 * ORDERING IS PART OF THE CONTRACT: sorted within each pair and across the list, so the
 * export is byte-stable and a diff shows only what a curator actually changed. Enforced
 * in `match-skills.test.ts`, not merely asserted here.
 */
export const MATCH_SKILL_RELATION_PAIRS: readonly MatchSkillRelationPair[] = [
  // CEO Launch Pack v1 (RULED 2026-11-02, reconciled): the trade's old and new IDs
  // name one trade — a posting or worker on either reaches the other at tier 2.
  ["mskill_3d_designer", "mskill_cad_designer_3d"],
  // Middle Way E0 (Q3): 2D draughting and 3D design are one desk in both directions —
  // shops move a man between the model and the drawing and back.
  ["mskill_3d_designer", "mskill_designer"],
  // Welding family — MIG / TIG / Arc are mutually related (3 edges).
  ["mskill_arc_welder", "mskill_mig_welder"],
  ["mskill_arc_welder", "mskill_tig_welder"],
  // CEO Launch Pack v1 (RULED 2026-11-02, reconciled): ONE welder trade — each process
  // ID related to the umbrella, which new assignments go to.
  ["mskill_arc_welder", "mskill_welder"],
  // #3278: architecture design pairs with the live interior-designer skill.
  ["mskill_architectural_designer", "mskill_interior_designer"],
  // CEO pack v2 (RULED 2026-11-23, section 5): Assembly Line Worker and Fitter are
  // paired — the line station and the bench cover each other's absence.
  ["mskill_assembly_line_worker", "mskill_fitter"],
  // CEO pack v2, Plastics & Rubber: blow moulding runs beside injection moulding.
  ["mskill_blow_moulding_operator", "mskill_imm_operator"],
  ["mskill_blow_moulding_operator", "mskill_plastic_extrusion_operator"],
  // CEO pack v2, Machining: the HBM bores what the shop mills and turns.
  ["mskill_boring_machine_operator", "mskill_conventional_machinist"],
  ["mskill_boring_machine_operator", "mskill_vmc_operator"],
  // CEO pack v2, Design: 3D CAD pairs with CAE analysis and NPD, and with 2D drafting
  // (the E0 3D/2D edge above stays for the old ID).
  ["mskill_cad_designer_3d", "mskill_cae_analyst"],
  // #3278: civil/structural design shares the 3D design desk.
  ["mskill_cad_designer_3d", "mskill_civil_structural_designer"],
  ["mskill_cad_designer_3d", "mskill_designer"],
  ["mskill_cad_designer_3d", "mskill_npd_engineer"],
  // CEO pack v2, Quality & Metrology: the calibration lab pairs with CMM,
  // instrumentation and inspection.
  ["mskill_calibration_technician", "mskill_cmm_operator"],
  ["mskill_calibration_technician", "mskill_instrumentation_technician"],
  ["mskill_calibration_technician", "mskill_quality_inspector"],
  // A CAM programmer and a (CAD) designer both work the part geometry in software;
  // shops routinely move a man between the two desks.
  ["mskill_cam_programmer", "mskill_cnc_programmer"],
  // CEO pack v2, Machining: the CNC router is programmed like a mill.
  ["mskill_cam_programmer", "mskill_cnc_router_operator"],
  ["mskill_cam_programmer", "mskill_designer"],
  // #3278: civil/structural drafting reads the same 2D drawings as CAD drafting.
  ["mskill_civil_structural_designer", "mskill_designer"],
  // CEO pack v2, Quality & Metrology: the CMM room answers to inspection.
  ["mskill_cmm_operator", "mskill_quality_inspector"],
  // CNC family.
  ["mskill_cnc_grinding_operator", "mskill_cnc_operator_general"],
  ["mskill_cnc_grinding_operator", "mskill_cnc_turner"],
  // CEO pack v2, Machining: gear cutting and SPM finishing grind beside the grinder.
  ["mskill_cnc_grinding_operator", "mskill_gear_cutting_operator"],
  ["mskill_cnc_grinding_operator", "mskill_spm_finishing_operator"],
  ["mskill_cnc_operator_general", "mskill_cnc_turner"],
  // #2022. The generic CNC operator names no machine family, and the shops that post it ask for
  // "ITI Machinist or Turner", which is the manual machinist's own training. A manual-work
  // posting would also seriously consider a CNC operator who came up on a manual lathe. NOT
  // paired with CNC Turner or VMC Operator: a manual lathe or mill claim already derives those as
  // EXACT skills (#2022 point 1), so such a pair would add nothing in that direction and would
  // put every CNC hand on every manual-only posting.
  ["mskill_cnc_operator_general", "mskill_conventional_machinist"],
  ["mskill_cnc_operator_general", "mskill_hmc_operator"],
  ["mskill_cnc_programmer", "mskill_cnc_setter_operator"],
  ["mskill_cnc_setter_operator", "mskill_cnc_turner"],
  ["mskill_cnc_setter_operator", "mskill_hmc_operator"],
  ["mskill_cnc_setter_operator", "mskill_vmc_operator"],
  ["mskill_cnc_turner", "mskill_vmc_operator"],
  // CEO pack v2, Machining: gear cutting and SPM finishing are conventional machining.
  ["mskill_conventional_machinist", "mskill_gear_cutting_operator"],
  ["mskill_conventional_machinist", "mskill_spm_finishing_operator"],
  // #2022. A tool & die maker's shop work IS conventional machining (surface grinder, mill and
  // lathe in the tool room; the ITI trade teaches all three), and a tool room hiring would
  // seriously consider a skilled manual machinist. Both directions hold.
  ["mskill_conventional_machinist", "mskill_tool_die_maker"],
  // CEO pack v2, Planning & Supply Chain: the crane and the forklift share the yard.
  ["mskill_crane_operator", "mskill_forklift_operator"],
  // Design family.
  ["mskill_designer", "mskill_interior_designer"],
  // CEO pack v2, Design: piping drafting reads the same 2D drawings.
  ["mskill_designer", "mskill_piping_designer"],
  // CEO pack v2, Casting: the foundry split — casting, die casting and forging stay
  // related to each other and to the legacy live skill. No new worker is given the
  // legacy id; it only widens reach for existing rows.
  ["mskill_die_casting_operator", "mskill_foundry_forging_operator"],
  ["mskill_die_casting_operator", "mskill_foundry_operator"],
  // CEO pack v2, Planning & Supply Chain: dispatch hands the store's goods over.
  ["mskill_dispatch_logistics_executive", "mskill_store_keeper"],
  // CEO pack v2, Machining: EDM pairs with Tool & Die — the wire-cut belongs to the room.
  ["mskill_edm_wirecut_operator", "mskill_tool_die_maker"],
  // CEO pack v2, Fabrication: the fabricator welds, forms sheet and fits.
  ["mskill_fabricator", "mskill_fitter"],
  ["mskill_fabricator", "mskill_sheet_metal_worker"],
  ["mskill_fabricator", "mskill_welder"],
  // Fitting / quality / plumbing. A plumber IS a pipe fitter in the Indian trade
  // vocabulary, which is why the fitter relation is real and not a stretch.
  // #2022. A maintenance fitter (the fitter form's own `maintenance_fitting` chip) and a
  // mechanical maintenance technician do the same breakdown, bearing and gearbox work; plants
  // post the two titles for the same chair.
  ["mskill_fitter", "mskill_maintenance_technician"],
  ["mskill_fitter", "mskill_plumber"],
  ["mskill_fitter", "mskill_quality_inspector"],
  // CEO pack v2, Casting: forging pairs with the legacy live skill and the press shop.
  ["mskill_forging_operator", "mskill_foundry_forging_operator"],
  ["mskill_forging_operator", "mskill_press_operator"],
  ["mskill_foundry_forging_operator", "mskill_foundry_operator"],
  // CEO pack v2, Casting: heat treatment proves the met lab's coupons.
  ["mskill_heat_treatment_tech", "mskill_material_lab_technician"],
  // The spec's reference job: VMC Operator -> HMC · CNC Setter-Operator · CNC Turner.
  // Those three edges are (hmc,vmc) here, (setter,vmc) and (turner,vmc) above.
  ["mskill_hmc_operator", "mskill_vmc_operator"],
  // CEO pack v2, Maintenance & Automation: HVAC pairs with maintenance and utilities.
  ["mskill_hvac_rac_technician", "mskill_maintenance_technician"],
  ["mskill_hvac_rac_technician", "mskill_utility_operator"],
  // CEO pack v2, Plastics & Rubber: the injection moulder feeds blow moulding and extrusion.
  ["mskill_imm_operator", "mskill_plastic_extrusion_operator"],
  ["mskill_imm_operator", "mskill_rubber_moulding_operator"],
  // CEO pack v2, Maintenance & Automation: the electrician, the instrument tech and PLC
  // are one crew — each pairs with the other two.
  ["mskill_industrial_electrician", "mskill_instrumentation_technician"],
  ["mskill_industrial_electrician", "mskill_maintenance_technician"],
  ["mskill_industrial_electrician", "mskill_plc_automation_tech"],
  ["mskill_instrumentation_technician", "mskill_plc_automation_tech"],
  // CEO pack v2, Maintenance & Automation: the desk and the floor promote across —
  // maintenance engineer to technician, and service either way.
  ["mskill_maintenance_engineer", "mskill_maintenance_technician"],
  ["mskill_maintenance_engineer", "mskill_service_engineer"],
  ["mskill_maintenance_technician", "mskill_service_engineer"],
  ["mskill_maintenance_technician", "mskill_utility_operator"],
  // CEO pack v2, Quality & Metrology: the met lab proves NDT indications and answers
  // to inspection.
  ["mskill_material_lab_technician", "mskill_ndt_technician"],
  ["mskill_material_lab_technician", "mskill_quality_inspector"],
  ["mskill_mig_welder", "mskill_tig_welder"],
  ["mskill_mig_welder", "mskill_welder"],
  // CEO pack v2, Quality & Metrology: NDT answers to inspection.
  ["mskill_ndt_technician", "mskill_quality_inspector"],
  ["mskill_npd_engineer", "mskill_process_engineer"],
  // CEO pack v2, Casting: plating answers to the painter trade it split from.
  ["mskill_painter_coater", "mskill_plating_operator"],
  // CEO pack v2, Maintenance & Automation: the robot cell is a PLC cell — each
  // programs the other's half (see the three second-skill chips, #3011).
  ["mskill_plc_automation_tech", "mskill_robot_operator_programmer"],
  // CEO pack v2, Planning & Supply Chain: PPC pairs with production and purchase.
  ["mskill_ppc_engineer", "mskill_production_engineer"],
  ["mskill_ppc_engineer", "mskill_purchase_engineer"],
  // #2022. Both trades form sheet and strip on the same floor: the press brake is in both forms,
  // and a sheet-metal shop runs its own power presses. Each would seriously consider the other.
  ["mskill_press_operator", "mskill_sheet_metal_worker"],
  // CEO pack v2, Fabrication: the tube bender feeds the press shop.
  ["mskill_press_operator", "mskill_tube_bending_operator"],
  // CEO pack v2, Production & Engineering: process engineering is production's method arm.
  ["mskill_process_engineer", "mskill_production_engineer"],
  // CEO pack v2, Production & Engineering: the desk and the floor promote across —
  // supervisor to production engineer.
  ["mskill_production_engineer", "mskill_production_supervisor"],
  // CEO pack v2, Production & Engineering: the site engineer is service's field half.
  ["mskill_project_site_engineer", "mskill_service_engineer"],
  // CEO pack v2, Planning & Supply Chain: purchase buys what the store keeps.
  ["mskill_purchase_engineer", "mskill_store_keeper"],
  // CEO pack v2, Quality & Metrology: the quality engineer answers to inspection.
  ["mskill_quality_engineer", "mskill_quality_inspector"],
  // CEO pack v2, Production & Engineering: technical sales is service's commercial half.
  ["mskill_service_engineer", "mskill_technical_sales_engineer"],
  // CEO pack v2, Fabrication: tube bending is sheet-metal work.
  ["mskill_sheet_metal_worker", "mskill_tube_bending_operator"],
  // CEO umbrella, sorted last: TIG is one of its processes (see the arc/mig edges above).
  ["mskill_tig_welder", "mskill_welder"],
  // DELIBERATELY UNPAIRED, past and present. The #2022 electrician and assembly holds
  // are lifted by the CEO pack v2 ruling (section 5) — electrician with Maintenance,
  // assembly with Fitter — and so is the painter's isolation, paired with Plating (T28).
  // What stays empty is a curated empty set, never an oversight: `mskill_carpenter`
  // (an interior designer specifies the work, they do not do it), `mskill_delivery_rider`
  // (E1: delivery months contribute nothing to a factory job), and `mskill_safety_officer`
  // (T49: a statutory role nothing substitutes for).
];

/**
 * The directed adjacency the ENGINE reads — a skill to its related skills.
 *
 * DERIVED from `MATCH_SKILL_RELATION_PAIRS`, never hand-authored, so symmetry is a
 * property of the CONSTRUCTION rather than a promise a curator has to keep twice.
 * Every match skill appears as a key, including the ones with no relations at all, so
 * a lookup never returns `undefined`. Each list is sorted, so reach expansion is
 * byte-stable.
 */
export const RELATED_MATCH_SKILLS: Record<MatchSkillId, readonly MatchSkillId[]> = (() => {
  const adjacency = new Map<MatchSkillId, Set<MatchSkillId>>();
  for (const s of MATCH_SKILLS) adjacency.set(s.skillId, new Set<MatchSkillId>());
  for (const [a, b] of MATCH_SKILL_RELATION_PAIRS) {
    adjacency.get(a)?.add(b);
    adjacency.get(b)?.add(a);
  }
  // The cast is safe BY CONSTRUCTION — the keys come from MATCH_SKILLS, so the record
  // is exhaustive over `MatchSkillId`. `match-skills.test.ts` re-asserts that at
  // runtime rather than trusting this comment.
  const derived = {} as Record<MatchSkillId, readonly MatchSkillId[]>;
  for (const [skillId, related] of adjacency) {
    derived[skillId] = [...related].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }
  return derived;
})();

/** Related match skills for an id — `[]` for an unknown id or a curated empty set. */
export function relatedMatchSkills(id: string): readonly MatchSkillId[] {
  return isMatchSkillId(id) ? RELATED_MATCH_SKILLS[id] : [];
}

/* ------------------------------------------------------------------------- *
 * BRIDGE MAPS — today's data into the V1 vocabulary.
 *
 * These three maps are the ONLY seam between what BadaBhai already stores and what
 * V1 matches on. They are pure lookup tables: deterministic, reviewable by a trade
 * instructor, and free of any model call. When the worker record itself starts
 * carrying `mskill_*` rows, the bridges become vestigial rather than wrong.
 * ------------------------------------------------------------------------- */

/**
 * Canonical occupation (`role_*`) → the match skill a company would post for it.
 *
 * EXHAUSTIVE over `ROLES` by construction: the `Record<RoleId, …>` annotation makes a
 * newly minted role a COMPILE error here, and `match-skills.test.ts` re-asserts it at
 * runtime so the lock survives any loosening of the type.
 *
 * `role_welder` → `mskill_welder` (CEO Launch Pack v1, RULED 2026-11-02, reconciled):
 * ONE welder trade. Previously `mskill_mig_welder` (MIG as the shop-floor default,
 * carried to TIG/Arc at tier 2); now the umbrella, which is related to all three
 * processes both ways, so the reach is the same family plus the umbrella itself.
 */
export const ROLE_TO_MATCH_SKILL: Record<RoleId, MatchSkillId> = {
  role_cnc_turner_operator: "mskill_cnc_turner",
  role_vmc_operator: "mskill_vmc_operator",
  role_hmc_operator: "mskill_hmc_operator",
  role_cnc_setter_operator: "mskill_cnc_setter_operator",
  role_cnc_programmer: "mskill_cnc_programmer",
  role_cam_programmer: "mskill_cam_programmer",
  role_cnc_grinding_operator: "mskill_cnc_grinding_operator",
  role_welder: "mskill_welder",
  role_cnc_operator: "mskill_cnc_operator_general",
  role_plumber: "mskill_plumber",
  role_carpenter: "mskill_carpenter",
  role_designer: "mskill_designer",
  role_interior_designer: "mskill_interior_designer",
  // CEO Launch Plan Pack v1, Track A #4: the new trade's permanent ID. New
  // assignments (including the future qp_cad_design_3d pack's answers) derive
  // this ID directly; the E0 mskill_3d_designer stays live and related.
  role_cad_designer_3d: "mskill_cad_designer_3d",
};

const _ROLE_TO_MATCH_SKILL = new Map<string, MatchSkillId>(Object.entries(ROLE_TO_MATCH_SKILL));

/** The match skill implied by a canonical role id. `undefined` if the role is unknown. */
export function matchSkillForRole(roleId: string): MatchSkillId | undefined {
  return _ROLE_TO_MATCH_SKILL.get(roleId);
}

/**
 * ATTRIBUTE (`skill_*` corpus id) → the match skills it genuinely implies (0..n).
 *
 * EXHAUSTIVE over `SKILL_CORPUS`: every corpus id appears as a key, and a corpus id
 * that implies nothing at posting level maps to `[]`. That is not padding — it forces
 * an explicit triage decision on every new corpus skill (the test fails on an
 * unmapped one) and it makes the "attributes are shown, never matched" rule visible
 * rather than implicit.
 *
 * THE EMPTY ONES ARE THE POINT. GD&T reading, tool-offset setting, Fanuc/Siemens/
 * Mitsubishi control operation, micrometer usage, fixture setup, drilling, boring,
 * tapping, deburring — these are things nearly every machinist does. Mapping them to
 * a posting-level skill would reach a lathe hand for a programmer's vacancy on the
 * strength of him owning a micrometer. They stay attributes, deliberately.
 */
export const ATTRIBUTE_TO_MATCH_SKILLS: Record<string, readonly MatchSkillId[]> = {
  // ---- Legacy placeholders: all pure attributes except CAM software ----
  skill_gdt_reading: [],
  skill_tool_offset_setting: [],
  // Editing G/M codes AT THE MACHINE is a setter's attribute, not a claim to a
  // programmer's chair. `skill_cnc_programming` is the posting-level concept.
  skill_program_editing: [],
  skill_fanuc: [],
  skill_siemens: [],
  skill_mitsubishi: [],
  skill_measuring_instruments: [],
  skill_fixture_setup: [],
  skill_cam_software: ["mskill_cam_programmer"],

  // ---- Core machining operations ----
  skill_turning: ["mskill_cnc_turner"],
  skill_milling: ["mskill_vmc_operator"],
  skill_drilling: [],
  skill_boring: [],
  skill_tapping_threading: [],
  skill_grinding_ops: ["mskill_cnc_grinding_operator"],
  skill_deburring: [],

  // ---- Programming, drawing, quality ----
  skill_cnc_programming: ["mskill_cnc_programmer"],
  // Reading a drawing is not designing one.
  skill_cad_interpretation: [],
  // TD-01 (Phase 8 taxonomy register, RATIFIED 2026-08-18): the skill_gdt_reading +
  // skill_cad_interpretation merge target. Same triage as both predecessors — reading a
  // drawing (GD&T or CAD) is nearly universal on the shop floor and does not, by itself,
  // claim a programmer's or a quality inspector's chair.
  skill_drawing_reading: [],
  skill_dimensional_inspection: ["mskill_quality_inspector"],
  skill_cmm: ["mskill_quality_inspector"],
  skill_quality_control: ["mskill_quality_inspector"],

  // ---- Welding & fabrication ----
  skill_mig_welding: ["mskill_mig_welder"],
  skill_tig_welding: ["mskill_tig_welder"],
  skill_arc_welding: ["mskill_arc_welder"],
  // Cutting and sheet-metal work are fabrication attributes; neither makes a welder.
  skill_gas_cutting: [],
  skill_sheet_metal: [],

  // ---- Fitting, assembly, maintenance ----
  skill_bench_fitting: ["mskill_fitter"],
  skill_mechanical_assembly: ["mskill_fitter"],
  skill_hydraulics_pneumatics: [],
  skill_machine_maintenance: [],

  // ---- NCO occupation anchors: these ARE posting-level by construction ----
  skill_machinist_occupation: ["mskill_cnc_operator_general"],
  // CEO Launch Pack v1 (RULED 2026-11-02, reconciled): the generic occupation names
  // the umbrella trade, not a process. Reach-neutral (umbrella and MIG reach the same
  // family both ways); process chips below keep their own IDs.
  skill_welder_occupation: ["mskill_welder"],
  skill_fitter_occupation: ["mskill_fitter"],

  // ---- Plumbing ----
  skill_pipe_fitting: ["mskill_plumber"],
  skill_drainage_systems: ["mskill_plumber"],
  skill_water_supply: ["mskill_plumber"],
  skill_plumber_occupation: ["mskill_plumber"],

  // ---- Carpentry ----
  skill_woodworking: ["mskill_carpenter"],
  skill_cabinet_making: ["mskill_carpenter"],
  skill_furniture_finishing: [],
  skill_carpenter_occupation: ["mskill_carpenter"],

  // ---- Design ----
  // Middle Way E0 (Q3, owner-approved): 2D drafting claims the draughtsman; 3D
  // modelling claims the 3D designer. Split, not shared — a 3D modeller reaching
  // a GA-drawing posting (and vice versa) on one shared word is exactly what the
  // relabel exists to stop.
  skill_cad_2d_drafting: ["mskill_designer"],
  skill_3d_modeling: ["mskill_3d_designer"],
  skill_rendering_visualization: [],
  skill_designer_occupation: ["mskill_designer"],

  // ---- Interior design ----
  skill_space_planning: ["mskill_interior_designer"],
  skill_material_selection: [],
  skill_interior_designer_occupation: ["mskill_interior_designer"],

  // =========================================================================
  // PROMOTABLE GROWTH BATCH — Q1 dispositions, OWNER-RATIFIED 2026-08-26
  // =========================================================================
  // The 96 skills of the phase-9d promotion scope. Before Q1 none of them had a key here,
  // and the exhaustiveness test could not see that: its universe was SKILL_CORPUS, and none
  // of these is a corpus skill. They could have promoted to `active` and reached nothing at
  // match time with no test failing. See `promotable-skills.ts`.
  //
  // FIVE are MATCHED. The rest are INTENTIONALLY_UNMATCHED, and the empty arrays are the
  // point exactly as they are above: an explicit "stays an attribute", not an oversight.
  //
  // The triage measured what an automated pass would have produced: for 61 of 96 the nearest
  // already-triaged neighbour is mapped, so similarity would have proposed 61 mappings. Its
  // most confident ones were wrong — ducting_installation -> plumber @ 0.827 (a duct carries
  // air), visual_defect_identification -> quality_inspector @ 0.803 (every operator does it).
  // The owner ratified 5. Rationale per skill: `q1-disposition-triage.ts` in @badabhai/db.
  //
  // 62 of the 96 sit in trade families the vocabulary does not represent at all — electrical,
  // warehouse, masonry, HVAC, automotive service, battery, assembly, sheet metal. They are
  // unmatched because THERE IS NOTHING TO MATCH THEM TO, not because they were judged
  // attributes. Creating `mskill_*` for those trades is a separate owner decision.
  skill_torque_wrench_operation: [],
  skill_wiring_harness_routing: [],
  skill_assembly_line_sequencing: [],
  skill_fastener_selection_and_tightening: [],
  skill_sub_assembly_quality_checking: [],
  skill_battery_cell_stacking: [],
  skill_battery_terminal_crimping: [],
  skill_electrolyte_filling: [],
  skill_battery_pack_leak_testing: [],
  skill_battery_capacity_checking: [],
  skill_chemical_handling_safety: [],
  skill_engine_overhauling: [],
  skill_brake_system_servicing: [],
  skill_suspension_and_steering_repair: [],
  skill_clutch_and_gearbox_repair: [],
  skill_vehicle_diagnostic_scanning: [],
  skill_wheel_alignment_and_balancing: [],
  skill_body_panel_alignment: [],
  skill_lathe_chuck_mounting: [],
  skill_cutting_tool_selection: [],
  skill_coolant_management: [],
  skill_first_piece_approval: [],
  skill_mortar_mixing: [],
  skill_stone_dressing: [],
  skill_brick_and_block_laying: [],
  skill_wall_plumb_and_level_checking: [],
  skill_plastering: [],
  skill_scaffolding_erection: [],
  skill_concrete_curing: [],
  skill_stone_joint_pointing: [],
  skill_site_material_stacking: [],
  skill_house_wiring_installation: [],
  skill_conduit_bending_and_laying: [],
  skill_earthing_and_bonding: [],
  skill_cable_termination_and_jointing: [],
  skill_electrical_fault_finding: [],
  skill_distribution_board_assembly: [],
  skill_insulation_resistance_testing: [],
  skill_motor_connection_and_starter_wiring: [],
  skill_electrical_safety_and_lockout: [],
  skill_control_panel_wiring: [],
  skill_switchgear_installation: [],
  skill_sheet_metal_marking_and_layout: [],
  skill_shearing_machine_operation: [],
  skill_press_brake_bending: [],
  skill_punching_machine_operation: [],
  skill_structural_fit_up_and_tacking: [],
  skill_refrigerant_charging: [],
  skill_brazing_of_copper_lines: [],
  skill_vacuum_pump_evacuation: [],
  skill_compressor_replacement: [],
  skill_refrigerant_leak_detection: [],
  skill_thermostat_and_control_wiring: [],
  skill_ducting_installation: [],
  skill_split_unit_installation: [],
  skill_indoor_unit_servicing_and_cleaning: [],
  skill_customer_site_handover: [],
  skill_bearing_replacement: [],
  skill_belt_and_chain_drive_alignment: [],
  skill_lubrication_schedule_execution: [],
  skill_vibration_and_noise_fault_diagnosis: [],
  skill_pump_and_valve_repair: [],
  skill_shaft_and_coupling_alignment: [],
  skill_sanitary_fixture_installation: ["mskill_plumber"],
  skill_leak_repair_in_water_lines: ["mskill_plumber"],
  skill_solvent_cement_jointing: [],
  skill_drain_cleaning_and_unclogging: ["mskill_plumber"],
  skill_pipe_bending: [],
  skill_pressure_testing_of_pipelines: [],
  skill_pipe_support_and_clamping: [],
  skill_visual_defect_identification: [],
  skill_inspection_report_recording: [],
  skill_rejection_tagging_and_segregation: [],
  skill_surface_finish_inspection: [],
  skill_hardness_testing: ["mskill_quality_inspector"],
  skill_non_destructive_testing_of_castings: ["mskill_quality_inspector"],
  skill_stock_counting: [],
  skill_inventory_record_keeping: [],
  skill_goods_receipt_verification: [],
  skill_bin_location_management: [],
  skill_dispatch_documentation: [],
  skill_material_handling_equipment_operation: [],
  skill_pallet_stacking_and_loading: [],
  skill_issue_and_requisition_control: [],
  skill_order_picking_and_packing: [],
  skill_forklift_operation: [],
  skill_barcode_scanning: [],
  skill_gas_torch_flame_setting: [],
  skill_oxy_acetylene_cylinder_handling: [],
  skill_weld_bead_inspection: [],
  skill_welding_joint_preparation: [],
  skill_distortion_control_in_weldments: [],
  skill_weld_spatter_cleaning: [],
  skill_weld_program_parameter_setting: [],
  skill_welding_machine_consumable_changeover: [],
  skill_electrode_selection: [],
};

const _ATTRIBUTE_TO_MATCH_SKILLS = new Map<string, readonly MatchSkillId[]>(
  Object.entries(ATTRIBUTE_TO_MATCH_SKILLS),
);

const _NO_MATCH_SKILLS: readonly MatchSkillId[] = [];

/** Match skills implied by a corpus attribute id. `[]` for unknown or attribute-only. */
export function matchSkillsForAttribute(skillId: string): readonly MatchSkillId[] {
  return _ATTRIBUTE_TO_MATCH_SKILLS.get(skillId) ?? _NO_MATCH_SKILLS;
}

/**
 * `TradeKey` → match skill. EXHAUSTIVE over the `TradeKey` union.
 *
 * SCOPE: this bridge exists for the ONE-TIME conversion of the ADR-0009 seeded job
 * fixtures, which carry a `tradeKey` and no match skill. It is not a runtime path.
 *
 * Four trade keys have no exact counterpart in the V1 vocabulary —
 * `production_engineer`, `tool_room_technician`, `machine_operator` and
 * `cnc_operator` — and all land on `mskill_cnc_operator_general`. That is the honest
 * answer: the generic names no machine family, so converting to it never CLAIMS a
 * specialisation the seeded job never stated, and the CNC relation set still carries
 * the posting to turners, HMC hands and grinders at tier 2.
 */
export const TRADE_TO_MATCH_SKILL: Record<TradeKey, MatchSkillId> = {
  cnc_operator: "mskill_cnc_operator_general",
  vmc_operator: "mskill_vmc_operator",
  cnc_vmc_setter: "mskill_cnc_setter_operator",
  cnc_programmer: "mskill_cnc_programmer",
  vmc_programmer: "mskill_cnc_programmer",
  cad_designer: "mskill_designer",
  solidworks_designer: "mskill_designer",
  autocad_draftsman: "mskill_designer",
  quality_inspector: "mskill_quality_inspector",
  production_engineer: "mskill_cnc_operator_general",
  maintenance_technician: "mskill_fitter",
  tool_room_technician: "mskill_cnc_operator_general",
  machine_operator: "mskill_cnc_operator_general",
  assembly_technician: "mskill_fitter",
  fitter: "mskill_fitter",
};

const _TRADE_TO_MATCH_SKILL = new Map<string, MatchSkillId>(Object.entries(TRADE_TO_MATCH_SKILL));

/** The match skill a seeded job's `tradeKey` converts to. `undefined` if unknown. */
export function matchSkillForTrade(tradeKey: string): MatchSkillId | undefined {
  return _TRADE_TO_MATCH_SKILL.get(tradeKey);
}
