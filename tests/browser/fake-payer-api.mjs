/**
 * Deterministic, in-memory stand-in for the NestJS payer API, for the company portal (payer-web).
 *
 * The admin console has `fake-admin-api.mjs`; payer-web had nothing, so its signed-in screens
 * could not be opened without the whole API, Postgres and Redis (UI revamp P4). This answers the
 * reads the portal's server render makes for a COMPANY owner — the session, credits, unlocks,
 * postings and one posting, its applicants, the Applied inbox (rows on an agency job, so view-only
 * here), the candidate search, the company profile, billing —
 * with payloads shaped to pass payer-web's Zod schemas (`src/lib/contracts.ts`). Every value is
 * made up and marked test-only. It is NOT a production mock: no write is accepted, and every
 * other route answers 404, which the portal reads as "this feature is off" and hides.
 *
 * Requests without the test bearer token get 401, so the signed-out redirect stays real. A
 * browser signs in by setting the `bb_payer_token` cookie to the token (payer-web forwards it as
 * `Authorization: Bearer …`; it never validates it itself).
 */
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.FAKE_PAYER_API_PORT ?? 3103);
const TEST_TOKEN = "test-payer-token";

const here = dirname(fileURLToPath(import.meta.url));
/** payer-web's own contract fixture for the candidate search (`lib/candidate-search.contract.test.ts`). */
const SEARCH = JSON.parse(
  readFileSync(
    join(here, "..", "..", "packages", "types", "fixtures", "candidate-search-contract.json"),
    "utf8",
  ),
);

const PAYER_ID = "22222222-2222-4222-8222-222222222222";
const ORG_ID = "23232323-2323-4323-8323-232323232323";
const posting = (n) => `33333333-3333-4333-8333-3333333333${String(n).padStart(2, "0")}`;
const worker = (n) => `44444444-4444-4444-8444-4444444444${String(n).padStart(2, "0")}`;
const unlock = (n) => `55555555-5555-4555-8555-5555555555${String(n).padStart(2, "0")}`;
const daysAgo = (d) => new Date(Date.now() - d * 86_400_000).toISOString();

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

const ME = {
  id: PAYER_ID,
  role: "employer",
  status: "active",
  orgName: "Test Fabrication Works (test)",
  email: "owner@example.test",
  phoneLast4: "0000",
  orgId: ORG_ID,
  orgRole: "owner",
  registration_complete: true,
  has_password: true,
  gstin_missing: false,
  profile_missing_fields: [],
  moved_from_campus: false,
};

const ROLES = [
  ["CNC Operator", "Pune", "open", 18000, 24000, "6-10"],
  ["VMC Setter", "Pune", "open", 22000, 30000, "3-5"],
  ["Welder (MIG)", "Chakan", "paused", 16000, 21000, "11-20"],
  ["Fitter", "Nashik", "open", 15000, 19000, "1-2"],
  ["Quality Inspector", "Pune", "draft", 20000, 26000, "1-2"],
  ["Electrician", "Talegaon", "closed", 17000, 22000, "3-5"],
];

function postingRow(i) {
  const [title, city, status, min, max, band] = ROLES[i];
  return {
    id: posting(i + 1),
    payer_id: PAYER_ID,
    created_by: PAYER_ID,
    org_label: ME.orgName,
    role_title: title,
    location_label: `${city}, MH`,
    description: "Made-up posting for the browser suite. Two shifts, PPE provided.",
    vacancy_band: band,
    status,
    skill_phrases: [],
    skill_ids: [],
    created_at: daysAgo(20 - i),
    updated_at: daysAgo(10 - i),
    closed_at: status === "closed" ? daysAgo(2) : null,
    city,
    area: null,
    pay_min: min,
    pay_max: max,
    pay_type: "monthly",
    min_experience_years: 1,
    max_experience_years: 5,
    shift: "day",
    needed_by: null,
    requirements: ["Reads drawings"],
    benefits: ["PF", "Canteen"],
  };
}
const POSTINGS = ROLES.map((_, i) => postingRow(i));

const UNLOCKS = [0, 1, 2].map((i) => ({
  unlock_id: unlock(i + 1),
  payer_id: PAYER_ID,
  worker_id: worker(i + 1),
  job_id: null,
  job_posting_id: posting(1),
  status: i === 2 ? "expired" : "granted",
  reveal_count: i === 0 ? 1 : 0,
  granted_at: daysAgo(3 + i),
  expires_at: daysAgo(-27 + i),
  open_until: null,
  created_at: daysAgo(3 + i),
}));

function applicantRow(i) {
  return {
    workerId: worker(i + 1),
    rank: i,
    score: 0.92 - i * 0.07,
    hot: i < 2,
    pushEligible: false,
    components: [{ reason: "Asked-for skill" }, { reason: "Lives nearby" }],
    experienceBand: ["3–5 years", "1–2 years", "5+ years", "Under 1 year"][i % 4],
    tradeLabel: ["CNC Operator", "CNC Turner", "VMC Operator", "Fitter"][i % 4],
    cityLabel: ["Pune", "Chakan", "Pimpri", "Pune"][i % 4],
    levelFit: ["meets", "not_confirmed", "meets", "below"][i % 4],
    stage: ["new", "shortlist", "new", "passed"][i % 4],
    firstName: ["Asha", "Ravi", "Meera", "Kiran", "Sunil", "Pooja"][i % 6],
  };
}

