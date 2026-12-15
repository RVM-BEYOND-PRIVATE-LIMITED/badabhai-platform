/**
 * Deterministic, in-memory stand-in for the NestJS admin API used by the browser smoke suite.
 *
 * It exists so the real admin-web server (pages, BFF route handlers, client islands) can be
 * exercised in a browser with no Postgres/Redis/API stack. It is NOT a production mock: only
 * the handful of read endpoints those screens call are answered, every payload matches the real
 * server DTO's shape closely enough to pass admin-web's Zod schemas, and every value is marked
 * test-only. Requests without the test bearer token get 401 so unauthenticated flows can be
 * asserted for real.
 */
import { createServer } from "node:http";

const PORT = Number(process.env.FAKE_ADMIN_API_PORT ?? 3101);
const TEST_TOKEN = "test-admin-token";

const CAPABILITIES = [
  "read_events",
  "read_entities",
  "read_identity",
  "read_candidates",
  "manage_student_visibility",
  "edit_candidates",
  "reveal_pii",
  "manage_worker_account",
  "read_business_numbers",
];

const COMPANY_ID = "11111111-1111-4111-8111-111111111111";

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function todayIst() {
  const ist = new Date(Date.now() + 330 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

function windowDaysOf(url) {
  const raw = Number(
    url.searchParams.get("windowDays") ?? url.searchParams.get("window_days") ?? 30,
  );
  return [7, 30, 90].includes(raw) ? raw : 30;
}

function healthPayload() {
  return {
    status: "ok",
    service: "badabhai-api",
    environment: "test",
    build: "test-br0wser",
    timestamp: new Date().toISOString(),
    checks: {
      database: "ok",
      redis: "ok",
      deletion_sweep: "ok",
      candidate_index: "ok",
      ai_service: "ok",
      ai_posture: "real",
      ai_tasks: [],
      ai_tasks_window_hours: 24,
      storage_config: {
        supabase: "configured",
        buckets: { resumes: true },
        resume_render_enabled: false,
        armed_without_credentials: false,
      },
    },
  };
}

function metricsPayload(days) {
  return {
    window_days: days,
    by_event_name: [
      { key: "application.submitted", count: days * 3 },
      { key: "unlock.granted", count: days },
    ],
    by_day: [{ day: todayIst(), count: days * 2 }],
    by_actor_type: [{ key: "worker", count: days * 2 }],
    funnel: [
      {
        event_name: "feed.shown",
        count: days * 10,
        distinct_subjects: days * 4,
        suppressed: false,
      },
      {
        event_name: "application.submitted",
        count: days * 3,
        distinct_subjects: 2,
        suppressed: true,
      },
    ],
    breaches: [],
    k_anon_floor: 5,
  };
}

function aiCostPayload(days) {
  return {
    accruing_since: "2026-08-17T01:00:00.000Z",
    is_lifetime_total: false,
    caveat: "totals_accrue_from_migration_0077_no_backfill",
    total_cost_inr: "23.750000",
    total_calls: 156,
    real_calls: 146,
    by_provider: [
      {
        provider: "google",
        total_cost_inr: "12.500000",
        call_count: 100,
        real_call_count: 90,
        first_recorded_at: "2026-08-18T09:00:00.000Z",
      },
    ],
    by_task_type: [
      {
        task_type: "profiling_chat_turn",
        total_cost_inr: "15.000000",
        call_count: 120,
        real_call_count: 120,
      },
    ],
    per_profile: {
      since: "2026-08-17T01:00:00.000Z",
      profiling_task_types: ["profiling_chat_turn"],
      profiling_cost_inr: "15.000000",
      profiling_calls: 120,
      profiling_real_calls: 120,
      profiles_extracted_or_confirmed: 20,
      cost_per_profile_inr: "0.750000",
      basis: "profiling_spend_per_completed_profile_incl_abandoned_interviews",
      window_caveat: "interviews_straddling_the_accrual_bound_are_split",
      erasure_caveat: "erased_workers_leave_the_count_but_not_the_spend",
    },
    cap_breaches: {
      window_days: days,
      total: 0,
      scope: "cap_breaches_cover_profile_extraction_only",
      by_reason: [],
    },
  };
}

function dashboardSummaryPayload(days) {
  return {
    generated_at: new Date().toISOString(),
    ai_cost: aiCostPayload(days),
    volume: {
      workers: {
        total: 120,
        by_status: [
          { key: "active", count: 110 },
          { key: "pending", count: 8 },
          { key: "suspended", count: 2 },
        ],
        pending_deletion: 0,
      },
      worker_profiles: {
        workers_with_profile: 95,
        by_status: [{ key: "ready", count: 95 }],
      },
      job_postings: {
        total: 40,
        by_status: [
          { key: "open", count: 12 },
          { key: "closed", count: 28 },
        ],
      },
      applications: { total: 210, applied: 150 },
      payers: {
        total: 40,
        by_role: [{ key: "employer", count: 33 }],
        by_status: [{ key: "active", count: 36 }],
      },
      unlocks: { issued: 57 },
      resumes: { total: 88 },
    },
  };
}

function overviewPayload(days) {
  const perWindow = {
    7: {
      newCandidates: 7,
      prevCandidates: 3,
      newCompanies: 2,
      prevCompanies: 1,
      postings: 4,
      prevPostings: 2,
      applies: 11,
      prevApplies: 6,
      unlocks: 5,
      prevUnlocks: 2,
    },
    30: {
      newCandidates: 30,
      prevCandidates: 20,
      newCompanies: 12,
      prevCompanies: 8,
      postings: 18,
      prevPostings: 12,
      applies: 44,
      prevApplies: 30,
      unlocks: 20,
      prevUnlocks: 14,
    },
    90: {
      newCandidates: 90,
      prevCandidates: 70,
      newCompanies: 25,
      prevCompanies: 18,
      postings: 45,
      prevPostings: 30,
      applies: 120,
      prevApplies: 90,
      unlocks: 55,
      prevUnlocks: 40,
    },
  }[days];
  const day = todayIst();
  return {
    generated_at: new Date().toISOString(),
    window_days: days,
    comparison_days: days,
    candidates: {
      total: 120,
      new_in_window: perWindow.newCandidates,
      previous_new: perWindow.prevCandidates,
      by_status: [
        { key: "active", count: 110 },
        { key: "pending", count: 8 },
        { key: "suspended", count: 2 },
      ],
    },
    companies: {
      total: 40,
      new_in_window: perWindow.newCompanies,
      previous_new: perWindow.prevCompanies,
      by_kind: [
        { key: "employer", count: 33 },
        { key: "agent", count: 7 },
      ],
      by_status: [
        { key: "active", count: 36 },
        { key: "pending", count: 2 },
        { key: "suspended", count: 1 },
        { key: "archived", count: 1 },
      ],
      by_verification: [
        { key: "verified", count: 30 },
        { key: "pending", count: 10 },
      ],
    },
    activity: {
      applications_applied: perWindow.applies,
      previous_applications_applied: perWindow.prevApplies,
      unlocks_issued: perWindow.unlocks,
      previous_unlocks_issued: perWindow.prevUnlocks,
      postings_published: perWindow.postings,
      previous_postings_published: perWindow.prevPostings,
      postings_open: 12,
      postings_total: 40,
    },
    series: [
      {
        day,
        new_candidates: perWindow.newCandidates,
        new_companies: perWindow.newCompanies,
        postings_published: perWindow.postings,
        applications_applied: perWindow.applies,
        unlocks_issued: perWindow.unlocks,
      },
    ],
  };
}

function companiesSummaryPayload() {
  return {
    total: 40,
    by_kind: [
      { key: "employer", count: 33 },
      { key: "agent", count: 7 },
    ],
    by_status: [
      { key: "active", count: 36 },
      { key: "pending", count: 2 },
      { key: "suspended", count: 1 },
      { key: "archived", count: 1 },
    ],
    by_verification: [
      { key: "verified", count: 30 },
      { key: "pending", count: 10 },
    ],
    new_30d: 12,
  };
}

function candidatesSummaryPayload() {
  return {
    total: 120,
    new_30d: 30,
    by_status: [
      { key: "active", count: 110 },
      { key: "pending", count: 8 },
      { key: "suspended", count: 2 },
    ],
    by_profile_status: [{ key: "ready", count: 95 }],
    quick: {
      with_resume: 88,
      sharing_consent: 70,
      profile_ready: 95,
      flagged: 1,
      deletion_scheduled: 0,
      is_test_account: 3,
      institute_linked: 15,
    },
    facets: {
      trades: [{ id: "dom_welder", label: "Welding", value: "dom_welder", count: 12 }],
      roles: [{ id: "role_tig_welder", label: "TIG Welder", value: "role_tig_welder", count: 4 }],
      domains: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          label: "Manufacturing",
          value: "22222222-2222-4222-8222-222222222222",
          count: 30,
        },
      ],
      cities: [{ value: "Pune", count: 20 }],
      states: [{ value: "Maharashtra", count: 25 }],
      languages: [{ value: "hindi", count: 40 }],
      availability: [{ value: "immediate", count: 30 }],
      shifts: [{ value: "day", count: 35 }],
      education: [{ value: "iti", count: 20 }],
      skills: [
        { value: "CNC turning", count: 9 },
        { value: "TIG welding", count: 4 },
      ],
    },
  };
}

