/**
 * EVERY ROLE THE PLATFORM CAN PROFILE, and the derivations the rest of the codebase reads.
 *
 * ADDING A ROLE IS A FILE AND A LINE. Import the descriptor, put it in the array, and the form
 * kind, the routing row, the handover copy, the pack→kind mapping and the fresher vocabulary all
 * follow. Nothing else is authored, which is the property the eleven scattered tables did not
 * have and the reason twenty more roles are tractable at all.
 *
 * ORDER IS NOT SIGNIFICANT and must not become so. `routeToTradeForm` returns the first route
 * whose evidence matches, so an ordering that mattered would mean two roles could claim one
 * worker and the winner was whoever was imported first. That is what the conflict veto exists to
 * prevent: genuinely ambiguous evidence must reach NO form, not the alphabetically luckier one.
 * `role-registry.test.ts` asserts no two enabled roles share an occupation term, which is the
 * property that makes order irrelevant rather than merely unimportant.
 */
import {
  assertEventSpineCanNameEveryRole,
  assertRegistryIsCoherent,
  conflictTermsFor,
  nonEmptyTuple,
  type RoleFormDescriptor,
} from "./role-form-descriptor";

import { ASSEMBLY_LINE_WORKER } from "./assembly-line-worker.role";
import { BLOW_MOULDING_OPERATOR } from "./blow-moulding-operator.role";
import { CAD_DESIGN_3D } from "./cad-design-3d.role";
import { PLC_AUTOMATION } from "./plc-automation.role";
import { EDM_WIRECUT } from "./edm-wirecut.role";
import { HEAT_TREATMENT } from "./heat-treatment.role";
import { FOUNDRY_FORGING } from "./foundry-forging.role";
import { CAD_DRAUGHTSMAN } from "./cad-draughtsman.role";
import { CAM_PROGRAMMER } from "./cam-programmer.role";
import { CNC_GRINDING } from "./cnc-grinding.role";
import { CNC_MACHINING_CENTRE } from "./cnc-machining-centre.role";
import { CNC_TURNER } from "./cnc-turner.role";
import { CONVENTIONAL_MACHINIST } from "./conventional-machinist.role";
import { FITTER } from "./fitter.role";
import { INDUSTRIAL_ELECTRICIAN } from "./industrial-electrician.role";
import { INJECTION_MOULDING_OPERATOR } from "./injection-moulding-operator.role";
import { MAINTENANCE_TECHNICIAN } from "./maintenance-technician.role";
import { MOULD_DIE_MAKER } from "./mould-die-maker.role";
import { PAINTER_COATING } from "./painter-coating.role";
import { PLASTIC_PROCESS_TECHNICIAN } from "./plastic-process-technician.role";
import { PRESS_OPERATOR } from "./press-operator.role";
import { QUALITY_INSPECTOR } from "./quality-inspector.role";
import { PRODUCTION_SUPERVISOR } from "./production-supervisor.role";
import { RUBBER_MOULDING_OPERATOR } from "./rubber-moulding-operator.role";
import { SHEET_METAL_WORKER } from "./sheet-metal-worker.role";
import { TOOL_DIE_MAKER } from "./tool-die-maker.role";
import { WELDER } from "./welder.role";
import { BORING_MACHINE_OPERATOR } from "./boring-machine-operator.role";
import { CAE_ANALYST } from "./cae-analyst.role";
import { CALIBRATION_TECHNICIAN } from "./calibration-technician.role";
import { CMM_OPERATOR } from "./cmm-operator.role";
import { CNC_ROUTER_OPERATOR } from "./cnc-router-operator.role";
import { CRANE_OPERATOR } from "./crane-operator.role";
import { DIE_CASTING_OPERATOR } from "./die-casting-operator.role";
import { DISPATCH_LOGISTICS_EXECUTIVE } from "./dispatch-logistics-executive.role";
import { FABRICATOR } from "./fabricator.role";
import { FORGING_OPERATOR } from "./forging-operator.role";
import { FORKLIFT_OPERATOR } from "./forklift-operator.role";
import { FOUNDRY_OPERATOR } from "./foundry-operator.role";
import { GEAR_CUTTING_OPERATOR } from "./gear-cutting-operator.role";
import { HVAC_RAC_TECHNICIAN } from "./hvac-rac-technician.role";
import { INSTRUMENTATION_TECHNICIAN } from "./instrumentation-technician.role";
import { MAINTENANCE_ENGINEER } from "./maintenance-engineer.role";
import { MATERIAL_LAB_TECHNICIAN } from "./material-lab-technician.role";
import { NDT_TECHNICIAN } from "./ndt-technician.role";
import { NPD_ENGINEER } from "./npd-engineer.role";
import { PIPING_DESIGNER } from "./piping-designer.role";
import { CIVIL_STRUCTURAL_DESIGNER } from "./civil-structural-designer.role";
import { ARCHITECTURAL_DESIGNER } from "./architectural-designer.role";
import { PLASTIC_EXTRUSION_OPERATOR } from "./plastic-extrusion-operator.role";
import { PLATING_OPERATOR } from "./plating-operator.role";
import { PPC_ENGINEER } from "./ppc-engineer.role";
import { PROCESS_ENGINEER } from "./process-engineer.role";
import { PRODUCTION_ENGINEER } from "./production-engineer.role";
import { PROJECT_SITE_ENGINEER } from "./project-site-engineer.role";
import { PURCHASE_ENGINEER } from "./purchase-engineer.role";
import { QUALITY_ENGINEER } from "./quality-engineer.role";
import { ROBOT_OPERATOR_PROGRAMMER } from "./robot-operator-programmer.role";
import { SAFETY_OFFICER } from "./safety-officer.role";
import { SERVICE_ENGINEER } from "./service-engineer.role";
import { SPM_FINISHING_OPERATOR } from "./spm-finishing-operator.role";
import { STORE_KEEPER } from "./store-keeper.role";
import { TECHNICAL_SALES_ENGINEER } from "./technical-sales-engineer.role";
import { TUBE_BENDING_OPERATOR } from "./tube-bending-operator.role";
import { UTILITY_OPERATOR } from "./utility-operator.role";

