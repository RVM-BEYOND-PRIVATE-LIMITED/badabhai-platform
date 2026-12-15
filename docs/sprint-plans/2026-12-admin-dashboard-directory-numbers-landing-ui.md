# UI/UX Refresh Plan — Admin Dashboard, Directory, Numbers and Landing Page

**Date:** 15 December 2026
**Scope:** `apps/admin-web`, `apps/marketing-web`, additive API support in `apps/api`
**Status:** Approved 15 December 2026 — implementation in progress (see §10 for shipped scope)

---

## 1. Executive summary

The refresh has five connected pieces:

1. **Fix the dashboard's broken signals first.** The "health probe is unreachable" warning is a portal-side contract bug, not an API outage. The fix is small and unblocks trust in everything else on the page.
2. **Turn the admin dashboard into a command centre.** Priority inbox → marketplace KPI cards (Workers, Companies, Students, Hires) → trend and funnel charts → AI spend/health → composition → operations → recent activity, with all detail still available behind progressive disclosure.
3. **Give Companies, Candidates and Moved students a shared directory pattern.** A clickable summary-card strip (global totals + status), complete human-friendly filters, active-filter chips, "Showing X–Y of N" and one consistent DataGrid.
4. **Rebuild Numbers as a proper analytics workspace.** Real tab navigation, KPI cards, a large interactive metric chart, a compact grouped metric explorer, definitions in a drawer, and filters/cards/dialogs for the call list and launch tests.
5. **Relaunch the landing page visually without changing its copy or routes.** Keep every existing sentence, section id, CTA label, pricing line and legal line; add a branded hero product theatre, real trade photography, a "how it works" journey, trust cards, a closing CTA band, and a restrained, accessible motion system.

**Recommended campaign line for the landing refresh:** _Sahi kaam. Sahi banda._ (supporting line: _Awaaz se profile. Skill se match._) — to be approved by the owner.

### Scope assumptions

- "Companies / Candidates / Students pages" means the admin portal routes `/companies`, `/candidates` and `/students` (Moved RVM students).
- The landing page means the home page in `apps/marketing-web`; other public pages, their copy and routes stay untouched.
- All existing capability gates, body-only candidate search, identity budgets, k-anonymity suppression, mock-money tags, and honest "not available / no data" semantics are preserved.
- Backend work is listed separately because API ownership and frontend ownership are separate in `CLAUDE.md`. If one person implements both, the phases below still apply.

---

## 2. Audit findings and root causes

### 2.1 Dashboard "not working" — confirmed root cause

| Finding | Evidence | Impact |
| --- | --- | --- |
| The health probe is **always reported unreachable** when the API answers the current `/health` shape | `apps/admin-web/src/lib/events.ts` validates `checks` as `z.record(z.string(), z.string())`, but the API's `HealthChecks` includes nested `storage_config`, an `ai_tasks[]` array, numeric `ai_tasks_window_hours`, and enum values such as `real`, `mock`, `configured`. Zod rejects the response; the dashboard treats that rejection as "unreachable". | The yellow "health probe is unreachable" card appears even on a healthy API. The System page has the same bug. |
| A degraded (503) health response is thrown away | `adminFetch` throws on any non-2xx; `/health` deliberately returns a structured diagnostic body with HTTP 503 when a hard dependency is down. | A real dependency outage looks identical to "portal cannot reach API", losing the per-check detail that matters most during an incident. |
| Attention rules assume string checks | `attention.ts` and `system/page.tsx` run `healthTone` over every `checks` entry as a string. | Once the probe parses, nested checks would be skipped or misclassified unless the model is typed. |
| Cap-breach alert is generic | It says "Check which caps tripped" but does not show the reasons already available in `ai_cost.cap_breaches.by_reason`. | The operator still has to hunt for which caps tripped. |
| The window selector looks global but is not | 7/30/90 days scopes events and cap breaches only; AI spend and volume are all-time or since-accrual. | Operators can misread all-time totals as windowed figures. |

### 2.2 Dashboard information architecture

- `metrics.by_day`, `metrics.by_event_name`, `metrics.by_actor_type` are fetched but not visualised. There are no chart primitives in `admin-web` apart from an inline sparkline in Numbers.
- `VolumePanel` is a wall of nine equal tiles followed by five bucket lists; it has no top-level Workers / Companies / Students KPI row.
- Dashboard "Workers" (`workers.total` via `signedUpWorker`) and the Candidates data bank total (`admin_candidate_index`) are different populations. The dashboard must name its population precisely and not silently disagree with `/candidates`.
- There is no students count on the dashboard; moved-student visibility is a gated feature (`manage_student_visibility`).
- Every window switch is a full server navigation; charts, if added, need a stable-update path to feel interactive.

### 2.3 Companies (`/companies`)

- Total exists only in the numbered pager (`data.total`); the results line says "N companies on this page".
- No summary cards (total, Companies vs Agencies, active, pending verification, suspended/archived, newly registered).
- Kind is offered twice: as chips and again as a select inside the filter panel.
- City is free text with exact matching; no suggestions or counts. There is no registered-date filter. Active filter values are not shown as removable chips.
- Each row hydrates metrics with up to two extra API reads (`getCompanyMetrics`); at 50–100 rows this is expensive and can make the page feel slow.

### 2.4 Candidates (`/candidates`)

- Filters expose raw IDs and comma-separated text: "Trade id" (`dom_welder`), "Role id", State/City/Language as free text. Multi-select is implicit in comma syntax, which operators cannot discover.
- `institute_linked` is accepted by the API but missing from the UI. Filters for employer-sharing consent, domain, availability, shift, education and skills do not exist in the API yet.
- Filter dropdowns use only four facets returned by the current search (status, trade, city, profile status), and those facets are computed **after** filters and search are applied. Selecting `status=active` makes the status facet collapse to only that value. This is why summary cards must come from a separate, unfiltered summary read.
- Date bounds (`last_active_from/to`, `registered_from/to`) send `YYYY-MM-DD` as UTC midnight; "before 15 Dec" excludes most of 14/15 Dec in IST.
- No status snapshot cards; the total exists only in the heading.

### 2.5 Moved students (`/students`)

- The page is effectively undiscoverable: no sidebar item, no link from Candidates, and no campus page linking to it.
- It hand-rolls a `<table>` instead of using `DataGrid`, has no summary, no total, no clear-filters action and no active-filter chips.
- Batch, branch and course are raw text inputs. Select options for bulk visibility are built from the current page's rows only, so they disappear or are incomplete once filtered or past page one.
- `GET /admin/students` returns only a keyset page (`students`, `next_cursor`); there is no total or facet summary. `list-pages-grid` does not include this list yet.
- Bulk visibility is an always-visible form at the bottom with no preview of how many students the selector will change.

### 2.6 Numbers (`/numbers` and three sub-routes)

- The "tabs" are `FilterChip` links placed in the PageHeader `filters` slot; sub-pages also carry a back link to `/numbers`, duplicating navigation and making peers look like children. They do not read or behave like primary navigation.
- Weekly Numbers dumps every metric group as a five-column DataGrid with "This week / Last week / Change / Series". Around 10 groups and dozens of metrics create a wall of tables. Partially stored definitions mean the same noun ("This week") can mean a live partial week or a latest complete cohort.
- `NumbersSparkline` has no CSS (`.numbers-spark` is unstyled), is a fixed 180×44 SVG, and its only detail is native `<title>` hover text — unavailable to touch and keyboard users.
- Weeks is a free number input (1–26) with no presets, active chips or reset.
- Diagnostics, unavailable metrics and the full definitions catalogue occupy large panels at the bottom.
- Out-of-credits calls: no summary, no filters (call state / purchase history), no active chips; every row carries all five inline call-result buttons plus a phone button.
- Launch test A: the "Add factory" form is always open above the list; the grid has 10 columns including separate city, trade, phone, payment link and paid columns; no summary cards or filters.
- Launch test B: stats exist, but the Contacts cell renders a nested prose list per hire, making rows very tall and hard to scan.

### 2.7 Landing page (`apps/marketing-web`)