const PROFILE = {
  has_profile: true,
  kind: "employer",
  verification_status: "verified",
  has_gstin: true,
  has_company_contact: true,
  website: "https://example.test",
  hq_city: "Pune",
  hq_state: "Maharashtra",
  industry: "Precision machining",
  company_size: "51-200",
  profile_updated_at: daysAgo(12),
  contact: {
    gst_number: "27AAAAA0000A1Z5",
    company_phone_last4: "0000",
    company_email: "hr@example.test",
    contact_person: "Test Contact",
    address: "Plot 12, MIDC Bhosari, Pune 411026",
  },
  hiring_locations: ["Pune", "Chakan"],
  operating_cities: [],
};

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const path = url.pathname;
  if (path === "/health") return send(res, 200, { status: "ok", service: "fake-payer-api" });

  if ((req.headers.authorization ?? "") !== `Bearer ${TEST_TOKEN}`) {
    return send(res, 401, { statusCode: 401, message: "Unauthorized" });
  }
  const get = req.method === "GET";
  const post = req.method === "POST";

  if (get && path === "/payer/me") return send(res, 200, ME);
  if (get && path === "/payer/me/display-prefs")
    return send(res, 200, { theme: "light", theme_open: false });
  if (get && path === "/payer/me/phone-proof") return send(res, 200, { proven: true });
  if (get && path === "/payer/credits") {
    return send(res, 200, {
      payer_id: PAYER_ID,
      balance: 42,
      lots: [
        {
          source: "purchase",
          credits_remaining: 42,
          credits_granted: 50,
          expires_at: daysAgo(-60),
          pack_code: "pack_50",
        },
      ],
      checkout: "free",
    });
  }
  if (get && path === "/payer/credits/ledger") {
    return send(res, 200, {
      payer_id: PAYER_ID,
      ledger: [
        {
          id: unlock(90),
          delta: 50,
          reason: "pack_purchase",
          unlock_id: null,
          pack_code: "pack_50",
          payment_ref: "test-ref-1",
          price_inr: 2500,
          created_at: daysAgo(14),
        },
        {
          id: unlock(91),
          delta: -1,
          reason: "unlock_debit",
          unlock_id: unlock(1),
          pack_code: null,
          payment_ref: null,
          created_at: daysAgo(3),
        },
      ],
    });
  }
  if (get && path === "/payer/unlocks") return send(res, 200, { unlocks: UNLOCKS });
  if (get && path === "/payer/job-postings") return send(res, 200, POSTINGS);
  const one = path.match(/^\/payer\/job-postings\/([0-9a-f-]{36})$/);
  if (get && one) {
    const row = POSTINGS.find((p) => p.id === one[1]);
    return row ? send(res, 200, row) : send(res, 404, { statusCode: 404 });
  }
  const feed = path.match(/^\/payer\/reach\/jobs\/([0-9a-f-]{36})\/applicants$/);
  if (get && feed) {
    return send(res, 200, { jobId: feed[1], applicants: [0, 1, 2, 3, 4, 5].map(applicantRow) });
  }
  if (get && path === "/payer/reach/applicants") {
    const ref = { id: posting(1), title: ROLES[0][0], kind: "agency_job" };
    const applicants = [0, 1, 2].map((i) => ({ ...applicantRow(i), posting: ref }));
    return send(res, 200, { applicants, nextCursor: null, total: applicants.length });
  }
  if (get && path === "/payer/reach/applicant-stages") {
    return send(res, 200, {
      stages: ["new", "shortlist", "passed", "selected", "hired"],
      outcomeStages: false,
      rvmSignal: false,
    });
  }
  if (get && path === "/payer/posting-trades") return send(res, 200, { trades: [] });
  if (get && path === "/payer/candidates/filters") return send(res, 200, SEARCH.filters);
  if (post && path === "/payer/candidates/search") return send(res, 200, SEARCH.response);
  if (get && path === "/payer/company-profile") return send(res, 200, PROFILE);
  if (get && path === "/payer/company-profile/logo") {
    return send(res, 200, {
      logo_url: null,
      expires_in: null,
      content_type: null,
      updated_at: null,
    });
  }
  if (get && path === "/payer/billing-details") {
    return send(res, 200, {
      saved: false,
      state_code: null,
      gstin: null,
      legal_name: null,
      address: null,
    });
  }
  if (get && path === "/payer/invoices") return send(res, 200, []);

  // Everything else — the due follow-ups, managed hiring, unlock quotes and contacts, the
  // pricing catalog (payer-web falls back to its built-in one), agency reads — is "off".
  return send(res, 404, { statusCode: 404, message: "Not Found" });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`fake payer API on http://127.0.0.1:${PORT} (token ${TEST_TOKEN})`);
});
