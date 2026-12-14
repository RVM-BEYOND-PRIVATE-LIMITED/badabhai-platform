import { sql as dsql, type SQL } from "drizzle-orm";
import type { Database } from "./client";

/**
 * #2887 — the bulk student move's visibility switch, as the SQL the reach and search statements
 * splice in. A moved student has one `student_visibility` row; `visible` is false at import and an
 * admin turns it on. A worker with no row was never moved and is never affected.
 *
 * The reach statements ask {@link studentVisibilityPresent} and splice the filter in whenever the
 * table exists, never on a switch (reach depends on none, #2746 M2): before the migration no
 * statement names it, and once it exists only an imported student can have a row. Search, the open
 * gate and the pre-pay facts use the visibility helpers only while STUDENT_MOVE_ENABLED is on;
 * {@link notUnlinkedInstituteStudent} (R91) is applied whatever the switch says.
 */

/** `<worker>` is NOT a hidden moved student (no row, or `visible`). */
export function notHiddenStudent(workerId: SQL): SQL {
  return dsql`NOT EXISTS (
            SELECT 1 FROM student_visibility sv
            WHERE sv.worker_id = ${workerId} AND NOT sv.visible
          )`;
}

/** `<worker>` IS a hidden moved student. */
export function isHiddenStudent(workerId: SQL): SQL {
  return dsql`EXISTS (
            SELECT 1 FROM student_visibility sv
            WHERE sv.worker_id = ${workerId} AND NOT sv.visible
          )`;
}

/**
 * #3204 R91 — `<worker>` is NOT a student the student import created without a `student_ref`:
 * origin `institute`/`rvm` and NO institute link row at all (Campus Q1, option b). Only that
 * import writes such a worker (the #2752 link writes its origin and its link together, and a link
 * row is never deleted but with its worker). Applied by the company reads WHATEVER
 * STUDENT_MOVE_ENABLED says: with the switch on, `student_visibility` hides him as well; with it
 * off, this alone keeps him from companies until his ref links him.
 */
export function notUnlinkedInstituteStudent(workerId: SQL): SQL {
  return dsql`NOT (
            EXISTS (
              SELECT 1 FROM worker_origins o
              WHERE o.worker_id = ${workerId} AND o.kind = 'institute' AND o.ref = 'rvm'
            )
            AND NOT EXISTS (
              SELECT 1 FROM worker_institute_links l WHERE l.worker_id = ${workerId}
            )
          )`;
}

/** `<worker>` is a moved student whose visibility an admin turned ON. */
export function isVisibleStudent(workerId: SQL): SQL {
  return dsql`EXISTS (
            SELECT 1 FROM student_visibility sv
            WHERE sv.worker_id = ${workerId} AND sv.visible
          )`;
}

/**
 * Is `student_visibility` there? The switch can be on before the migration is applied; a
 * statement naming a missing table fails the whole transaction (42P01), so every caller asks this
 * first and runs its switch-off statement when the answer is no. `to_regclass` is a catalogue
 * lookup: cheap, and it never errors on a missing name.
 */
export async function studentVisibilityPresent(executor: Pick<Database, "execute">): Promise<boolean> {
  const rows = (await executor.execute(
    dsql`SELECT to_regclass('public.student_visibility') IS NOT NULL AS present`,
  )) as unknown as { present?: unknown }[];
  return rows[0]?.present === true;
}