- The page is a clean but generic, text-only single column. There are no images, no product visual, no motion beyond control hover, no mobile navigation treatment and no sticky header.
- The hero is constrained to `--reading-max` (68ch) and never uses the brand at full strength. Shift Blue is used only for small accents, not as the confident frame the brand kit describes.
- `apps/marketing-web/src/styles/tokens.css` is an old-palette file that is no longer imported (the page imports the shared design tokens). It should be removed or clearly retired so it cannot confuse future work.
- Hard constraints to preserve (all pinned by tests):
  - hero H1, "no resume required", product line, "Companies only. Workers never pay.", trade names, pricing + GST lines, footer links, contact details, copyright;
  - one `<h1>`; no "coming soon", no placeholder text, no old entity names, no admin-portal links;
  - existing labels and destinations for both CTAs; all policy pages one click from the footer.

### 2.8 Shared technical constraints

- Admin/Marketing UI TSX may not contain raw hex or raw `px` literals (ESLint DS adherence); use tokens.
- Admin has **no Suspense or loading boundary anywhere** (`no-loading-boundary-anywhere`). In-place client busy states/skeletons inside a component are allowed; route `loading.tsx`, `<Suspense>`, `next/dynamic`, `React.lazy` are not.
- Lists use `DataGrid`; screens must still pass keyboard, 375px, ink-theme and `prefers-reduced-motion` checks.
- Motion tokens live in `@badabhai/design-tokens`; timings must use `--duration-*` / `--ease-*` tokens where the admin fences apply.

---

## 3. Design direction

### 3.1 Admin: "BadaBhai Command Center"

- **Frame:** Shift Blue `#05194C` for sidebar/structure and dark hero-style summary cards where useful; Ivory `#F3F5F4` canvas; white surfaces with 1px hairlines.
- **Accent discipline:** Safety Yellow `#FFB32C` is for primary actions, active states, key figures on navy, and focus on dark. It is **not** a chart-mark colour on white (1.79:1 contrast). On light surfaces use the Shift Blue ramp for data marks, plus semantic amber/green/red where they carry meaning.
- **Hierarchy:** status/action first (Needs attention), then 3–5 big KPI cards, then charts, then detail tables via disclosure. Avoid a grid of equally weighted tiles.
- **Card anatomy:** every KPI/summary card has a plain-language label, large tabular value (count-up), one context line (delta vs previous period, or breakdown), optional micro-chart or segmented bar, an explicit period label, and a definition tooltip with source and drill-down link. Clickable cards are real links/buttons with `aria-current` when active.
- **Charts:** simple 2D SVG charts with direct labels, labelled axes/units, zero baselines, hover **and** keyboard-focus tooltips, "View as table" alternative, and plain-text summary. No 3D, no dual axes, no pie charts with many slices; horizontal bars for category comparison and lines for time.
- **Motion (admin):** use existing tokens — count-up (`--duration-count`), line draw/bar grow ≤ 480ms, 30ms stagger for at most 8 cards, 220ms panel/drawer transitions, 140ms hover/focus fades. No looping decorative motion, no motion on numbers that misleads, all spatial motion zero under reduced motion.

### 3.2 Landing: "Sahi kaam. Sahi banda."

A confident, warm, industrial-editorial look built from the real brand kit: Shift Blue frame, Safety Yellow action accents, Ivory canvas, Kilimanjaro Sans headlines, Inter UI text, thick rounded solid icons from `@badabhai/icons`.

- **Hero:** split layout. Left carries the existing H1 and copy untouched, with added proof chips and existing CTAs. Right is a layered "product theatre": phone voice-profile conversation, floating masked candidate card with match reasons, employer shortlist strip, and a duotone worker photograph, set on a navy blueprint-grid panel.
- **Photography:** real Indian industrial workers — CNC operator, welder, CAD designer, electrician/fitter — in safety gear, eye-level and dignified. Navy duotone + Safety Yellow highlight stickers. No "sad worker" stock clichés, no fake badges/awards, no fabricated customer logos or metrics. Product UI mockups are built in HTML/CSS/SVG for crispness; photography is licensed or commissioned with signed consent.
- **Page story order:**
  1. Header (sticky, mobile sheet)
  2. Hero (existing copy + product theatre + trade chips)
  3. What BadaBhai does (existing headings/bullets, now two rich story panels: worker phone flow + employer shortlist)
  4. New: "Teen kadam, kaam shuru" two-lane journey (worker lane / employer lane)
  5. New: "Bharosa by design" trust cards (consent-first, faceless until unlocked, workers never pay, skills over keywords)
  6. Who pays (existing copy, high-contrast navy statement band)
  7. Credit packs (existing pricing cards + CTA)
  8. New closing CTA band
  9. Existing footer unchanged in content
- **Slogan/copy additions for owner approval:** _Sahi kaam. Sahi banda._ · _Awaaz se profile. Skill se match._ · _Bharosa, har hire mein._ Existing text is never rewritten or removed.

---

## 4. Page-by-page implementation plan

### 4.1 Admin Dashboard

**First: fix the health data path (P0).**

1. Add `lib/health.ts` (server-only):
   - Full Zod schema mirroring `HealthChecks`: required `database`, `redis`, `deletion_sweep`, `candidate_index`, `ai_service`, `ai_posture`, `ai_tasks[]`, `ai_tasks_window_hours`, `storage_config{buckets, resume_render_enabled, armed_without_credentials, supabase}`, plus optional/unknown future keys (`looseObject` / passthrough).
   - `fetchHealth()` calls the health URL directly (public, no token) and accepts **both 200 and 503** JSON bodies. Returns a discriminated union: `ok` (200), `degraded` (503 with valid body), `unreachable` (network error / non-JSON / invalid shape).
   - Normalize into groups: Core readiness (database, redis), Clocks (deletion sweep, candidate index), AI (service reachability, posture, per-task recorded fallback shares), Storage (configured? armed without credentials? buckets).
2. Update `getHealth()` callers:
   - Dashboard and `/system` use the new result. A 503 renders the actual checks with a "Degraded" status, not "unreachable". Only a genuine transport/shape failure reads "unreachable".
   - `/system` renders the grouped checks, build, environment, and AI task posture table instead of stringifying top-level values.
3. Rewrite `buildAdminAttention` for the typed model:
   - Critical: `database`/`redis` down, or storage `armed_without_credentials`.
   - Warning: `ai_service` down, `deletion_sweep`/`candidate_index` down, health genuinely unreachable.
   - Info: `ai_posture` mock/unknown, per-task fallback breach, feedback waiting.
   - Cap breaches: include top reason(s) from `ai_cost.cap_breaches.by_reason` as small breakdown chips and link to filtered events when a single event applies.
4. Environment badge (`lib/environment.ts`) stays separate (it already parses only `environment`), but can reuse the shared fetch helper if convenient.

**Target dashboard layout (top → bottom):**

1. **Header**
   - "Dashboard" + one-sentence description; "As of <IST time>" + environment badge; 7 / 30 / 90 segmented control (labelled "Reporting window"); manual Refresh icon button; "How these numbers are counted" button opening the definitions drawer.
   - Keep the window in the URL (`?window=30`). Do **not** style it as controlling all-time cards; each all-time widget carries an "All-time" / "Since <date>" label.

2. **Needs attention (priority inbox)**
   - Only rendered when something is wrong. 1–3 compact cards in a responsive grid, severity rail + icon + title + one-line explanation + specific action. Examples: dependency down → System; cap breaches → breakdown by reason + events link; health truly unreachable; events spine unavailable; worker feedback waiting.
   - If nothing needs attention, show a quiet "All monitored checks normal" status near the refresh time instead of an empty band.
   - No dismiss button: facts disappear when fixed.

