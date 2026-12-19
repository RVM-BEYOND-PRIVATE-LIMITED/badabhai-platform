import type { RoleFormDescriptor } from "./role-form-descriptor";

/**
 * ARCHITECTURAL / INTERIOR DESIGNER — architecture, interior design and 3D visualisation on
 * the building desk (#3278, sheet T62).
 *
 * DECLARED FOR #3278 AND FORMLESS, like the Wave 1–3 design trades: its family
 * (`fam_architectural_design`) is what the chat interview serves through retrieval, and its
 * vocabulary completes the `design` cluster's vetoes.
 *
 * Interiors belong here by the owner's 17 Dec 2026 ruling; the existing live skill
 * `mskill_interior_designer` stays a paired neighbour for reach, not a second trade. HVAC
 * design remains label-only and out of scope.
 */
export const ARCHITECTURAL_DESIGNER = {
  kind: "architectural_designer",
  packId: "qp_architectural_design",
  familyId: "fam_architectural_design",
  cluster: "design",
  formEnabled: false,
  displayName: "Architectural / Interior Designer",
  offerName: "architectural / interior designer",
  levelLadder: [
    "Trainee",
    "Designer",
    "Senior Designer",
    "Lead / Project Architect",
    "Studio Head / Manager",
  ],
  tenureQuestionKey: "architectural_experience",
  detection: {
    occupationTerms: [
      "architect",
      "architectural designer",
      "architectural design",
      "architecture design",
      "interior designer",
      "interior design",
      "3d architectural visualizer",
      "architectural visualizer",
      "3d visualizer",
      "वास्तुकार",
      "आर्किटेक्चरल डिज़ाइनर",
      "इंटीरियर डिज़ाइनर",
    ],
    machineTerms: [
      // Sheet T62 "Words": the architecture/interior desk. Corroborate a pin; never route alone.
      "revit",
      "sketchup",
      "3ds max",
      "lumion",
      "enscape",
      "v-ray",
      "archicad",
      "vectorworks",
      "photoshop",
      "space planning",
    ],
    levelTerms: [
      "trainee",
      "designer",
      "senior designer",
      "lead",
      "project architect",
      "studio head",
      "manager",
    ],
  },
  fresher: {
    workshopMachines: {
      internship: "Internship firm me",
      apprenticeship: "Apprenticeship",
      college_project: "College ka major project",
      cad_course: "Private CAD ya BIM course",
      site_visit: "Site visit hi hua hai",
    },
    // The pack asks no trade-test question, so no status ever maps here.
    tradeTest: {},
    trainingLabel: "Training and projects",
  },
} as const satisfies RoleFormDescriptor;
