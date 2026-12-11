# ADR-0072 — Skill origin per row, so a Campus role change replaces only Campus-form skills

- **Status:** accepted (owner rulings, 11 Dec 2026)
- **Date:** 11 Dec 2026
- **Amends:** ADR-0067 (student move), ADR-0062 (admin profile corrections, `ops` source)
- **Source of truth:** "Campus Profile Form and Transition: Final Draft" (11 Dec 2026), RVMBeyond_jobportal `docs/campus-profile-form-plan.md`, ruling D14

## 1. Context

- **Campus keeps one live profile per student** (Campus rulings D11–D13). When he changes his trade on Campus, BadaBhai must drop the old Campus-form skills and add the new ones.
- **BadaBhai stays multi-trade.** Anything the worker edited on BadaBhai is his and stays.
- **The importer can't do this today** (`apps/api/src/student-import/import-campus-students.ts`):
  1. **Shared source value.** Import-written skills are `worker_skill.source = 'ops'`, the same value admin corrections use (`apps/api/src/match/worker-skills.repository.ts`, `replaceOpsSkills`). The import's prune (`:551–589`) deletes `ops` rows not in the new list, so it can remove an admin's correction.
  2. **Lock on the whole field.** Once the worker holds any skill row of his own (`source <> 'ops'`), the import writes no skills at all (`fieldsWithOwnData`, `planFields`). A Campus role change then never reaches BadaBhai.

## 2. Decision

- **Every `worker_skill` row records its origin, with three values kept apart:**
  - **Campus form:** written by the import from the Campus profile form.
  - **Edited on BadaBhai:** the worker's own interview or edit.
  - **Admin correction:** `ops`, as today.
- **On a Campus role change, the import:**
  1. removes the **Campus-form** rows that are not in the new list;
  2. adds the new ones;
  3. rebuilds reach.

  It never touches rows edited on BadaBhai or admin corrections.
- **The lock moves from the whole skills field to the origin.** His own rows block nothing from Campus; they are simply never written or removed by the import. He may then hold two trades (the Campus one and his own), which is fine: BadaBhai is multi-trade by design.
- **Months follow the Campus rulings:**
  - "Learned in course" = 0.
  - "Used on a job" = the band he gave.
  - Training months never count.
- **The rank inputs don't change.** The engine stays v1.2, so no new `engine_version`.

## 3. Schema

- Either a new `worker_skill.source` value (for example `campus_form`), with the engine reading it exactly like `ops`, or a separate origin column. Decide from the schema at build time.
- A new migration with the next free number in `packages/db/migrations/meta/_journal.json` (`MIGRATIONS.md`).

## 4. Tests

1. A role change removes the old Campus-form skills, keeps skills edited on BadaBhai and admin `ops` corrections, and rebuilds reach.
2. A worker with his own skills still receives his Campus-form skills.
3. An admin correction survives every import run.
4. The rank output for a worker with no Campus-form rows is byte-identical before and after.

## 5. Build rulings (owner, 11 Dec 2026)

The questions and every option are in `docs/sprint-plans/campus-profile-form-phase1.md` §1.

- **Schema:** a new `worker_skill.source` value, `campus_form` (migration `0205`). Every reader
  already branches on `source`, and nothing in the rank engine or the reach statements reads it.
- **The worker's own skills edit leaves Campus-form rows alone** (Q6). To drop one, he turns it off
  ("do you want this work?"). That re-labels the row `interview`, his own, which the import never
  writes or removes.
- **A line with the form takes its match skills from the form only** (Q7). The free-text Campus
  fields still fill the profile's display text.
- **Existing import-written `ops` rows** from the 3 Dec route stay as they are. The owner counts
  them read-only, and Phase 2 relabels them (Q10).