3. **KPI cards — "Marketplace at a glance"** (3–5 depending on capability; new `/admin/dashboard/overview` read, plus `/admin/students/summary` when permitted)
   - **Candidates / Workers** — total in the data bank (matches `/candidates`), `new in window` vs previous window, status segmented bar (Active / Pending / Suspended), link to `/candidates`; "new" drills to `/candidates` with `registered_from/to` in IST.
   - **Companies** — total root organisations (matches `/companies`), Companies vs Agencies split, active, awaiting verification, new in window; links/drill-downs to `/companies?kind=…`, `/companies?verification=pending`.
   - **Moved students** (only with `manage_student_visibility`) — total, Visible vs Hidden segmented bar; links to `/students`, `/students?visible=false`.
   - **Confirmed hires** — window + all-time, comparison to previous window; link `/hires` only for roles holding `manage_companies` (otherwise plain).
   - **AI spend** — all-time accrual with exact "since <date>" caveat and cost per completed profile if available; otherwise the fifth slot is **Applications applied in window**.
   - Each card: definition info popover, count-up, delta with arrow + sign + text (not colour alone), micro-chart, period label.

4. **Charts row 1**
   - **Marketplace momentum** (wide): multi-series line/area chart, daily buckets for 7/30 days, weekly for 90 days, zero-filled in IST. Series: New candidates, New companies, New postings, Confirmed hires (or Completed profiles). Legend toggles series; tooltip shows exact values for the bucket and totals; keyboard arrow navigation across points; summary sentence above/below generated by a pure function from real values; "View as table" disclosure.
   - **Hiring funnel** (narrow): horizontal bars for the real stages `feed.shown → application.submitted → unlock.granted → contact.revealed` with distinct subjects, stage-to-stage conversion %, and stage event counts. Suppressed values show `< 5` (never 0). Clicking a stage opens `/events?eventName=…` when the role has `read_events`.

5. **Charts row 2**
   - **AI spend & reliability** (wide): horizontal stacked/grouped bar by provider and by task (switch control), cost-per-completed-profile callout with its caveats, test/real split, cap breaches by reason as horizontal bars, link to AI calls (if `read_ai_traces`) and to breach events. Exact decimal strings stay exact; mock-money tags remain.
   - **Platform composition** (narrow): stacked horizontal bars (not donuts) for Candidates by status, Companies by type + verification, Postings by status, Moved students visibility (if permitted). Every segment has a label, count and drill-down link; unknown future keys surface as "Other".

6. **Activity & operations row**
   - **Event activity**: column chart of events per IST day (zero-filled, 7/30/90), top event types as ranked horizontal bars, actor mix as three compact stats. Link to Events.
   - **Workforce operations**: actionable cards with real counts where an existing/new read provides them: active AI alerts, onboarding funnel drop-off, empty-feed workers, feedback awaiting review, out-of-credits companies (only with `read_business_numbers`). No count is invented; if a count is unavailable, the card shows only the existing action.

7. **Recent activity**: existing EventTable, compact, 8 rows, "View events".

8. **"More detail" disclosures**: the full existing Volume breakdown and AI spend tables remain here (renamed "Volume detail" / "Spend detail"), so no information is lost while the first screen stays scannable.

**Interactivity and update model**

- New server page loads initial data in parallel with `Promise.allSettled` (overview, events metrics, health, existing dashboard summary, optional students summary, optional ops reads). Each panel owns its error state; one failing read never blanks the dashboard.
- On window change, a same-origin route handler (`/dashboard/data?window=…`) returns windowed overview/event metrics, using the existing admin cookie server-side — never a browser-to-API token. A client `DashboardView` keeps all-time widgets mounted, shows a subtle busy shimmer only on windowed widgets, aborts stale requests, keeps the URL shareable, and animates figures from previous to next. No Suspense/loading boundary is introduced.
- Chart interactions: hover/focus tooltip, pinned tooltip on click/tap, legend toggle, "View as table", click-through to filtered records preserving the time window where the destination supports it. Chart data tables are always available to assistive tech.
- Responsive: at < 900px charts stack; KPI cards become a 2-column grid or horizontal scroll-snap strip; at 375px everything is one column with no page-level horizontal scroll.

**Animations**

- KPI count-up and fade on first load and on window change; chart line draws over 480ms, bars grow over 320ms; staggered card arrival ≤ 30ms × 8; tooltip/crosshair 140ms fade; legend toggle and view-as-table 140ms; number/period busy cue reuses existing shimmer. All spatial motion collapses under reduced motion.

---

### 4.2 Companies (`/companies`)

**New summary strip** (above the results, always visible even when the filter panel is collapsed on mobile):

| Card | Value shown | Click action |
| --- | --- | --- |
| Total customers | Total count + "X companies · Y agencies" + micro split bar | Clear kind/status/verification (All scope) |
| Active & verified | Count | `status=active&verification=verified` |
| Awaiting verification | Count (amber when > 0) | `verification=pending` |
| Suspended or archived | Suspended count + archived count | `status=suspended` / `status=archived` (card segments) |
| New in last 30 days | Count | `registered_from=<IST 30 days ago>` (and optional `registered_to=`) |

- Kind chips stay above the filter panel but gain counts: **All · Companies (n) · Agencies (n)**.
- Cards show full-directory counts scoped by the kind chip only; active list filters do not change card values. The results line reports "Showing 1–25 of 342 · 18 match these filters."
- Cards are links with `aria-current="true"` when their filter is the current scope.

**Filters**

- Remove the duplicate Kind select inside the panel.
- Keep: Name (disabled explanation when unavailable), Status, Verification, City, GSTIN. Change City from blind exact text to a searchable combobox/datalist sourced from a top-cities facet (with counts) while still accepting free text.
- Add: Registered from / Registered to (IST inclusive dates; new additive API query params), Order (newest/oldest), Per page. Keep API strict-query behaviour and one "Clear filters".
- Active-filter chip row with human labels and × removal (keeps the other filters, resets page to 1); panel button reads "Filters (n)" on mobile.

**Results**

- Clear numbered pager stays; header line includes total and match count. Keep columns, row actions and all error/refusal states. Optionally add a dense/comfortable toggle that is already in DataGrid.
- **Performance:** keep 25 default; do not increase. The per-row metrics composition (2 reads per row) should move behind a page-level batch read or be loaded after first paint; plan with Backend a batch/aggregate read if p95 exceeds the target.

**Animations:** summary cards count up and stagger in once; active card ring/border 140ms; chip removal 140ms; existing pending dim + shimmer on filter apply.

---

### 4.3 Candidates (`/candidates`)

**Header and sub-view**

- Keep "Candidates · <total>" as the H1; when the operator holds `manage_student_visibility`, add a peer switch **All candidates | Moved students** (links `/candidates` and `/students`) so students are discoverable without adding a 22nd sidebar row. On `/students`, Candidates stays the active sidebar section and the breadcrumb reads `Directory › Candidates › Moved students`.
- Saved views stay.

**Summary strip** (separate unfiltered `GET /admin/candidates/summary`, not derived from filtered search facets):

| Card | Value shown | Click action |
| --- | --- | --- |
| Total candidates | Total + "New in last 30 days" | Clear filters |
| Active | Count | `status=active` |
| Profile confirmed | Count with a confirmed/complete profile | `profile_status=…` with the confirmed/complete values pinned to the candidate index enums |
| Resume ready | Count with at least one resume | `has_resume=true` |
| Sharing with employers | Count with consent | `employer_sharing_consent=true` |
| Flagged / deletion due | Small attention strip or split card | `flagged=true` / `deletion_scheduled=true` |
| Moved students (if permitted) | Total · Visible / Hidden | Link `/students` |

- Cards always show global counts, so filtering to "Active" does not zero the "Pending" card. The list heading reports matches.

**Search + filters**

- Universal search stays exactly as is (term in body only, never URL; consumes the search cap).
- **Quick chips** (single click, multi-select where sensible): Active · Profile confirmed · Has resume · Sharing with employers · Moved students (`institute_linked`, already supported by API) · Flagged · Deletion scheduled.
- **Core filters** (searchable multi-select popovers with counts, not raw text):
  - Status, Trade (label + id from summary, e.g. "CNC operator"), Role, City, State, Experience min/max, Profile status.
- **More filters**:
  - Domain, Language, Availability, Shift, Education, Form level, Role experience min/max, Active on/after & on/before, Registered on/after & on/before, Has resume (Any/Yes/No), Flagged, Deletion scheduled, Test accounts.
  - API additions needed: `employer_sharing_consent` (boolean), `domain_id[]`, `availability_status[]`, `shift_preference[]`, `education_level[]`, optional `skills[]`. `institute_linked` is already accepted.
