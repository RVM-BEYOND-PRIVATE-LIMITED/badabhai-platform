import Link from "next/link";
import { requireCapability } from "../../../lib/auth";
import { isAdminRequestError } from "../../../lib/admin-http";
import { listMovedStudents, type MovedStudent } from "../../../lib/students";
import { getStudentsSummary, type StudentsSummary } from "../../../lib/directory-summary";
import { PageHeader } from "../../../components/page-header";
import { FilterPanel } from "../../../components/filter-panel";
import { FilterChip } from "../../../components/filter-chip-link";
import { SummaryCard, SummaryStrip } from "../../../components/summary-cards";
import { DataGrid, type GridColumn } from "../../../components/data-grid";
import { Pager } from "../../../components/pager";
import { StatusPill } from "../../../components/status-pill";
import { ACTION_ICON, Icon } from "@badabhai/icons";
import {
  BulkVisibilityControl,
  StudentVisibilitySwitch,
} from "../../../components/student-visibility-controls";
import { formatCount, formatTimestamp, shortId } from "../../../lib/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Moved students" };

function one(value: string | string[] | undefined): string | undefined {
  return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
}

/**
 * #2887 — RVM students moved into BadaBhai, hidden until an admin shows them.
 *
 * Gated on `manage_student_visibility` (super_admin, ops_admin). A 404 means the move switch is
 * off; a 503 means the table is missing. Hidden students are not matched to jobs and not shown to
 * companies.
 */