function studentsSummaryPayload() {
  return {
    total: 15,
    visible: 12,
    hidden: 3,
    import_runs: [{ value: "2026-11", count: 15, visible: 12, hidden: 3 }],
    branches: [{ value: "Faridabad", count: 15, visible: 12, hidden: 3 }],
    courses: [{ value: "CNC", count: 15, visible: 12, hidden: 3 }],
  };
}

function companyRow() {
  return {
    id: COMPANY_ID,
    org_id: "33333333-3333-4333-8333-333333333333",
    org_name: "Acme Fabrication Pvt Ltd",
    kind: "employer",
    status: "active",
    previous_status: null,
    verification_status: "verified",
    cities: ["Pune"],
    member_count: 1,
    members: [],
    last_login_at: null,
    created_at: "2026-10-01T10:00:00.000Z",
  };
}

function candidateSearchPayload(body) {
  const skillFilter = Array.isArray(body?.filters?.skills) ? body.filters.skills : [];
  return {
    candidates: [
      {
        worker_id: "44444444-4444-4444-8444-444444444444",
        status: "active",
        flagged: false,
        is_test_account: false,
        deletion_scheduled_at: null,
        employer_sharing_consent: true,
        current_city: "Pune",
        current_state: "Maharashtra",
        canonical_trade_id: null,
        canonical_role_id: null,
        job_domain_id: null,
        trade_label: "CNC Operator",
        role_label: "CNC Operator",
        domain_label: "Manufacturing",
        total_experience_years: "6.0",
        role_experience_months: 72,
        salary_min_inr: null,
        salary_max_inr: null,
        salary_period: null,
        availability_status: "immediate",
        shift_preference: "day",
        form_level: "easy",
        skills: ["CNC turning", "Fanuc"],
        languages: ["hindi"],
        education_level: "iti",
        resume_count: 1,
        latest_resume_status: "ready",
        latest_resume_version: 1,
        profile_status: "ready",
        profile_source: "voice",
        app_version: "1.0.0",
        last_active_at: "2026-12-14T10:00:00.000Z",
        created_at: "2026-12-01T10:00:00.000Z",
        updated_at: "2026-12-14T10:00:00.000Z",
        ai_cost_inr: "0.500000",
        referral_source: null,
        name: "Asha Test",
      },
    ],
    page: body?.page ?? 1,
    page_size: body?.page_size ?? 50,
    total: 1,
    total_pages: 1,
    counts: {
      by_status: [{ value: "active", count: 1 }],
      by_trade: [{ value: "CNC machining", count: 1 }],
      by_city: [{ value: "Pune", count: 1 }],
      by_profile_status: [{ value: "ready", count: 1 }],
    },
    q_type: null,
    __skillFilterSeen: skillFilter,
  };
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  const path = url.pathname;

  if (path === "/health") {
    send(res, 200, healthPayload());
    return;
  }

  const auth = req.headers.authorization ?? "";
  if (path.startsWith("/admin/") && auth !== `Bearer ${TEST_TOKEN}`) {
    send(res, 401, { error: { message: "unauthorized" } });
    return;
  }

  if (req.method !== "GET" && req.method !== "POST") {
    send(res, 405, { error: { message: "method not allowed" } });
    return;
  }

  if (path === "/admin/me") {
    send(res, 200, { admin_id: "test-admin", role: "ops_admin", capabilities: CAPABILITIES });
    return;
  }
  if (path === "/admin/events/metrics") {
    send(res, 200, metricsPayload(windowDaysOf(url)));
    return;
  }
  if (path === "/admin/dashboard/summary") {
    send(res, 200, dashboardSummaryPayload(windowDaysOf(url)));
    return;
  }
  if (path === "/admin/dashboard/overview") {
    send(res, 200, overviewPayload(windowDaysOf(url)));
    return;
  }
  if (path === "/admin/directory/companies/summary") {
    send(res, 200, companiesSummaryPayload());
    return;
  }
  if (path === "/admin/directory/candidates/summary") {
    send(res, 200, candidatesSummaryPayload());
    return;
  }
  if (path === "/admin/directory/students/summary") {
    send(res, 200, studentsSummaryPayload());
    return;
  }
  if (path === "/admin/companies") {
    send(res, 200, {
      items: [companyRow()],
      page: 1,
      page_size: 25,
      total: 1,
      total_pages: 1,
      name_search_available: true,
    });
    return;
  }
  if (path === `/admin/payers/${COMPANY_ID}`) {
    send(res, 200, {
      id: COMPANY_ID,
      org_name: null,
      role: "employer",
      status: "active",
      previous_status: null,
      created_at: "2026-10-01T10:00:00.000Z",
      updated_at: "2026-10-01T10:00:00.000Z",
      credit_balance: 42,
      posting_count: 5,
      open_posting_count: 2,
      unlock_count: 3,
    });
    return;
  }
  if (path === `/admin/payers/${COMPANY_ID}/payment-history`) {
    send(res, 200, {
      payer_id: COMPANY_ID,
      member_payer_ids: [],
      items: [
        {
          id: "pay-1",
          date: "2026-10-02T10:00:00.000Z",
          type: "credit_purchase",
          item: "Credit pack",
          credits: 20,
          amount_inr: 2000,
          status: "paid",
          provider_reference: null,
          simulated: false,
        },
      ],
      nextCursor: null,
      totals: { inr_spent: 2000, credits_bought: 20, credits_used: 3, balance: 42 },
      payments: { mode: "mock", blocked_reason: null },
    });
    return;
  }
  if (path === "/admin/candidates/search" && req.method === "POST") {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        send(res, 400, { error: { message: "invalid json" } });
        return;
      }
      send(res, 200, candidateSearchPayload(body));
    });
    return;
  }

  send(res, 404, { error: { message: `no fake handler for ${req.method} ${path}` } });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`fake admin API listening on http://127.0.0.1:${PORT}`);
});