- **IST dates:** convert a date input to IST day boundaries before sending (`from` = 00:00 IST, `to` = 23:59:59.999 IST). Labels read "on or after / on or before" with a helper sentence; chips show the IST date.
- **Labels:** active chips use human labels ("Trade: CNC operator", "Active in last 30 days"), never internal IDs. Removing a chip updates the form and applies. "Clear filters" remains single and clear-all.
- Multi-select control: one reusable `FacetMultiSelect` (button + popover with search, checkbox list, counts, "Show selected", keyboard support, Escape/outside close, focus return). Keep filters as a draft until Apply; quick chips apply immediately.

**Client data flow**

- On mount, fetch summary once via same-origin route `/candidates/summary`; list reads remain as today. Filter/search/sort/page changes only refetch the list. Summary failure shows a compact "Summary unavailable · Retry" inside the strip, never blocks the list.
- Keep skeleton on first load, dimmed grid + progress line on later loads, URL sync without `q`, drawer behaviour and identity postures unchanged.

**Animations:** count-up and card stagger on first load; active card/quick-chip states transition 140ms; applied filters dim existing rows; chip removal fades 140ms; drawer unchanged.

---

### 4.4 Moved students (`/students`)

**Discoverability** — as above, via Candidates' All candidates | Moved students switch and Dashboard card; keep the `/students` URL and single capability gate.

**Summary strip** (from new `GET /admin/students/summary`):

| Card | Value | Click action |
| --- | --- | --- |
| Total moved students | Total | Clear visibility filter |
| Visible to companies | Count | `visible=true` |
| Hidden from companies | Count | `visible=false` |
| Import runs / Branches / Courses | Three counts in one card or three compact cards | Informational |

**Filters** (keep server-rendered GET form or extract a client filter bar like Companies):

- Visibility segmented chips: All · Visible · Hidden (counts).
- Import run: select from summary facets (label as short run id + count, newest first).
- Branch: searchable select from summary facets.
- Course: searchable select from summary facets.
- Active chips, Apply, Clear filters, "Showing 1–50 of 1,240" (summary total; pager stays keyset with cursor).
- All facet options come from the summary across the whole moved-student table, never from the current page.

**Results and actions**

- Move rows to `DataGrid`: Worker (link to `/candidates/:id`), Visibility pill, Import run, Branch, Course, Changed, Action.
- Keep inline `StudentVisibilitySwitch`; present its reason input as a small popover/confirm step with validation and busy/error states.
- Replace the always-open bulk form with a secondary header action **"Show / hide a group…"** opening a dialog/drawer: selector type → value (from full facets) → new state → preview "This changes N students to Visible" → reason (15–500 chars) → Confirm. Uses existing server action; success toast + `router.refresh()`; errors inline.
- Add `/students` to `list-pages-grid` and pager tests.

**Animations:** cards count up; segmented visibility control glides; dialog slides in over 220ms; affected rows refresh with existing pending cue; success toast.

---

### 4.5 Numbers workspace (`/numbers`, `/numbers/out-of-credits`, `/numbers/launch-test-a`, `/numbers/launch-test-b`)

**Shared shell**

- `PageHeader` H1 "Numbers" with one-sentence description and an **"About these numbers"** action; the definitions catalogue opens in a right-side drawer/dialog instead of a huge panel at the bottom.
- A dedicated `NumbersTabs` navigation bar directly under the header on all four routes: **Weekly numbers · Out-of-credits calls · Launch test A · Launch test B** with icons from `@badabhai/icons`. Real links with `aria-current="page"`, selected style as a clear pill/underline (not a filter chip), horizontally scrollable on mobile. Remove back links on the three peer sub-routes. Keep Finance › Numbers › view in the topbar crumb.
- Payments posture banner stays under the header; definitions drawer shows week rules, exclusions, city/trade groups, small-cell floor, version and per-metric definitions with search.
- Add `Numbers` route loading/busy feedback using existing pending cues; no Suspense boundaries.

**Weekly numbers**

1. **Context bar:** city select, trade select, week chips (4 / 12 / 26 weeks) plus custom or a compact Weeks select; Apply, Reset; "Computed <IST date/time>". Active selections summarised in the chart subtitle.
2. **KPI cards** (5, curated from live headline metrics in catalogue order; missing/unavailable values render their honest state, never 0):
   - Companies that paid (this week, delta vs last week)
   - Revenue by pack, as charged (period/last week; keeps Simulated money tag when posture is mock)
   - Completed worker profiles
   - Confirmed hires
   - Contacts opened per hire (or repeat purchase latest complete cohort if that is more useful; picked from a small constant map with fallback to the next live metric)
   - Each card: value, change with arrow/sign/colour, status chip (partial / pending / latest complete cohort / fewer than 5), sparkline, "View chart" click. Clicking selects the metric in the hero chart and highlights the card. Cards count up once.
3. **Hero chart panel — "Metric over time":**
   - Large responsive SVG line/area chart for the selected metric and filtered city/trade/weeks.
   - Units respected: counts, ₹ (paise), % (share), ratio. Y-axis ticks and labels use `formatMetricValue`; zero baseline for counts; percent 0–100; ratio 0–max.
   - Gaps: null, suppressed, pending and not-computed points are **not plotted as zero**; pending/suppressed points appear as muted markers on the baseline with an explicit label in the tooltip; before-real-payments weeks get a subtle shaded band + legend note, not dashed lines that look like data; partial current week point is hollow/dashed with a "This week in progress" note.
   - Interaction: pointer hover crosshair + tooltip (week, value, last week, change, numerator/denominator where present, frozen/pending); keyboard focusable points with ←/→/Home/End and Escape; tooltip works on touch via tap; legend for "before real payments" and "current partial week"; "View as table" opens an accessible DataGrid of every point and its state.
   - Cohort metrics: callout shows latest complete cohort week + value and states that the newest weeks are pending their window. No misleading "This week: pending" headline.
4. **Metric explorer:**
   - Group filter chips: All · Paying · Postings · Profiles · Hires · Posting choice · Welcome credits · Couldn't reach · Waivers · Revenue. Default "All" shows compact grouped rows; diagnostics hidden behind a "Show diagnostics" toggle; not-available metrics grouped under "Not measured yet" with reason + waiting issue.
   - Each metric row: title (button selecting it in the hero chart), latest value / state, change vs last week, sparkline, availability/status. Selected row highlighted. Reuse compact semantic table/list markup; no five-column wall with repeated empty cells. The call-list metric row links to `/numbers/out-of-credits`.
   - Remove the always-open "About these numbers" bottom panel and Diagnostics panel; both move behind disclosure/drawer. Keep all existing explanatory sentences where relevant (drawer, chart notes, empty states).
5. **States:** keep and restyle switched-off, tables-not-ready, refused filters, outage, no metrics states; mock money tags remain next to every affected figure, including inside cards/tooltips/tables.

**Out-of-credits calls**

- **Summary cards** (new backend summary over the full call list): Out of credits (total) · No call yet · Reached — will buy · Other outcomes (no answer / not now / declined / wrong number). Cards are filter links (`?call_state=none|reached_will_buy|…`).
- **Filters:** Call state (select or chips), Last purchase (Any / Paid before / Never paid), active chips, Clear filters. Results line "X matching · Y total".
- **Grid redesign:** Company (name link to `/companies/:id`, or short id when faceless) · Ran out (relative + title) · Last purchase (relative + pack) · Last contact opened · Last call (result pill + relative + admin short id) · Actions.
- **Actions:** Phone becomes a secondary icon/text link to `/accounts?org_id=…`; Log call becomes the row's primary small button opening a dialog. Dialog: five closed result codes as selectable cards/radios, short explanatory line ("Records the result only"), current last call shown, Cancel/Log call, pending state, error inline, success toast + row/summary refresh. Uses the existing idempotency-key handling; retry safe. Remove the five inline buttons per row.
- Empty list state kept ("Every countable company has a usable balance").

**Launch test A**