/**
 * DECLARED ROLES — including the ones whose forms do not exist yet.
 *
 * A DISABLED ROLE IS NOT A PLACEHOLDER, it is load-bearing vocabulary. Conflict terms are derived
 * from a role's cluster siblings, so CNC Turner's veto on "vmc", "milling" and "grinding" is
 * produced by the machining-centre and grinding descriptors being here. Enabling a form is then a
 * boolean on one line instead of an edit to every other role's conflict list — which is the
 * difference between twenty additive changes and four hundred and twenty ordered pairs.
 */
const DECLARED = [
  // ── machining ────────────────────────────────────────────────────────────────────────────────
  CNC_TURNER,
  CNC_MACHINING_CENTRE,
  CNC_GRINDING,
  CONVENTIONAL_MACHINIST,
  TOOL_DIE_MAKER,
  // Phase 2 #7 (CEO Launch Plan Pack v1, sheet 16) — formless, like PLC.
  EDM_WIRECUT,
  // CEO pack v2 (#3004) — Wave-2 machining trades, formless like EDM.
  GEAR_CUTTING_OPERATOR,
  BORING_MACHINE_OPERATOR,
  SPM_FINISHING_OPERATOR,
  // CEO pack v2 (#3004) — Wave-1 machining trade, formless like EDM.
  CNC_ROUTER_OPERATOR,
  // ── design ───────────────────────────────────────────────────────────────────────────────────
  CAM_PROGRAMMER,
  CAD_DRAUGHTSMAN,
  CAD_DESIGN_3D,
  // #3278 — the civil/structural and architecture design trades, formless like 3D.
  CIVIL_STRUCTURAL_DESIGNER,
  ARCHITECTURAL_DESIGNER,
  // ── fabrication ──────────────────────────────────────────────────────────────────────────────
  WELDER,
  SHEET_METAL_WORKER,
  PRESS_OPERATOR,
  PAINTER_COATING,
  // Phase 2 #8 (CEO Launch Plan Pack v1, sheet 17) — formless, like EDM.
  HEAT_TREATMENT,
  // Phase 2 #11 (CEO Launch Plan Pack v1, sheet 19) — formless, like heat treatment.
  FOUNDRY_FORGING,
  // CEO pack v2 (#3004) — Wave-2 fabrication trades, formless like heat treatment.
  FABRICATOR,
  TUBE_BENDING_OPERATOR,
  // CEO pack v2 (#3004) — Wave-1 fabrication trades, formless like heat treatment.
  FOUNDRY_OPERATOR,
  DIE_CASTING_OPERATOR,
  FORGING_OPERATOR,
  // CEO pack v2 (#3004) — Wave-2 surface treatment, formless like heat treatment.
  PLATING_OPERATOR,
  // ── maintenance ──────────────────────────────────────────────────────────────────────────────
  FITTER,
  MAINTENANCE_TECHNICIAN,
  INDUSTRIAL_ELECTRICIAN,
  // Phase 2 #6 (CEO Launch Plan Pack v1, sheet 14) — formless, like 3D.
  PLC_AUTOMATION,
  // CEO pack v2 (#3004) — the maintenance bench's robot, instrument, HVAC and utility trades.
  ROBOT_OPERATOR_PROGRAMMER,
  INSTRUMENTATION_TECHNICIAN,
  HVAC_RAC_TECHNICIAN,
  UTILITY_OPERATOR,
  // ── production ───────────────────────────────────────────────────────────────────────────────
  ASSEMBLY_LINE_WORKER,
  QUALITY_INSPECTOR,
  // Phase 2 #10 (CEO Launch Plan Pack v1, sheet 23) — formless, like EDM; cross-trade.
  PRODUCTION_SUPERVISOR,
  // ── polymer ──────────────────────────────────────────────────────────────────────────────────
  INJECTION_MOULDING_OPERATOR,
  MOULD_DIE_MAKER,
  BLOW_MOULDING_OPERATOR,
  RUBBER_MOULDING_OPERATOR,
  PLASTIC_PROCESS_TECHNICIAN,
  // CEO pack v2 (#3004) — the extrusion operator, formless like the batch.
  PLASTIC_EXTRUSION_OPERATOR,
  // ── quality_lab ──────────────────────────────────────────────────────────────────────────────
  // CEO pack v2 (#3004) — the quality and metrology lab trades, formless like 3D.
  CMM_OPERATOR,
  NDT_TECHNICIAN,
  CALIBRATION_TECHNICIAN,
  MATERIAL_LAB_TECHNICIAN,
  // ── engineering_desk ─────────────────────────────────────────────────────────────────────────
  // CEO pack v2 (#3004) — the desk trades, formless like 3D.
  QUALITY_ENGINEER,
  MAINTENANCE_ENGINEER,
  SERVICE_ENGINEER,
  PRODUCTION_ENGINEER,
  PROCESS_ENGINEER,
  NPD_ENGINEER,
  SAFETY_OFFICER,
  PROJECT_SITE_ENGINEER,
  TECHNICAL_SALES_ENGINEER,
  PPC_ENGINEER,
  PURCHASE_ENGINEER,
  // CEO pack v2 (#3004) — the analysis and piping trades sit on the desk, not the board.
  CAE_ANALYST,
  PIPING_DESIGNER,
  // ── supply_chain ─────────────────────────────────────────────────────────────────────────────
  // CEO pack v2 (#3004) — the stores and yard trades, formless like 3D.
  STORE_KEEPER,
  DISPATCH_LOGISTICS_EXECUTIVE,
  FORKLIFT_OPERATOR,
  CRANE_OPERATOR,
] as const;

