/**
 * `worker_resume_import` — a résumé a worker uploaded, and what we read out of it
 * (ADR-0041, phase RI-1).
 *
 * WHY A TABLE AND NOT JUST AN ANSWER WRITE. The whole point of D2 is that a parsed value is
 * NOT a claim until the worker confirms it. `worker_pack_answer` is the record of what a
 * worker actually said; writing a parsed guess into it would make an abandoned import
 * indistinguishable from an interview, and would put a capability on a man's résumé that he
 * never ticked — the failure §5.3 calls the most damaging available to us. So the parse lands
 * HERE, is offered to him as a suggestion, and only his confirmation writes an answer.
 *
 * That is also why `worker_pack_answer` needs no migration and no new `source` value for this
 * feature: by the time a row reaches it, the source genuinely is `form`.
 *
 * ── SUGGESTIONS ARE ONE ENCRYPTED COLUMN, NOT JSONB ──────────────────────────────────────
 *
 * {@link workerResumeImports.suggestionsEnc} holds the whole parsed payload as a single
 * AES-256-GCM token. A `jsonb` column would have been queryable and pleasant, and it would
 * have been wrong: the payload carries employer names, role titles and free prose lifted from
 * the worker's own document. Encrypting LEAVES instead of the blob is the shape that rots —
 * `parse_masking.py` already has a measured bug of exactly that kind, where a walker missed
 * string leaves nested inside `work_history` arrays and employer names crossed a boundary
 * nobody thought they could reach. One column cannot be partially covered.
 *
 * Nothing reads this except the form/chat prefill path, which decrypts, offers, and forgets.
 *
 * ── RETENTION IS PERMANENT, SO ERASURE IS LOAD-BEARING ───────────────────────────────────
 *
 * D6 keeps the uploaded object indefinitely, which makes ACCOUNT DELETION the only erasure
 * path this feature has. The row goes by `ON DELETE CASCADE`; the OBJECT goes by
 * `deleteByPrefix("resume-uploads/{workerId}/")`, which works only because the key is
 * worker-prefixed — the same property the photo and feedback buckets rely on. A key shape
 * that did not lead with the worker id would silently orphan every résumé on deletion.
 *
 * PRIVACY: worker-authored document content. RLS-locked to the service role like every other
 * worker table. It is never an event payload, never a log line, and the decrypted payload
 * never leaves the request that asked for it.
 */
import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  integer,
  real,
  timestamp,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/pg-core";

import {
  type ResumeDegradedPostureName,
  type ResumeExtractionMethodName,
  type ResumeImportFailureName,
  type ResumeImportRouteName,
  type ResumeImportStatusName,
} from "@badabhai/types";

import { workers } from "./worker";

/**
 * THE CLOSED SETS LIVE IN `@badabhai/types`, NOT HERE.
 *
 * `packages/event-schema` needs the identical vocabularies to build its `z.enum(...)` payloads
 * and cannot import this package. Declared in both places they would drift the first time one
 * gained a value, and the symptom would be an event the registry refuses describing a row the
 * database happily stored. So they are declared once, upstream of both.
 */