- **Header action:** primary **"Record factory"** opens a right-side drawer/dialog instead of an always-open panel. Form keeps all existing fields, validation, idempotency key, success refresh; grouped in 3 sections (Factory, Profiles sent, Payment & account) with optional fields in a disclosure. Errors focus the field; Cancel closes.
- **Summary cards** (new backend summary/facets): Factories recorded · Paid · Pending · Declined + no response · Profiles sent (sum of share_count). Result cards filter the list (`?result=paid|pending|declined|no_response`).
- **Filters:** Result, City group, Trade group (closed sets with counts), active chips, Clear filters.
- **Grid redesign (7 columns instead of 10):** Factory (name/short id + copy, phone-on-file or no-phone tag) · Market (city · trade) · Profiles sent (count + worker id chips truncated, full list in title/expand) · Sent (relative + admin) · Result pill · Payment (paid date, or link ref + created date, or "No link") · Actions ("Update" opens the existing editor in a drawer/dialog). Keep every field reachable; no lost data.

**Launch test B**

- Restyle KPI cards (Hires listed, Hires with contact count, Contacts opened, Contacts per hire with fraction tooltip).
- Grid: Contacts cell becomes a compact summary: count + outcome badges (e.g., "Hired 1 · Still talking 2") and a **"View contacts"** button that opens a drawer listing every contact: unlock id, worker id (link if present), opened time, outcome + answered by + time. No nested prose list inside table cells. Keep "No contact count — agency job / posting deleted" explanation as a short meta line with tooltip.
- Read-only; no backend change needed.

**Animations (all Numbers views):** tab active indicator/pill transitions 220ms; KPI count-up; chart line draw 480ms and transition on metric/filter change (instant under reduced motion); selected metric row/card highlight 140ms; drawer/dialog slide-in 220ms; row update after Log call/Update flashes highlight briefly; filter busy cue reuses existing pending shimmer.

---

### 4.6 Landing page (`apps/marketing-web`)

**Non-negotiables:** existing copy, CTA labels/destinations, section ids, policy/footer/legal lines and all compliance tests stay intact. Only additive copy and layout/visual treatment change. No admin-portal link, no "coming soon", no invented metrics/testimonials/logos.

**Asset plan**

- Create `apps/marketing-web/public/images/landing/`:
  - Hero photo (CNC operator or sheet-metal worker, portrait/4:5 and landscape crop) — preloaded, priority.
  - Story photos: worker on phone in workshop (4:3), factory floor/employer team (4:3), trade mosaic (welder, CAD designer, electrician, fitter; 1:1 crops).
  - Store AVIF/WebP + JPEG fallback at 640/960/1280/1600 widths; compress hard (hero mobile ≤ ~150KB, others ≤ ~120KB).
- Product mockups (phone chat, masked candidate card, shortlist, resume card) built in HTML/CSS/SVG using tokens and `@badabhai/icons`; no screenshots that contain real PII or fake systems.
- Treat photos with CSS duotone/overlay tokens (Shift Blue + Safety Yellow), rounded-2xl corners, subtle blueprint-grid/halftone art direction. Provide descriptive alt text; decorative shapes aria-hidden.
- Photo sourcing: licensed stock with model releases or a small commissioned shoot with written consent. If photos are not ready, ship the coded product mockups first and add photos behind a simple content config — never use fake documentary images.

**Section-by-section build**

1. **Header:** sticky; white/ivory with hairline, shifts to compact/high-contrast after scroll; existing logo lockup and nav labels. Add an accessible mobile menu (client island) below 900px; close on Escape/route/link; focus returns; body scroll lock optional. Keep "Company login" and add a small primary "Post a job" link if header space allows.
2. **Hero (`mkt-hero`):** full-bleed Shift Blue panel with blueprint grid, soft yellow orbital/arc shapes, generous top/bottom space. Left column: existing eyebrow, H1 (white; highlight key word in Safety Yellow via span, text unchanged), existing sub, product line, existing CTA buttons (primary yellow "Post a job", secondary outline "Get hired"), plus three new proof chips derived from existing copy ("Free for workers", "No resume required", "Faceless until you unlock"). Right column: product theatre with phone mockup + voice waveform + chat/answer chips, floating masked candidate card and shortlist card, photo card, yellow sticker "Profile ready"; subtle one-shot entrance, no looping.
3. **Trade strip:** "Built for the people who build India" (new copy) + chips for the trades already named in the hero paragraph (CNC operator, CNC/CAM programmer, sheet metal, 3D CAD designer, welder, electrician, fitter) with solid icons. Static wrapped row; if a marquee is used, add a Pause/Play control and stop under reduced motion.
4. **What BadaBhai does:** keep heading/sub and both `<article id="workers">` / `<article id="employers">` lists verbatim. Layout each as a rich story panel: copy + numbered steps on one side, visual on the other (phone chat → profile/resume for workers; ranked faceless candidates → unlock CTA for employers). Add a small caption per step only where useful.
5. **New "Teen kadam, kaam shuru" journey:** two horizontal lanes with three numbered yellow nodes each: Workers "Bol kar batao → Profile taiyaar → Sahi kaam pao"; Employers "Role post karo → Matched candidates dekho → Unlock karke hire karo". Add campaign line "Sahi kaam. Sahi banda." above. Connecting line draws on scroll once.
6. **New "Bharosa by design":** four cards with solid rounded icons: Consent-first profiles; Faceless until you choose to unlock; Workers never pay; Skills and experience over keywords. Each sentence must be backed by existing product behaviour/policy copy.
7. **Who pays:** existing heading/sub exact; present as a high-contrast band with a bold pull-statement ("Workers: ₹0" / "Companies pay to unlock or for Managed Hiring") and an icon motif. No new claims.
8. **Pricing:** keep heading, sub, pack prices/blurbs and CTA exact. Restyle cards with ticket/pack motifs, hover lift, yellow top rail; no "annual" language and no unverified "most popular" claim unless owner approves.
9. **New closing CTA band:** navy panel with "Sahi kaam. Sahi banda." + one-line supporting sentence + "Post a job" and "Get hired" reusing the same hrefs; no new destination.
10. **Footer:** keep all existing content/links/address/copyright; optionally arrange links in two clean columns on desktop.

**Motion system**

- Use shared motion tokens (`--duration-*`, `--ease-enter`, etc.); add landing-only keyframes in `globals.css` under `@media (prefers-reduced-motion: no-preference)`.
- Hero: **never hide/delay the H1 or LCP**. Text paints immediately. Only the product-theatre cards animate in once (opacity + 12px translate, 360–420ms, 60ms stagger); waveform is finite or user-triggered.
- Scroll reveals: one pattern only — fade + 8px rise (≤ 360ms) or image clip-reveal; stagger max 6 items. Implement with CSS scroll-driven animations (`animation-timeline: view()`) inside `@supports (animation-timeline: view())` and `prefers-reduced-motion: no-preference`; content is fully visible by default and without JS. Add a tiny IntersectionObserver fallback only if browser data requires it; never a scroll-event listener.
- Product mockups: chat bubbles and rank bars appear once when their section first enters; connecting lines draw once.
- Micro-interactions: button press edge + 4px arrow nudge on hover (existing tokens); pricing card hover translateY(-2px); image hover scale(1.02) inside clipped frame; header compacting via CSS scroll-driven; focus-visible always preserved.
- No autoplaying motion >5s without a visible Pause control; no parallax on large areas; no scroll hijacking; no flashing. Reduced motion = final state, opacity-only fades at most.

**Performance and constraints**

- Add `@badabhai/icons` dependency to marketing-web for consistent solid rounded icons (or inline only the handful needed if the package is heavy).
- Use `next/image` or `<picture>` with explicit width/height/sizes; preload only the hero image; lazy-load below-fold images and the mobile-nav client island; no animation library.
- Remove stale unused `src/styles/tokens.css`; keep using `@badabhai/design-tokens` via `globals.css`.
- Budgets (p75 mobile): LCP ≤ 2.5s, CLS ≤ 0.05, INP ≤ 200ms, added JS ≤ ~40KB gzipped; verify with Lighthouse and a throttled mobile profile.
- Tests: keep `page.test.tsx` and `compliance.test.tsx` green; add assertions for image alt text, presence of existing copy (already), no hidden-by-default reveal styles on content, and mobile menu accessibility.