/**
 * The registry as CONSUMERS see it — one uniform interface, not a union of four literal shapes.
 *
 * TWO VIEWS OF ONE ARRAY, and the split is load-bearing rather than cosmetic. `DECLARED` keeps its
 * `as const` literal types so `TradeFormKind` can be derived from them; but a union of four object
 * literals has no `fresher` property unless EVERY member declares one, so a caller asking "does
 * this role have a fresher vocabulary" would not type-check against it. Widening here restores the
 * optional field that the interface always had, and costs nothing: the literal information is
 * still available below, where it is the only place it is needed.
 */
export const ROLE_FORM_DESCRIPTORS: readonly RoleFormDescriptor[] = DECLARED;

assertRegistryIsCoherent(ROLE_FORM_DESCRIPTORS);
// AT MODULE LOAD, like the coherence check above and for the same reason: the failure it replaces
// is a funnel that goes quietly to zero for the newest trade, reported by one log line that both
// emitters write on their way to swallowing the error. Failing at boot is the cheap version of
// finding out.
assertEventSpineCanNameEveryRole(ROLE_FORM_DESCRIPTORS);

/**
 * A role whose form actually ships — narrowed by the LITERAL `formEnabled: true`.
 *
 * THE TYPE AND THE RUNTIME FILTER AGREE BY CONSTRUCTION, which is the whole reason the descriptors
 * are written `as const satisfies` rather than with a type annotation. An annotation would widen
 * `formEnabled` to `boolean` and `kind` to `string`, and `TradeFormKind` would have to be either
 * hand-maintained (the thing this file exists to stop) or widened to every declared role —
 * letting `z.enum` accept a kind with no pack behind it and turning an authoring slip into a
 * runtime 503 for whichever worker's session happened to carry it.
 */