export default async function MovedStudentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireCapability("manage_student_visibility");
  const sp = await searchParams;
  const batchId = one(sp.batch_id);
  const visibleRaw = one(sp.visible);
  const visible = visibleRaw === "true" ? true : visibleRaw === "false" ? false : undefined;
  const branch = one(sp.branch);
  const course = one(sp.course);
  const cursor = one(sp.cursor);

  let page: Awaited<ReturnType<typeof listMovedStudents>> | null = null;
  let summary: StudentsSummary | null = null;
  let off = false;
  let missing = false;
  try {
    const [pageData, summaryData] = await Promise.all([
      listMovedStudents({
        ...(batchId ? { batchId } : {}),
        ...(visible !== undefined ? { visible } : {}),
        ...(branch ? { branch } : {}),
        ...(course ? { course } : {}),
        ...(cursor ? { cursor } : {}),
        limit: 50,
      }),
      Promise.resolve().then(getStudentsSummary).catch(() => null),
    ]);
    page = pageData;
    summary = summaryData;
  } catch (err) {
    if (isAdminRequestError(err) && err.status === 404) off = true;
    else if (isAdminRequestError(err) && err.status === 503) missing = true;
    else throw err;
  }

  if (off || missing) {
    return (
      <div className="page page--reading">
        <PageHeader
          title="Moved students"
          description="RVM students moved into BadaBhai, hidden until an admin shows them."
        />
        <section className="panel">
          <div className={off ? "state" : "state state--error"}>
            <h2 className="state__title">
              {off ? "The student move is not switched on yet" : "The students table is not ready"}
            </h2>
            <p className="state__body">
              {off
                ? "Until STUDENT_MOVE_ENABLED is on, no student has been moved."
                : "Retry after the migration lands."}
            </p>
          </div>
        </section>
      </div>
    );
  }

  const students = page?.students ?? [];
  const filtered = Boolean(batchId || visible !== undefined || branch || course);
  const batches = summary?.import_runs ?? [];
  const branches = summary?.branches ?? [];
  const courses = summary?.courses ?? [];

  const query = (patch: Record<string, string | undefined>, keepCursor = false) => {
    const params = new URLSearchParams();
    const merged: Record<string, string | undefined> = {
      batch_id: batchId,
      visible: visibleRaw,
      branch,
      course,
      ...(keepCursor ? { cursor } : {}),
      ...patch,
    };
    for (const [key, value] of Object.entries(merged)) {
      if (value) params.set(key, value);
    }
    const qs = params.toString();
    return qs ? `/students?${qs}` : "/students";
  };

  const chips: { key: string; label: string; href: string }[] = [];
  if (batchId) chips.push({ key: "batch", label: `Import run: ${shortId(batchId)}`, href: query({ batch_id: undefined }) });
  if (visibleRaw) chips.push({ key: "visible", label: visible ? "Visible" : "Hidden", href: query({ visible: undefined }) });
  if (branch) chips.push({ key: "branch", label: `Branch: ${branch}`, href: query({ branch: undefined }) });
  if (course) chips.push({ key: "course", label: `Course: ${course}`, href: query({ course: undefined }) });

  const columns: GridColumn<MovedStudent>[] = [
    {
      id: "worker",
      header: "Worker",
      width: "id",
      rowHeader: true,
      // The row's link (UI revamp P2a): the whole row opens the worker, so the id is its text.
      cell: (s) => <span className="mono">{shortId(s.worker_id)}</span>,
      title: (s) => s.worker_id,
    },
    {
      id: "visible",
      header: "Visible",
      width: "status",
      cell: (s) => (
        <StatusPill
          value={s.visible ? "on" : "off"}
          label={s.visible ? "Visible" : "Hidden"}
          tone={s.visible ? "ok" : "warn"}
        />
      ),
    },
    {
      id: "batch",
      header: "Import run",
      width: "short",
      cell: (s) => (s.batch_id ? <span className="mono" title={s.batch_id}>{shortId(s.batch_id)}</span> : <span className="table__meta">—</span>),
    },
    {
      id: "branch",
      header: "Branch",
      width: "short",
      cell: (s) => s.branch ?? <span className="table__meta">—</span>,
    },
    {
      id: "course",
      header: "Course",
      text: "truncate",
      cell: (s) => s.course ?? <span className="table__meta">—</span>,
    },
    {
      id: "changed",
      header: "Changed",
      width: "date",
      cell: (s) => (
        <time dateTime={s.changed_at} title={formatTimestamp(s.changed_at)}>
          {formatTimestamp(s.changed_at).split(",")[0]}
        </time>
      ),
    },
    {
      id: "action",
      header: "Action",
      width: "actions",
      cell: (s) => <StudentVisibilitySwitch workerId={s.worker_id} visible={s.visible} />,
    },
  ];

  const total = summary?.total ?? null;

  return (
    <div className="page">
      <PageHeader
        back={{ href: "/candidates", label: "Candidates" }}
        title={total !== null ? `Moved students · ${formatCount(total)}` : "Moved students"}
        description="RVM students moved into BadaBhai, hidden until an admin shows them."
        info={
          <p>
            While hidden: not matched to jobs and not shown to companies. Filters apply to the list;
            the cards always show the full moved-student picture.
          </p>
        }
        secondaryActions={
          <Link className="btn btn--ghost" href="/candidates">
            All candidates
          </Link>
        }
        filters={
          <>
            <SummaryStrip label="Moved students at a glance">
              <SummaryCard
                label="Total moved students"
                value={summary ? formatCount(summary.total) : "—"}
                countUpTo={summary?.total}
                hint="All import runs"
                href={query({ visible: undefined })}
                active={visible === undefined}
                tone="ok"
              />
              <SummaryCard
                label="Visible to companies"
                value={summary ? formatCount(summary.visible) : "—"}
                countUpTo={summary?.visible}
                hint="Shown and matched to jobs"
                href={query({ visible: "true" })}
                active={visible === true}
              />
              <SummaryCard
                label="Hidden from companies"
                value={summary ? formatCount(summary.hidden) : "—"}
                countUpTo={summary?.hidden}
                hint="Not matched, not shown"
                href={query({ visible: "false" })}
                active={visible === false}
                tone={summary && summary.hidden > 0 ? "warn" : undefined}
              />
              <SummaryCard
                label="Groups"
                value={summary ? `${batches.length} / ${branches.length} / ${courses.length}` : "—"}
                hint="Import runs / branches / courses"
                info="Distinct import runs, branches and courses across all moved students."
              />
            </SummaryStrip>

            <div className="segmented" role="group" aria-label="Visibility">
              <FilterChip selected={visible === undefined} href={query({ visible: undefined })} cursor={undefined}>
                All{summary ? ` · ${formatCount(summary.total)}` : ""}
              </FilterChip>
              <FilterChip selected={visible === true} href={query({ visible: "true" })} cursor={undefined}>
                Visible{summary ? ` · ${formatCount(summary.visible)}` : ""}
              </FilterChip>
              <FilterChip selected={visible === false} href={query({ visible: "false" })} cursor={undefined}>
                Hidden{summary ? ` · ${formatCount(summary.hidden)}` : ""}
              </FilterChip>
            </div>

            <FilterPanel
              headingId="student-filter-heading"
              heading="Filter moved students"
              filters={{ batch_id: batchId, visible: visibleRaw, branch, course }}
            >
              <form className="filters" method="get">
                <label className="field">
                  <span className="field__label">Import run</span>
                  <select className="field__input" name="batch_id" defaultValue={batchId ?? ""}>
                    <option value="">Any import run</option>
                    {batches.map((b) => (
                      <option key={b.value} value={b.value}>
                        {shortId(b.value)} · {b.count} students
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">Branch</span>
                  <select className="field__input" name="branch" defaultValue={branch ?? ""}>
                    <option value="">Any branch</option>
                    {branches.map((b) => (
                      <option key={b.value} value={b.value}>
                        {b.value} · {b.count}
                      </option>
                    ))}
                    {branch && !branches.some((b) => b.value === branch) ? (
                      <option value={branch}>{branch}</option>
                    ) : null}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">Course</span>
                  <select className="field__input" name="course" defaultValue={course ?? ""}>
                    <option value="">Any course</option>
                    {courses.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.value} · {c.count}
                      </option>
                    ))}
                    {course && !courses.some((c) => c.value === course) ? (
                      <option value={course}>{course}</option>
                    ) : null}
                  </select>
                </label>
                <input type="hidden" name="visible" value={visibleRaw ?? ""} />
                <div className="filters__actions">
                  <button className="btn btn--primary" type="submit">
                    <Icon name={ACTION_ICON.filter} />
                    Apply filters
                  </button>
                </div>
              </form>
            </FilterPanel>

            {chips.length > 0 ? (
              <ul className="chiprow" aria-label="Active filters">
                {chips.map((chip) => (
                  <li key={chip.key}>
                    <Link className="chip chip--action" href={chip.href}>
                      {chip.label} <span aria-hidden="true">×</span>
                    </Link>
                  </li>
                ))}
                <li>
                  <Link className="btn btn--ghost btn--sm" href="/students">
                    <Icon name={ACTION_ICON.clearFilters} />
                    Clear filters
                  </Link>
                </li>
              </ul>
            ) : null}
          </>
        }
      />

      <section className="panel" aria-labelledby="students-results" aria-live="polite">
        <div className="panel__head panel__head--row">
          <div>
            <h2 className="panel__title" id="students-results">
              Students
            </h2>
            <p className="panel__sub">
              {filtered
                ? `${formatCount(students.length)} on this page${total !== null ? ` · ${formatCount(total)} moved students in all` : ""}.`
                : total !== null
                  ? `Showing ${formatCount(students.length)} of ${formatCount(total)} moved students.`
                  : `${formatCount(students.length)} students on this page.`}
            </p>
          </div>
        </div>

        <div className="alert alert--info">
          <p className="alert__body">
            While hidden: not matched to jobs and not shown to companies.
          </p>
        </div>

        {students.length === 0 ? (
          <div className="state">
            <h2 className="state__title">{filtered ? "No moved students match these filters" : "No moved students here"}</h2>
            <p className="state__body">
              {filtered
                ? "Widen the filters or clear them to see every moved student."
                : "No student has been moved into BadaBhai yet."}
            </p>
            {filtered ? (
              <div className="state__actions">
                <Link className="btn btn--ghost" href="/students">
                  <Icon name={ACTION_ICON.clearFilters} />
                  Clear filters
                </Link>
              </div>
            ) : null}
          </div>
        ) : (
          <DataGrid
            id="students"
            caption="Moved students, newest first"
            columns={columns}
            rows={students}
            rowKey={(s) => s.worker_id}
            rowLink={{
              column: "worker",
              href: (s) => `/candidates/${encodeURIComponent(s.worker_id)}`,
              name: (s) => `worker ${shortId(s.worker_id)}`,
              label: (s) => `Worker ${shortId(s.worker_id)}`,
            }}
            pager={
              <Pager
                basePath="/students"
                params={{
                  batch_id: batchId,
                  visible: visibleRaw,
                  branch,
                  course,
                }}
                cursor={cursor}
                nextCursor={page?.next_cursor ?? null}
                note="The list is keyset paged, so a visibility change mid-scan cannot skip or repeat a student."
              />
            }
          />
        )}

        <details className="panel-section" style={{ marginTop: "var(--space-5)" }}>
          <summary className="btn btn--ghost btn--sm">
            <Icon name={ACTION_ICON.disclosure} className="disclosure__caret" />
            Show / hide a whole group
          </summary>
          <BulkVisibilityControl
            batches={batches.map((b) => b.value)}
            branches={branches.map((b) => b.value)}
            courses={courses.map((c) => c.value)}
          />
        </details>
      </section>
    </div>
  );
}