---

## 5. API and backend workstream (additive)

All routes remain behind existing admin auth/capabilities, `Cache-Control: no-store` where identity may appear, Zod-validated, and documented. Summary reads are counts only — no names, phones or decrypted org names.

| ID | Endpoint / change | Capability | Used by | Notes |
| --- | --- | --- | --- | --- |
| B1 | `GET /admin/companies/summary` | `read_entities` | Companies cards, Dashboard | Same "one row per root organisation" predicate as list; returns total, by_kind, by_status (dense + `other`), by_verification (dense + `other`), new_in_window, top city facet. Optional kind query only. |
| B2 | `GET /admin/companies` add `registered_from`, `registered_to` (IST day, ISO) | `read_entities` | Companies filter, drill-downs | Additive strict query fields; keep sort/paging unchanged. |
| B3 | `POST /admin/candidates/search` add filters: `employer_sharing_consent`, `domain_id[]`, `availability_status[]`, `shift_preference[]`, `education_level[]`, optional `skills[]` | `read_candidates` | Candidate filters | `.strict()` schema and search cap unchanged; only filter-only reads are expanded. `institute_linked` already exists. |
| B4 | `GET /admin/candidates/summary` | `read_candidates` | Candidate cards, pickers, Dashboard | Unfiltered counts: total, new_in_window, by_status, by_profile_status (with explicit "no profile" bucket if null), quick counts (resume, consent, flagged, deletion, test, institute_linked), option facets with labels + ids + counts (trade, role, domain, city, state, language, availability, shift, education). No decrypted names. |
| B5 | `GET /admin/students/summary` | `manage_student_visibility` | Students cards/filters, Dashboard (gated) | Total, visible, hidden, import runs, branches, courses with counts; respects flag/404/503 semantics. Add `/students` to grid/fence tests. |
| B6 | `GET /admin/numbers/out-of-credits` add optional `call_state` (`none` + closed call results) and `last_purchase` (`any|paid|never`) + additive `summary` (global counts by call state) | `read_business_numbers` | Call list cards/filters | Summary counts over full call list; rows remain keyset paged; identity name budget/order unchanged; log-call endpoint unchanged. |
| B7 | `GET /admin/launch-tests/cohort` add optional `result`, `city_group`, `trade_group` + additive `summary` (total, by_result, profiles_sent) | `read_business_numbers` | Launch test A cards/filters | Summary counts only, unaffected by name budget; keyset paging preserved. |
| B8 | `GET /admin/dashboard/overview?windowDays=30` | `read_entities` | Dashboard KPI cards, momentum chart, composition/deltas | Returns window/comparison bounds in IST, current + previous window counts for candidates/companies/postings/applications/unlocks/hires, zero-filled daily/weekly series, and shared definitions. Excludes business numbers and moved students (separate gated reads). |
| B9 | Extend `/admin/events/metrics` only if needed | `read_events` | Funnel/activity charts | Existing `by_day`, `by_event_name`, `by_actor_type`, `funnel`, `breaches` cover the first release. Optionally add `by_day_by_event` later; not required for v1. |
| B10 | Health contract documentation/contract test | none | Dashboard/System | No API shape change required. Add a portal fixture parsed through the real schema and a 503 fixture. |
| B11 | Performance follow-up for company row metrics | `read_entities` | Companies list | Page-level batch read or deferred hydration for postings/balance/last-payment so 50–100 rows do not fan out into up to 200 reads. |

**Definition rules for the dashboard (must be written into the DTO docblock and UI tooltips):**

- "Candidates" = admin candidate index total (matches `/candidates`), not `signedUpWorker`; if the team prefers "Signed-up workers" instead, the card label and drill-down must match that same population. **Decision needed** (see §9).
- Companies total excludes team-member logins, exactly like `/companies`.
- "New in window" uses the entity's creation timestamp within IST day boundaries; comparison is the immediately preceding window of equal length. A 90-day window compares against the previous 90 days, not a rolling daily average.
- Series buckets are zero-filled **only for true zero activity**, never for missing reads; errors remain null/absent, not 0.
- AI spend stays all-time/since-accrual in v1 with its exact honesty markers. Do not derive a windowed spend number unless a reliable timestamped aggregate is added.
- Moved students and business-number figures stay behind their own capability reads; a dashboard card is never a way to bypass a gate.

---

## 6. Shared frontend building blocks

| Component / module | Purpose |
| --- | --- |
| `components/summary-cards.tsx` | `SummaryStrip` + `SummaryCard` (link/button/static variants, count-up, delta, split bar, info popover, active state, loading/error slot) |
| `components/charts/*` (+ pure helpers in `lib/charts/*`) | `Sparkline`, `LineAreaChart`, `BarChart`, `StackedBar`, `FunnelBars`, `ChartLegend`, `ChartTooltip`, `ChartTableToggle`; scale/tick/bucket helpers unit-tested |
| `components/facet-multi-select.tsx` | Searchable multi-select popover with counts, keyboard support, selected summary |
| `components/active-filters.tsx` | Human-labelled removable filter chips + clear-all |
| `components/definition-drawer.tsx` | Right-side dialog for metric definitions (Numbers, Dashboard "How these numbers are counted") |
| `app/(portal)/dashboard/data/route.ts` | Same-origin BFF for window changes (no direct browser-to-API access) |
| `lib/health.ts` | Typed health fetch accepting 200/503, normalised groups, reachability state |
| `lib/dashboard-overview.ts` | Zod schema + typed read for `/admin/dashboard/overview` |
| `lib/company-summary.ts`, `lib/candidate-summary.ts`, `lib/student-summary.ts` | Zod clients for B1/B4/B5 |
| `components/numbers/numbers-tabs.tsx` (moved/styled) | Real tab navigation |
| `components/numbers/metric-explorer.tsx`, `metric-chart.tsx`, `definitions-drawer.tsx`, `log-call-dialog.tsx`, `record-factory-drawer.tsx` | Numbers workspace pieces |
| `apps/marketing-web/src/components/landing/*` | `LandingHero`, `ProductTheatre`, `MobileNav`, `Reveal` (or CSS-only), `TrustCards`, `JourneyLanes` |

All components consume shared tokens only; no raw hex/px in TSX; CSS additions go in `apps/admin-web/src/app/globals.css` and `apps/marketing-web/src/app/globals.css` (or colocated CSS modules if the repo prefers; current pattern is globals).

---

## 7. Delivery phases and rough sizing

| Phase | Deliverables | Owner | Rough size |
| --- | --- | --- | --- |
| **P0 — Trust fixes & contracts** | Health parser + 503 handling + dashboard/System/attention updates; agree API contracts B1–B8; add fixtures/tests; fix page tests that pinned the buggy "unreachable" behaviour. | FE + BE | 2–3 dev-days FE, 1–2 days BE alignment |
| **P1 — Foundation + Dashboard** | Shared summary cards, chart primitives, facet multi-select, active filters, definition drawer; B1/B4/B5/B8 APIs; full Dashboard redesign with charts, cards, interactions, accessibility. | FE + BE | FE 5–7d, BE 5–7d (parallel) |
| **P2 — Directory pages** | Companies cards/filters/date range; Candidates cards, label pickers, quick chips, new filters, IST dates, Students switch; Students page rebuild (DataGrid, cards, full facets, bulk dialog); B2, B3, B4, B5 APIs. | FE + BE | FE 6–8d, BE 4–6d |
| **P3 — Numbers workspace** | Shared header/tabs; weekly KPI cards + hero chart + metric explorer + definitions drawer; Out-of-credits redesign + call dialog + B6; Launch test A drawer/cards/filters + B7; Launch test B compact contacts drawer. | FE + BE | FE 6–8d, BE 3–5d |
| **P4 — Landing page** | Photo selection/shoot, product theatre art, tokens cleanup, header/mobile nav, all landing sections, motion, image optimization, compliance/performance QA. Can start asset prep in P0/P1 to hide shoot lead time. | FE + design/content | FE 5–7d + asset lead time |
| **P5 — Hardening & rollout** | Cross-page QA matrix, keyboard/screen-reader/reduced-motion checks, ink theme, 375px/1440px visual review, perf measurement, docs (`NAVIGATION.md`, design docs), staged rollout. | FE + QA | 4–6d |