type EnabledDeclaration = Extract<(typeof DECLARED)[number], { formEnabled: true }>;

/** The closed set of form kinds, in the type system. Exactly the roles that can be routed to. */
export type TradeFormKind = EnabledDeclaration["kind"];

/**
 * The roles whose forms actually exist. Everything routable is derived from this.
 *
 * Widened to the interface like {@link ROLE_FORM_DESCRIPTORS}, but with `kind` held at the closed
 * union — so a caller can read every optional field AND hand `kind` straight to something that
 * wants a `TradeFormKind` without a cast that nobody would ever re-check.
 */
export const ENABLED_ROLE_DESCRIPTORS: readonly (RoleFormDescriptor & {
  readonly kind: TradeFormKind;
})[] = DECLARED.filter((descriptor): descriptor is EnabledDeclaration => descriptor.formEnabled);

/**
 * The closed set of form kinds — what `chat.dto.ts` and `trade-form.dto.ts` validate against.
 *
 * ONLY ENABLED KINDS. A kind in this enum with no pack behind it is a 503 waiting for the first
 * worker whose session happens to carry it.
 */
export const TRADE_FORM_KINDS = nonEmptyTuple(
  ENABLED_ROLE_DESCRIPTORS.map((descriptor) => descriptor.kind),
  "TRADE_FORM_KINDS",
);

/** The conflict terms each enabled role vetoes on, computed once at load rather than per turn. */
const CONFLICT_TERMS: ReadonlyMap<string, readonly string[]> = new Map(
  ENABLED_ROLE_DESCRIPTORS.map((descriptor) => [
    descriptor.kind,
    conflictTermsFor(descriptor, ROLE_FORM_DESCRIPTORS),
  ]),
);

export function conflictTermsForKind(kind: TradeFormKind): readonly string[] {
  return CONFLICT_TERMS.get(kind) ?? [];
}

export function descriptorForKind(kind: string): RoleFormDescriptor | undefined {
  return ROLE_FORM_DESCRIPTORS.find((descriptor) => descriptor.kind === kind);
}

export function descriptorForPack(
  packId: string | null | undefined,
): RoleFormDescriptor | undefined {
  return packId
    ? ROLE_FORM_DESCRIPTORS.find((descriptor) => descriptor.packId === packId)
    : undefined;
}