export const workerResumeImports = pgTable(
  "worker_resume_import",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workerId: uuid("worker_id")
      .notNull()
      .references(() => workers.id, { onDelete: "cascade" }),
    /** Server-minted, worker-prefixed. The prefix is what makes DSAR erasure possible. */
    storageKey: text("storage_key").notNull(),
    /** Read back from Storage object-info at confirm — never taken from the client's word. */
    mime: text("mime").notNull(),
    byteSize: integer("byte_size").notNull(),

    status: text("status").$type<ResumeImportStatusName>().notNull().default("uploaded"),
    extractionMethod: text("extraction_method").$type<ResumeExtractionMethodName>(),
    /** 0..1, and only ever set when {@link extractionMethod} is `ocr`. */
    ocrConfidence: real("ocr_confidence"),
    pageCount: integer("page_count"),

    route: text("route").$type<ResumeImportRouteName>(),
    /** A `TradeFormKind`. Set only when {@link route} is `form` — see `wri_form_kind_chk`. */
    formKind: text("form_kind"),
    // ── Task 1 B2: the model's closed-list judgment ──────────────────────────
    //
    // Which declared trade (`TRADE_FORM_KINDS_ALL`) the parse judged
    // this résumé — or NULL (no judgment, none fits, or parsed before the
    // classification existed). RECORDED, NOT ACTED ON: the route still comes
    // from the deterministic router alone; this column is the observability the
    // recall path will read.
    //
    // Any of the 21, on EITHER route — including chat, where "judged none" is
    // the common case. Hence a plain membership CHECK, not a biconditional
    // with `route` like `form_kind` carries: constraining it to one road would
    // make the chat-road judgments it exists to count unwritable.
    //
    // NULLABLE with no backfill: NULL honestly means "parsed before the
    // classification existed", exactly like the sibling nullable columns.
    associationKind: text("association_kind"),

    // ── RI-identity: the Hinglish line staged for the "is this you?" turn ──
    //
    // Which of the 9 ENABLED form kinds the summary judged this résumé — or NULL
    // (no judgment, none fits, or summarized before the call existed) — plus the
    // two short Hinglish strings the chat bubble renders. RECORDED, NOT ACTED ON:
    // the worker's tap answers whether the line is his; nothing here routes,
    // stages an answer, or reaches the sheet.
    //
    // PLAIN TEXT, NOT ENCRYPTED, and that is deliberate rather than an oversight:
    // `suggestions_enc` is sealed because it carries employer names and role
    // titles lifted from the document. These three columns carry a closed-set
    // kind id and two PII-certified Hinglish strings — the far-side gate refused
    // anything carrying an identifier before they were written, and the API-side
    // second wall narrowed the kind. There is nothing here PiiCrypto must cover.
    //
    // NULLABLE with no backfill: NULL honestly means "summarized before the
    // call existed", exactly like the sibling nullable columns.
    identityRoleKind: text("identity_role_kind"),
    identityExperienceText: text("identity_experience_text"),
    identitySummaryText: text("identity_summary_text"),

    // ── #1660: how much the parse actually yielded ───────────────────────────
    //
    // The count `profile.resume_parsed` has always carried, now ALSO on the row, because
    // an event is not a read: the import status endpoint could report `status: "parsed",
    // route: "chat", failure_reason: null` - a clean success by every field on the wire -
    // for an import that extracted NOTHING. The worker waited through the poll, landed in
    // the ordinary Hinglish interview, and was told nothing. From where he sat the upload
    // did nothing and nobody said so, which is the exact shape ruling D9 forbids.
    //
    // Three different roads reach zero and they are indistinguishable from his seat: a
    // spend cap or cooldown falling back to the deterministic mock (#1656), every citation
    // gated away (#1657/#1658), or a document that genuinely carries none of the eight
    // target fields. D9 asks for that one thing said plainly, so the client needs to know
    // it happened - not why.
    //
    // NULLABLE WITH NO BACKFILL. NULL means "parsed before this column existed" and is
    // NOT zero: `yielded_nothing` reads NULL as unknown and answers false, because
    // "we did not record it" must never render as "we found nothing".
    fieldsExtracted: integer("fields_extracted"),

    // ── #1656: WHY the parse yielded nothing, when the document was not at fault ──
    //
    // `fields_extracted` above says HOW MUCH. It cannot say WHY, and the two roads to zero
    // need opposite responses: a document that genuinely carries none of the eight target
    // fields is a parser/RI-7 problem, while a spend cap, a provider cooldown, a cost ceiling
    // or the kill switch sending the router to the deterministic mock is an OPS posture with
    // no parser involvement at all. The far side has always distinguished them on the wire
    // (`notes`); nothing recorded it, so "how often does our parser let a worker down" counted
    // spend-capped no-ops as successful parses.
    //
    // A CLOSED VOCABULARY (`RESUME_DEGRADED_POSTURES`), never model text and never free text —
    // the same discipline `failure_reason` and `association_kind` keep, for the same reason:
    // this column is aggregated, and an open string here is a free-text channel from a model
    // into our funnel.
    //
    // NOT A FAILURE, AND THE CHECK IS DELIBERATELY NOT TIED TO `status`. A degraded posture
    // still settles `parsed` and still routes (ruling D9) — it must not cost the worker his
    // onboarding. `wri_failure_reason_chk` is a biconditional because a failure MUST be
    // explicable; this is a plain membership CHECK because a degraded posture is an ordinary
    // property of an ordinary parsed row, and constraining it to one status would forbid a
    // later writer (the failure path records nothing here today) from telling the truth.
    //
    // NULLABLE WITH NO BACKFILL, and NULL carries TWO readings that must not be merged into a
    // fact: "parsed before this column existed" and "parsed with no degraded posture". Neither
    // is "degraded", which is all any consumer may conclude from NULL. The event draws the
    // distinction the row cannot — an ABSENT `degraded_posture` key is the first reading, an
    // explicit `null` the second.
    degradedPosture: text("degraded_posture").$type<ResumeDegradedPostureName>(),

    /** AES-256-GCM token over the staged suggestion payload. NEVER read without PiiCrypto. */
    suggestionsEnc: text("suggestions_enc"),
    failureReason: text("failure_reason").$type<ResumeImportFailureName>(),

    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    // One row per stored object. A retried confirm is then detectable rather than a second row
    // claiming the same bytes.
    uniqueIndex("wri_storage_key_uq").on(t.storageKey),
    // The only read this table has: "this worker's imports, newest first".
    index("wri_worker_recent_idx").on(t.workerId, t.createdAt.desc()),
    check(
      "wri_status_chk",
      sql`${t.status} IN ('uploaded', 'parsing', 'parsed', 'failed', 'discarded')`,
    ),
    check(
      "wri_extraction_method_chk",
      sql`${t.extractionMethod} IS NULL OR ${t.extractionMethod} IN ('pdf_text', 'docx', 'ocr')`,
    ),
    check("wri_route_chk", sql`${t.route} IS NULL OR ${t.route} IN ('form', 'chat')`),
    // Task 1 B2 — the closed declared vocabulary (`TRADE_FORM_KINDS_ALL`), spelled
    // out like every other CHECK here rather than referenced: a migration is a
    // frozen record, and a future 22nd kind widens the registry AND this list in
    // the same change (the settle test pins the SQL it compiles).
    // Migration 0140 (Track A #4): the 22nd kind is `cad_designer_3d`.
    // Migration 0143 (Phase 2 #6): the 23rd kind is `plc_automation_technician`.
    // Migration 0146 (Phase 2 #7): the 24th kind is `edm_wirecut_operator`.
    // Migration 0148 (Phase 2 #8): the 25th kind is `heat_treatment_technician`.
    // Migration 0150 (Phase 2 #10): the 26th kind is `production_supervisor`.
    // Migration 0152 (Phase 2 #11): the 27th kind is `foundry_forging_operator`.
    // Migration 0197 (CEO pack v2, #2999): kinds 28-63 are the 36 new trades.
    check(
      "wri_association_kind_chk",
      sql`${t.associationKind} IS NULL OR ${t.associationKind} IN ('cnc_turner', 'vmc_milling', 'cnc_grinding', 'cam_programmer', 'cad_draughtsman', 'conventional_machinist', 'tool_die_maker', 'welder', 'sheet_metal_worker', 'press_operator', 'painter_coating', 'fitter', 'maintenance_technician', 'industrial_electrician', 'assembly_line_worker', 'quality_inspector', 'injection_moulding_operator', 'mould_die_maker', 'blow_moulding_operator', 'rubber_moulding_operator', 'plastic_process_technician', 'cad_designer_3d', 'plc_automation_technician', 'edm_wirecut_operator', 'heat_treatment_technician', 'production_supervisor', 'foundry_forging_operator', 'gear_cutting_operator', 'boring_machine_operator', 'spm_finishing_operator', 'cnc_router_operator', 'fabricator', 'tube_bending_operator', 'foundry_operator', 'die_casting_operator', 'forging_operator', 'plating_operator', 'plastic_extrusion_operator', 'cmm_operator', 'ndt_technician', 'calibration_technician', 'material_lab_technician', 'quality_engineer', 'robot_operator_programmer', 'instrumentation_technician', 'hvac_rac_technician', 'utility_operator', 'maintenance_engineer', 'service_engineer', 'production_engineer', 'process_engineer', 'npd_engineer', 'safety_officer', 'project_site_engineer', 'technical_sales_engineer', 'ppc_engineer', 'store_keeper', 'purchase_engineer', 'dispatch_logistics_executive', 'forklift_operator', 'crane_operator', 'cae_analyst', 'piping_designer', 'civil_structural_designer', 'architectural_designer')`,
    ),
    check(
      "wri_fields_extracted_nonneg_chk",
      sql`${t.fieldsExtracted} IS NULL OR ${t.fieldsExtracted} >= 0`,
    ),
    // #1656 — the closed degraded-posture vocabulary (`RESUME_DEGRADED_POSTURES`), spelled
    // out like every other CHECK here rather than referenced: a migration is a frozen
    // record, and a third posture would widen the constant AND this list in the same
    // change (the settle test pins the SQL it compiles).
    check(
      "wri_degraded_posture_chk",
      sql`${t.degradedPosture} IS NULL OR ${t.degradedPosture} IN ('llm_unavailable', 'mock_no_parse')`,
    ),
    // RI-identity — the closed DECLARED vocabulary (`TRADE_FORM_KINDS_ALL`), spelled
    // out like every other CHECK here rather than referenced: a migration is a frozen record.
    //
    // WIDENED FROM THE 9 ENABLED KINDS IN 0124, and the reason is the defect that forced it.
    // 0118 closed this list on the ENABLED kinds and said enabling a 10th form must widen it
    // in the same change. #1693 enabled `sheet_metal_worker` without doing so: the summary
    // call now offered the model ten kinds, a sheet-metal résumé came back identified as one,
    // and `saveIdentitySummary` hit this CHECK — caught, so nothing crashed, but the staged
    // line was lost and every retry re-billed the call. A rule that must be remembered on
    // every flip is the rule that gets forgotten, so this now matches `association_kind`
    // beside it: every DECLARED kind. What may be WRITTEN is still narrowed to the enabled
    // ones in code (`narrowRoleKind`, and the far side's `_narrow_role_kind`), which is where
    // "is this form live" belongs — not in a constraint that needs a migration per role.
    // Migration 0140 (Track A #4): the 22nd kind is `cad_designer_3d`.
    // Migration 0143 (Phase 2 #6): the 23rd kind is `plc_automation_technician`.
    // Migration 0146 (Phase 2 #7): the 24th kind is `edm_wirecut_operator`.
    // Migration 0148 (Phase 2 #8): the 25th kind is `heat_treatment_technician`.
    // Migration 0150 (Phase 2 #10): the 26th kind is `production_supervisor`.
    // Migration 0152 (Phase 2 #11): the 27th kind is `foundry_forging_operator`.
    // Migration 0197 (CEO pack v2, #2999): kinds 28-63 are the 36 new trades.
    check(
      "wri_identity_role_kind_chk",
      sql`${t.identityRoleKind} IS NULL OR ${t.identityRoleKind} IN ('cnc_turner', 'vmc_milling', 'cnc_grinding', 'cam_programmer', 'cad_draughtsman', 'conventional_machinist', 'tool_die_maker', 'welder', 'sheet_metal_worker', 'press_operator', 'painter_coating', 'fitter', 'maintenance_technician', 'industrial_electrician', 'assembly_line_worker', 'quality_inspector', 'injection_moulding_operator', 'mould_die_maker', 'blow_moulding_operator', 'rubber_moulding_operator', 'plastic_process_technician', 'cad_designer_3d', 'plc_automation_technician', 'edm_wirecut_operator', 'heat_treatment_technician', 'production_supervisor', 'foundry_forging_operator', 'gear_cutting_operator', 'boring_machine_operator', 'spm_finishing_operator', 'cnc_router_operator', 'fabricator', 'tube_bending_operator', 'foundry_operator', 'die_casting_operator', 'forging_operator', 'plating_operator', 'plastic_extrusion_operator', 'cmm_operator', 'ndt_technician', 'calibration_technician', 'material_lab_technician', 'quality_engineer', 'robot_operator_programmer', 'instrumentation_technician', 'hvac_rac_technician', 'utility_operator', 'maintenance_engineer', 'service_engineer', 'production_engineer', 'process_engineer', 'npd_engineer', 'safety_officer', 'project_site_engineer', 'technical_sales_engineer', 'ppc_engineer', 'store_keeper', 'purchase_engineer', 'dispatch_logistics_executive', 'forklift_operator', 'crane_operator', 'cae_analyst', 'piping_designer', 'civil_structural_designer', 'architectural_designer')`,
    ),
    check("wri_byte_size_chk", sql`${t.byteSize} > 0`),
    check("wri_storage_key_present_chk", sql`length(btrim(${t.storageKey})) > 0`),
    check("wri_page_count_chk", sql`${t.pageCount} IS NULL OR ${t.pageCount} > 0`),
    // A confidence only means something for OCR. Tying it to the method stops a `pdf_text` row
    // growing a score that nothing computed and that a later reader would average anyway.
    check(
      "wri_ocr_confidence_chk",
      sql`(${t.ocrConfidence} IS NULL AND ${t.extractionMethod} IS DISTINCT FROM 'ocr') OR (${t.extractionMethod} = 'ocr' AND ${t.ocrConfidence} BETWEEN 0 AND 1)`,
    ),
    // `form_kind` is meaningful ONLY on the form route, and is REQUIRED there: a row saying
    // "we sent him to a form" without naming which one describes a handover nobody can
    // reproduce. A BICONDITIONAL, so neither half can drift.
    check("wri_form_kind_chk", sql`(${t.route} = 'form') = (${t.formKind} IS NOT NULL)`),
    // A failure reason belongs to a failure, and a failure must carry one. Same argument.
    check(
      "wri_failure_reason_chk",
      sql`(${t.status} = 'failed') = (${t.failureReason} IS NOT NULL)`,
    ),
    // Suggestions exist only once a parse succeeded. Without this a `failed` row could carry a
    // payload the worker would then be offered — the parse's own rejection, shown as advice.
    check("wri_suggestions_chk", sql`${t.suggestionsEnc} IS NULL OR ${t.status} = 'parsed'`),
  ],
).enableRLS(); // FORCE + REVOKE carried by the migration, like every other worker table
