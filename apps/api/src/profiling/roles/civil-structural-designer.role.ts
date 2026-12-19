import type { RoleFormDescriptor } from "./role-form-descriptor";

/**
 * CIVIL / STRUCTURAL DESIGNER — civil, structural, bridge and BIM design on the building
 * desk (#3278, sheet T61).
 *
 * DECLARED FOR #3278 AND FORMLESS, like the Wave 1–3 design trades: its family
 * (`fam_civil_structural_design`) is what the chat interview serves through retrieval,
 * and its vocabulary completes the `design` cluster's vetoes before its form is enabled.
 *
 * THE BUILDING DESK, NOT THE MECHANICAL ONE. 2D CAD Draughtsman, 3D CAD Designer, CAE / FEA
 * Analyst and Piping Designer are the mechanical/plant desks; this trade owns building and
 * infrastructure design — RCC, steel, bridges, site work and BIM. The sheet's software words
 * (Revit, STAAD, ETABS, Tekla) corroborate a pin; they never route alone.
 */
export const CIVIL_STRUCTURAL_DESIGNER = {
  kind: "civil_structural_designer",
  packId: "qp_civil_structural_design",
  familyId: "fam_civil_structural_design",
  cluster: "design",
  formEnabled: false,
  displayName: "Civil / Structural Designer",
  offerName: "civil / structural designer",
  levelLadder: [
    "Trainee",
    "Design Engineer",
    "Senior Design Engineer",
    "Lead / Project Engineer",
    "Design Head / Manager",
  ],
  tenureQuestionKey: "civil_experience",
  detection: {
    occupationTerms: [
      "civil designer",
      "civil design engineer",
      "civil engineer",
      "structural designer",
      "structural design engineer",
      "structural engineer",
      "bridge design engineer",
      "bridge designer",
      "cad drafter civil",
      "civil drafter",
      "civil draughtsman",
      "civil draftsman",
      "bim modeller",
      "bim modeler",
      "बीआईएम मॉडलर",
      "सिविल डिज़ाइनर",
      "स्ट्रक्चरल डिज़ाइनर",
    ],
    machineTerms: [
      // Sheet T61 "Words": the building-design desk. Corroborate a pin; never route alone.
      "revit",
      "staad",
      "etabs",
      "tekla",
      "sap2000",
      "bim",
      "rcc design",
      "steel structure design",
    ],
    levelTerms: [
      "trainee",
      "design engineer",
      "senior design engineer",
      "lead",
      "project engineer",
      "design head",
      "manager",
    ],
  },
  fresher: {
    workshopMachines: {
      internship: "Internship company me",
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