**Total:** roughly 4–6 calendar weeks with one frontend engineer and one backend engineer working in parallel, plus design/copy/photo lead time. Phases P1–P4 can overlap at the API-contract boundaries; P0 should not wait.

---

## 8. Testing, accessibility, performance and acceptance

### Test plan

- **Pure unit tests:** health normalisation (200, 503, malformed body, network error), attention rules, IST bucket/date conversion and window comparison, delta/summary formatting, chart scales/ticks/empty states, candidate filter labels and URL round-trips, numbers chart state mapping (live/partial/pending/suppressed/not computed/before real payments/frozen).
- **Render tests:** summary cards, active states, capability hiding (students, business numbers, read_identity caps), error/loading/empty states, no raw IDs, no hand-rolled tables, no Suspense/loading boundaries, existing copy pins. Update intentionally changed copy assertions in:
  - `app/(portal)/numbers/page.render.test.tsx` and sub-route tests (tab structure, cards, states),
  - `app/(portal)/companies/page.render.test.tsx` and `candidates/page.render.test.tsx`,
  - `app/(portal)/page.render.test.tsx`, `attention.test.ts`, `system` tests,
  - `list-pages-grid.test.ts` (add students; update filter-bar list),
  - landing `page.test.tsx` + `compliance.test.tsx` (should mostly pass unchanged; add new assertions only).
- **API tests:** authz per new route (allowed/forbidden/unauthorized), additive contract parity, summary totals equal sum of buckets, no name disclosure in summaries, cursor paging identities, 404/503 semantics for students flag/tables, out-of-credits/launch-test filter + summary consistency.
- **Browser/manual QA:** currently the repo has no Playwright harness; use a written QA matrix (Chrome/Edge, Android Chrome, Safari/iOS if available) covering dashboard window switch, chart keyboard/tooltips, candidate filter multi-select and drawer, students bulk dialog, numbers call logging, landing mobile nav and reduced motion. If a browser harness is introduced later, automate the dashboard and directory critical paths first.

### Accessibility acceptance

- All interactive cards/chips are links or buttons with visible focus, correct names and `aria-current`/`aria-pressed`/`aria-expanded`; no hover-only data.
- Charts: text title + summary, labelled units, accessible data table, keyboard-driven points/legend, tooltip dismissible; meaning never carried by colour alone (arrows, signs, labels, patterns).
- Dialogs/drawers: top-layer focus trap pattern already in repo (reuse `overlay-focus`), Escape closes topmost, focus returns to trigger.
- Hit targets ≥ 44px on touch; 375px no horizontal page scroll; 200% zoom usable; WCAG AA contrast in light and ink themes.
- `prefers-reduced-motion`: no count-up, chart draw, reveal, slide or stagger motion; final state always visible; no continuous loops without pause.

### Performance acceptance

- Dashboard initial load ≤ 2.5s LCP on normal office network; window switch updates in ≤ 600ms perceived with local busy cue; API overview/summary p95 target agreed (e.g., ≤ 500ms warm).
- No new N+1 queries; summary queries use existing indexes or reviewed SQL; do not regress candidate search cap behaviour.
- Landing: p75 mobile LCP ≤ 2.5s, CLS ≤ 0.05, INP ≤ 200ms; images responsive and lazy below fold; added client JS small.

### Definition of done

- P0: Dashboard/System never show "health probe unreachable" when a valid 200/503 health body is returned; tests cover actual API payload.
- Directory: every page shows total + status cards, complete filters, active chips, clear-filters, result match/total; students discoverable and on DataGrid; all three pass 375px/ink-theme/capability tests.
- Numbers: four routes share real tab navigation; Weekly has KPI cards + interactive hero chart + explorer; call list and launch tests have cards/filters/dialogs; every honesty state (mock money, partial, pending cohort, suppressed `<5`, not available, missing snapshot) still renders correctly.
- Landing: existing text/compliance tests unchanged and green; new hero/photos/journey/trust/CTA shipped; reduced motion and performance budgets verified.
- `pnpm typecheck`, `pnpm lint`, `pnpm test`, builds for admin-web and marketing-web pass; `NAVIGATION.md` and relevant design docs updated.

---

## 9. Risks and open decisions

| Risk / decision | Mitigation / recommendation |
| --- | --- |
| **Population mismatch: Dashboard "Workers" vs Candidates data bank vs moved students** | Decide and document one canonical label per number. Recommend the KPI card use the data-bank total (matches `/candidates`) and label `signedUpWorker` counts separately in detail. Needs product/backend sign-off. |
| **Summary endpoint cost** | Keep aggregates count-only, reuse the exact list predicates, add indexes only if measured; target p95; consider short server-side caching only for faceless aggregate reads if needed (never name-bearing). |
| **Dashboard interactivity without Suspense** | Use the same-origin BFF + local client busy state (Candidates pattern), not route loading boundaries. |
| **Student discoverability vs sidebar height budget** | Recommend Candidates sub-view switch + Dashboard card; avoid adding a 22nd sidebar row. |
| **Photo licensing / shoot lead time** | Start sourcing in P0; ship coded product mockups first; no fake stats or unlicensed images. |
| **Slogan/new copy** | Owner approval for "Sahi kaam. Sahi banda.", "Awaaz se profile. Skill se match.", section captions; keep all existing copy untouched. |
| **Too many metrics on dashboard** | Enforce the order: status → KPIs → trends → diagnosis → detail. Anything without a next action goes under "More detail". |
| **Chart readability in brand colours** | Never use Safety Yellow alone as a data mark on white; use Shift Blue ramp + semantic colours, direct labels, table alternative. |
| **Test churn** | Many tests pin copy/markup; update them deliberately alongside each page and add new assertions for honesty states rather than weakening them. |
| **Ownership** | Backend Platform owns B1–B11; Frontend Platform owns admin-web/marketing-web UI. If staffing is split, open backend issues with the table in §5 before starting P1. |

**Decisions requested before P1 starts**

