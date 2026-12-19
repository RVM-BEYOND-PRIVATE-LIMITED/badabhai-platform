-- ===========================================================================
-- 0210 - widen the five role_kind CHECKs to the 65 declared kinds, and switch on
-- the two #3278 design trades at deploy (owner decision 19 Dec 2026).
--
-- PURELY ADDITIVE at the vocabulary level: DROP + ADD of the five NULL-tolerant
-- CHECKs, each re-closing the prior 63-kind list plus `civil_structural_designer`
-- and `architectural_designer`. No column is added, dropped or rewritten; no
-- backfill. Same shape as 0196/0197/0198. The model-level tripwires in
-- `migration-0131-job-role-kind.test.ts` and
-- `migration-0124-resume-identity-role-kind.test.ts` read the drizzle model and
-- stay red until every CHECK names all 65 kinds.
--
-- RELEASE SWITCH. Owner ruling 19 Dec 2026: switch the two trades on at deploy
-- so they are postable and appear in the Campus catalogue on day one. The two
-- `trade_release` rows seed `posting_enabled = true`, `form_enabled = false`
-- (the Wave 1–3 handoff shape; form hand-over waits for voice sign-off). The
-- INSERT is safe if a row already exists (manual admin flip) because it only
-- turns posting on and leaves form_enabled to an explicit owner flip.
--
-- DEPLOY ORDER - APPLY-BEFORE-DEPLOY. The API and Campus readers name the new
-- role kinds in the posting catalogue and the widened CHECK must accept them
-- before a posting or release row is written. On an unmigrated database the
-- new build's posting writes fail with 23514 for the new kinds. An OLD build on
-- a migrated database is fine (a superset). No new schema-contract entries: the
-- checked objects are the 0131 / 0124 / 0198 ones, already registered.
--
-- LOCKS. Each validated ADD CONSTRAINT CHECK takes ACCESS EXCLUSIVE and scans its
-- table; the tables are small and the scan is milliseconds. Wrap all statements
-- in ONE `BEGIN; SET LOCAL lock_timeout = '3s'; ... COMMIT;` and retry on 55P03.
--
-- VERIFY AFTER APPLYING:
--   SELECT role_kind, posting_enabled, form_enabled FROM trade_release
--   WHERE role_kind IN ('civil_structural_designer', 'architectural_designer');
-- must show two rows, posting true, form false.
--
-- ROLLBACK. Roll back the code first, then re-run the prior migrations'
-- DROP + ADD CONSTRAINT statements (0196, 0197, 0198) to restore the 63-kind
-- lists, and delete the two trade_release rows only after the code is rolled
-- back and no posting references them. A schema rollback rejects every stored
-- pick of the two new kinds.
-- ===========================================================================
ALTER TABLE "worker_resume_import" DROP CONSTRAINT "wri_association_kind_chk";--> statement-breakpoint
ALTER TABLE "worker_resume_import" DROP CONSTRAINT "wri_identity_role_kind_chk";--> statement-breakpoint
ALTER TABLE "job_postings" DROP CONSTRAINT "job_postings_role_kind_chk";--> statement-breakpoint
ALTER TABLE "jobs" DROP CONSTRAINT "jobs_role_kind_chk";--> statement-breakpoint
ALTER TABLE "trade_release" DROP CONSTRAINT "trade_release_role_kind_chk";--> statement-breakpoint
ALTER TABLE "worker_resume_import" ADD CONSTRAINT "wri_association_kind_chk" CHECK ("worker_resume_import"."association_kind" IS NULL OR "worker_resume_import"."association_kind" IN ('cnc_turner', 'vmc_milling', 'cnc_grinding', 'cam_programmer', 'cad_draughtsman', 'conventional_machinist', 'tool_die_maker', 'welder', 'sheet_metal_worker', 'press_operator', 'painter_coating', 'fitter', 'maintenance_technician', 'industrial_electrician', 'assembly_line_worker', 'quality_inspector', 'injection_moulding_operator', 'mould_die_maker', 'blow_moulding_operator', 'rubber_moulding_operator', 'plastic_process_technician', 'cad_designer_3d', 'plc_automation_technician', 'edm_wirecut_operator', 'heat_treatment_technician', 'production_supervisor', 'foundry_forging_operator', 'gear_cutting_operator', 'boring_machine_operator', 'spm_finishing_operator', 'cnc_router_operator', 'fabricator', 'tube_bending_operator', 'foundry_operator', 'die_casting_operator', 'forging_operator', 'plating_operator', 'plastic_extrusion_operator', 'cmm_operator', 'ndt_technician', 'calibration_technician', 'material_lab_technician', 'quality_engineer', 'robot_operator_programmer', 'instrumentation_technician', 'hvac_rac_technician', 'utility_operator', 'maintenance_engineer', 'service_engineer', 'production_engineer', 'process_engineer', 'npd_engineer', 'safety_officer', 'project_site_engineer', 'technical_sales_engineer', 'ppc_engineer', 'store_keeper', 'purchase_engineer', 'dispatch_logistics_executive', 'forklift_operator', 'crane_operator', 'cae_analyst', 'piping_designer', 'civil_structural_designer', 'architectural_designer'));--> statement-breakpoint
ALTER TABLE "worker_resume_import" ADD CONSTRAINT "wri_identity_role_kind_chk" CHECK ("worker_resume_import"."identity_role_kind" IS NULL OR "worker_resume_import"."identity_role_kind" IN ('cnc_turner', 'vmc_milling', 'cnc_grinding', 'cam_programmer', 'cad_draughtsman', 'conventional_machinist', 'tool_die_maker', 'welder', 'sheet_metal_worker', 'press_operator', 'painter_coating', 'fitter', 'maintenance_technician', 'industrial_electrician', 'assembly_line_worker', 'quality_inspector', 'injection_moulding_operator', 'mould_die_maker', 'blow_moulding_operator', 'rubber_moulding_operator', 'plastic_process_technician', 'cad_designer_3d', 'plc_automation_technician', 'edm_wirecut_operator', 'heat_treatment_technician', 'production_supervisor', 'foundry_forging_operator', 'gear_cutting_operator', 'boring_machine_operator', 'spm_finishing_operator', 'cnc_router_operator', 'fabricator', 'tube_bending_operator', 'foundry_operator', 'die_casting_operator', 'forging_operator', 'plating_operator', 'plastic_extrusion_operator', 'cmm_operator', 'ndt_technician', 'calibration_technician', 'material_lab_technician', 'quality_engineer', 'robot_operator_programmer', 'instrumentation_technician', 'hvac_rac_technician', 'utility_operator', 'maintenance_engineer', 'service_engineer', 'production_engineer', 'process_engineer', 'npd_engineer', 'safety_officer', 'project_site_engineer', 'technical_sales_engineer', 'ppc_engineer', 'store_keeper', 'purchase_engineer', 'dispatch_logistics_executive', 'forklift_operator', 'crane_operator', 'cae_analyst', 'piping_designer', 'civil_structural_designer', 'architectural_designer'));--> statement-breakpoint
ALTER TABLE "job_postings" ADD CONSTRAINT "job_postings_role_kind_chk" CHECK ("job_postings"."role_kind" IS NULL OR "job_postings"."role_kind" IN ('cnc_turner', 'vmc_milling', 'cnc_grinding', 'cam_programmer', 'cad_draughtsman', 'conventional_machinist', 'tool_die_maker', 'welder', 'sheet_metal_worker', 'press_operator', 'painter_coating', 'fitter', 'maintenance_technician', 'industrial_electrician', 'assembly_line_worker', 'quality_inspector', 'injection_moulding_operator', 'mould_die_maker', 'blow_moulding_operator', 'rubber_moulding_operator', 'plastic_process_technician', 'cad_designer_3d', 'plc_automation_technician', 'edm_wirecut_operator', 'heat_treatment_technician', 'production_supervisor', 'foundry_forging_operator', 'gear_cutting_operator', 'boring_machine_operator', 'spm_finishing_operator', 'cnc_router_operator', 'fabricator', 'tube_bending_operator', 'foundry_operator', 'die_casting_operator', 'forging_operator', 'plating_operator', 'plastic_extrusion_operator', 'cmm_operator', 'ndt_technician', 'calibration_technician', 'material_lab_technician', 'quality_engineer', 'robot_operator_programmer', 'instrumentation_technician', 'hvac_rac_technician', 'utility_operator', 'maintenance_engineer', 'service_engineer', 'production_engineer', 'process_engineer', 'npd_engineer', 'safety_officer', 'project_site_engineer', 'technical_sales_engineer', 'ppc_engineer', 'store_keeper', 'purchase_engineer', 'dispatch_logistics_executive', 'forklift_operator', 'crane_operator', 'cae_analyst', 'piping_designer', 'civil_structural_designer', 'architectural_designer'));--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_role_kind_chk" CHECK ("jobs"."role_kind" IS NULL OR "jobs"."role_kind" IN ('cnc_turner', 'vmc_milling', 'cnc_grinding', 'cam_programmer', 'cad_draughtsman', 'conventional_machinist', 'tool_die_maker', 'welder', 'sheet_metal_worker', 'press_operator', 'painter_coating', 'fitter', 'maintenance_technician', 'industrial_electrician', 'assembly_line_worker', 'quality_inspector', 'injection_moulding_operator', 'mould_die_maker', 'blow_moulding_operator', 'rubber_moulding_operator', 'plastic_process_technician', 'cad_designer_3d', 'plc_automation_technician', 'edm_wirecut_operator', 'heat_treatment_technician', 'production_supervisor', 'foundry_forging_operator', 'gear_cutting_operator', 'boring_machine_operator', 'spm_finishing_operator', 'cnc_router_operator', 'fabricator', 'tube_bending_operator', 'foundry_operator', 'die_casting_operator', 'forging_operator', 'plating_operator', 'plastic_extrusion_operator', 'cmm_operator', 'ndt_technician', 'calibration_technician', 'material_lab_technician', 'quality_engineer', 'robot_operator_programmer', 'instrumentation_technician', 'hvac_rac_technician', 'utility_operator', 'maintenance_engineer', 'service_engineer', 'production_engineer', 'process_engineer', 'npd_engineer', 'safety_officer', 'project_site_engineer', 'technical_sales_engineer', 'ppc_engineer', 'store_keeper', 'purchase_engineer', 'dispatch_logistics_executive', 'forklift_operator', 'crane_operator', 'cae_analyst', 'piping_designer', 'civil_structural_designer', 'architectural_designer'));--> statement-breakpoint
ALTER TABLE "trade_release" ADD CONSTRAINT "trade_release_role_kind_chk" CHECK ("trade_release"."role_kind" IN ('cnc_turner', 'vmc_milling', 'cnc_grinding', 'cam_programmer', 'cad_draughtsman', 'conventional_machinist', 'tool_die_maker', 'welder', 'sheet_metal_worker', 'press_operator', 'painter_coating', 'fitter', 'maintenance_technician', 'industrial_electrician', 'assembly_line_worker', 'quality_inspector', 'injection_moulding_operator', 'mould_die_maker', 'blow_moulding_operator', 'rubber_moulding_operator', 'plastic_process_technician', 'cad_designer_3d', 'plc_automation_technician', 'edm_wirecut_operator', 'heat_treatment_technician', 'production_supervisor', 'foundry_forging_operator', 'gear_cutting_operator', 'boring_machine_operator', 'spm_finishing_operator', 'cnc_router_operator', 'fabricator', 'tube_bending_operator', 'foundry_operator', 'die_casting_operator', 'forging_operator', 'plating_operator', 'plastic_extrusion_operator', 'cmm_operator', 'ndt_technician', 'calibration_technician', 'material_lab_technician', 'quality_engineer', 'robot_operator_programmer', 'instrumentation_technician', 'hvac_rac_technician', 'utility_operator', 'maintenance_engineer', 'service_engineer', 'production_engineer', 'process_engineer', 'npd_engineer', 'safety_officer', 'project_site_engineer', 'technical_sales_engineer', 'ppc_engineer', 'store_keeper', 'purchase_engineer', 'dispatch_logistics_executive', 'forklift_operator', 'crane_operator', 'cae_analyst', 'piping_designer', 'civil_structural_designer', 'architectural_designer'));
--> statement-breakpoint
INSERT INTO "trade_release" ("role_kind", "posting_enabled", "form_enabled") VALUES
	('civil_structural_designer', true, false),
	('architectural_designer', true, false)
ON CONFLICT ("role_kind") DO UPDATE SET
	"posting_enabled" = true,
	"updated_at" = now();