1. Confirm scope is admin-web Companies/Candidates/Moved students (not payer-web's candidate search).
2. Approve the canonical "Candidates/Workers" total definition and the five dashboard KPI cards.
3. Approve moving Students into the Candidates sub-view instead of a new sidebar entry.
4. Approve landing slogans/new copy and the photography budget/approach (commissioned vs licensed stock vs mockup-only first release).
5. Confirm whether backend work is scheduled in parallel (needed for P1–P3).

---

## 10. Implementation status — 15 December 2026

### Shipped in `admin-web`

- **Health fix:** new typed `lib/health.ts` parses the real nested `/health` payload and accepts structured 200 and 503 bodies; Dashboard, System and `buildAdminAttention` now use it. The false “health probe is unreachable” is fixed; degraded checks and AI fallback thresholds are surfaced.
- **Dashboard:** command-centre layout with priority inbox, Marketplace cards (Candidates, Companies, Moved students when permitted, Applies, Contact unlocks), event activity column chart, hiring-funnel bars, AI spend/provider/cap-breach bars, platform composition bars, recent activity, operations hub, and full Volume/AI-spend detail inside “More detail”. Window switch and all existing partial-failure/Retry behaviour remain.
- **Companies:** summary strip (total, active, verified, awaiting verification, suspended/archived, new in 30 days), kind chips with counts, “Showing X–Y of N” results line.
- **Candidates:** unfiltered summary strip; quick filter chips; human-labelled searchable multi-select pickers with counts for trade, role, state, city, language, domain, availability, shift, education; boolean filters for sharing consent and moved students; institute-linked move count; Moved students sub-view link. IST date bounds fixed. Added API filters for `employer_sharing_consent`, `institute_linked`, `domain_id`, `availability_status`, `shift_preference`, `education_level`.
- **Moved students:** rebuilt on `DataGrid` with summary cards, visibility chips, summary-powered select filters, active chips, clear filters, results line, keyset pager and a collapsible bulk group action.
- **Numbers:** dedicated tab navigation on all four views; weekly Numbers now has KPI cards, a large interactive trend chart with keyboard focus/table alternative, grouped metric explorer with diagnostic toggle, and collapsible “About these numbers” definitions; out-of-credits has summary cards and a single “Log call” menu; Launch test A has summary cards and a collapsed “Record a factory” form; Launch test B has KPI cards, tab bar and collapsible contact details.
- **Tests:** 249 admin-web files / 3,613 tests pass; typecheck and lint pass; production build compiles (the local Windows standalone symlink copy step fails with EPERM, unrelated to app code). Marketing: 60 tests pass. API: typecheck + targeted admin route/service tests pass (dashboard, directory summary, numbers, launch tests, companies, candidates).

### Shipped in `api`

- New `admin/directory-summary` module: `GET /admin/directory/companies/summary` (`read_entities`), `GET /admin/directory/candidates/summary` (`read_candidates`), `GET /admin/directory/students/summary` (`manage_student_visibility`). Counts-only, SELECT-only, no identity resolution.
- Candidate search accepts the additive filters listed above.
- API workspace typecheck is currently blocked by pre-existing baseline errors in unrelated packages (`@badabhai/db` / `@badabhai/types` generated exports missing); new files themselves introduce no typecheck errors in the run.

### Shipped in `marketing-web`

- Full landing redesign: Shift Blue hero with product theatre built in HTML/CSS/SVG, proof chips, trade strip, rich worker/employer story panels, journey lanes, trust cards, Who pays band, restyled pricing cards, closing CTA band, accessible sticky header + mobile menu. Existing copy, ids, CTAs, pricing and legal lines preserved; stale old-palette `src/styles/tokens.css` removed. Scroll/reveal motion respects `prefers-reduced-motion` and content stays visible without JS. Marketing tests, typecheck and lint pass.

### Follow-up batch shipped (same day)

- **Out-of-credits calls:** server-side optional `call_state` and `last_purchase` filters before keyset paging, plus `GET /admin/numbers/out-of-credits/summary` (whole-list counts by call state). The page now uses global cards as filter shortcuts, select filters, active chips and Clear filters.
- **Launch test A:** server-side optional `result`, `city_group`, `trade_group` filters, plus `GET /admin/launch-tests/cohort/summary` (whole-cohort counts + profiles sent). The page now uses global cards as filter shortcuts, select filters and active chips.
- **Companies:** server-side `registered_from` / `registered_to` filters (IST day boundaries from the UI), date inputs in the filter bar, and the “New in 30 days” card now opens the filtered list.
- **Candidate filters:** added domain, availability, shift and education pickers + API filters.
- **API verification:** workspace dependency packages were built so API typecheck and the numbers/launch-tests/companies/candidates service tests run clean; added authz tests for the directory-summary controller and updated launch-tests/numbers authz route inventories.
- **Dashboard alignment with origin/main:** Recent activity panel removal (#3233) kept; the slot now carries an “Events by actor” panel (no whole-log `/events` link, matching the updated fence). Landing pricing copy follows the new no-GST/`priceLine` wording from origin (#3226).

### Final follow-up batch shipped

- **Dashboard:** new `GET /admin/dashboard/overview` (windowed new candidates/companies, postings published, applies, unlocks, current vs previous window, IST-day series), same-origin `GET /dashboard/data` BFF, and a client `DashboardView` whose 7/30/90-day control updates attention, KPI cards, "Marketplace momentum" (switchable metric), event activity, funnel, AI cap breaches, composition and actor bars in place while updating the URL with `history.replaceState`. No Suspense/loading boundary; initial HTML is still server-rendered from the same data.
- **Candidate skills filter:** `skills[]` filter (any overlap) in the search API and repo, skill facets in the candidate summary, and a Skill picker in More filters.
- **Company row metrics:** batched, deferred client read via same-origin `GET /companies/metrics?ids=...`; rows paint immediately with loading placeholders, all page rows' postings/balance/last-payment hydrate in one request after hydration, and failures render honest dashes.
- **Tests (first batch):** authz coverage for the dashboard overview route; API route/service/repository shape tests for overview + skills filter; BFF route tests for `/dashboard/data` and `/companies/metrics`; render tests for the windowed overview; updated Companies render tests for deferred metrics.

### Verification and follow-up enhancement batch

- **Original landing artwork (no stock photographs):** the in-session image generator still fails with `Invalid credential`, so the licensed stock photographs were removed and replaced with original, code-drawn inline SVG artwork authored in `apps/marketing-web/src/components/landing/workshop-art.tsx`:
  - Hero product-theatre poster card: a CNC operator in safety helmet, goggles and hi-vis jacket against a machine control-panel motif (`HeroOperatorArt`).
  - Workshop band below the story panels: welding/metal fabrication (`WelderArt`) and an Indian manufacturing floor with CNC machine rows, overhead Safety Yellow crane and workers (`FactoryFloorArt`), framed as 4:3 illustration cards with visible "Original illustration" captions.
  - All artwork uses the Shift Blue / Safety Yellow / Ivory design tokens (no raw hex/px in TSX), has descriptive accessible names, and respects reduced motion (hover scale only). No third-party images, attribution links or credits section remain; `public/images/landing/` and the photo helper files were deleted.
  - Added the missing `apps/marketing-web/src/app/icon.png` (same brand mark as admin-web), removing the `/favicon.ico` 404 from the landing page console.
- **Browser automation harness (Playwright):** `@playwright/test@1.65.0` (root devDependency), `playwright.config.ts`, and `tests/browser/`:
  - `marketing.spec.ts` (desktop + Pixel 7 projects): hero/sections and original inline SVG artwork (visible, non-zero box, accessible names, no `<img>`, no image preload), no third-party photo credit text, zero console/page errors or 4xx responses, horizontal-overflow check, reduced-motion visibility, mobile menu open/Escape/focus-return, desktop split layout.
  - `admin.spec.ts`: unauthenticated redirect + 401 BFF boundaries; Dashboard 7/30/90 in-place switch with delayed busy state, `history.replaceState` URL, no reload, momentum metric toggle, reload at `?window=7`, no whole-log `/events` link, BFF window validation; Candidates skills picker sending `filters.skills` + removable chip; Companies deferred metrics loading placeholders -> one batched `/companies/metrics` request hydrating postings/balance/last payment; malformed id list 400. Long-lived admin controls are activated through their own DOM click where the fixed navigation rail can occlude them on CI viewports, keeping the assertions about behaviour rather than geometry.
  - `tests/browser/fake-admin-api.mjs`: deterministic read-only NestJS stand-in so the real Next.js pages/route handlers run in the browser without Postgres/Redis/API. Requests without the test bearer token receive 401.
  - CI: the existing `node` job installs Chromium and runs `pnpm e2e:browser` against the production builds after `pnpm build` (so `ci-required` reaches it without adding a new path-filtered job). Locally `pnpm e2e:browser[:admin|:marketing]` runs against `next dev` using installed Chrome; `PLAYWRIGHT_USE_BUILD=1` verifies production builds locally.
  - Verified locally in dev mode: 13 passed, 2 intentionally skipped project-specific tests.
- **Verification totals:** admin-web 251 files / 3,635 tests pass; marketing-web 61 tests pass; API typecheck clean and admin targeted suites (dashboard, candidates, directory summaries, companies, numbers, launch tests) 30 files / 476 tests pass (5 DB-gated files skipped without local Postgres); repo-wide `pnpm lint` passes (2 pre-existing warnings); admin-web and marketing-web production builds compile (Windows standalone symlink copy still fails with `EPERM` after compilation, environmental).

### Notes and remaining limitations

- **Landing artwork:** the landing page now ships entirely original code-drawn artwork (no stock photography, no attribution). The image-generation tool remains unavailable here (`Invalid credential`), so original AI-generated photography could not be produced; when it works, generated photos or a commissioned consent-backed shoot can replace the hero/workshop illustration slots (`HeroOperatorArt`, `WorkshopArtFigure` in `workshop-art.tsx`) without copy changes.
- **Browser harness scope:** it covers the public landing page and admin browser-side reads (dashboard window switch, skills filter, deferred company metrics) against a deterministic fake admin API, because CI has no seeded Postgres/admin session for the browser job. Backend authz/DB flows remain covered by the existing Vitest API/e2e suites.
