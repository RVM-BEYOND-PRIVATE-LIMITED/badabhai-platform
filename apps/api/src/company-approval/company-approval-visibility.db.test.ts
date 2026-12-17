import "reflect-metadata";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NotFoundException } from "@nestjs/common";
import { sql as dsql } from "drizzle-orm";
import { createDbClient, postingReviewContentHash, type DbClient } from "@badabhai/db";

import { ApplicationsRepository } from "../applications/applications.repository";
import { CampusApplicationsRepository } from "../campus-link/campus-applications.repository";
import { CampusGroup1Repository } from "../campus-link/campus-group-1.repository";
import { CampusPostingsRepository } from "../campus-link/campus-postings.repository";
import { EventsRepository } from "../events/events.repository";
import { EventsService } from "../events/events.service";
import { JobsRepository } from "../jobs/jobs.repository";
import { RvmCampusJobsRepository } from "../jobs/rvm-campus-jobs.repository";
import { MatchApplyService } from "../match/match-apply.service";
import { MatchConfigRepository } from "../match/match-config.repository";
import { MatchConfigService } from "../match/match-config.service";
import { MatchFeedRepository } from "../match/match-feed.repository";
import { WorkerSkillsRepository } from "../match/worker-skills.repository";
import { ReachRepository } from "../reach/reach.repository";
import { CompanyApprovalRepository } from "./company-approval.repository";
import { CompanyApprovalService } from "./company-approval.service";
import type { CompanyJobsVisibility } from "./company-jobs-visibility";

/**
 * #3285 (owner ruling 5) — A REJECTED OR SUSPENDED COMPANY'S OPEN JOBS ARE HIDDEN, NOT CLOSED, from
 * every worker and student read, against a real Postgres; approving it again brings them back.
 *
 * Every read is run with the switch OFF (today: everything served) and ON, for each approval state:
 * only `rejected` and `suspended` hide; `pending` and `verified` do not. Nothing is written to a
 * posting, a job or `job_reach`: the same rows serve again the moment the company is approved.
 *
 * Covered: the V1 feed, the legacy feed's two arms, detail (posting and agency job), search (and the
 * companion's window), the V1 apply gate (`findReachRow`, through `MatchApplyService.buildSnapshot`
 * with the REAL `CompanyApprovalService`), the legacy and union decision targets, the reach View B
 * source, the greyed Campus cards, the Campus jobs feed (full and `changed_since`), the Group-1 gate
 * and the Campus apply gate. Also: a team member's posting follows the ORG's record, and an agency
 * twin follows its source agency's.
 *
 * FIXTURE DATES ARE IN 2099 so these cards head any deck a shared database also carries.
 *
 * ── HOW TO RUN ────────────────────────────────────────────────────────────────
 *   RUN_DB_TESTS=1 DATABASE_URL=<a migrated LOCAL database> \
 *     pnpm --filter @badabhai/api run test company-approval-visibility.db
 */

const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

const CORRELATION = uuid(0x32850001);
const CREATED_BY = uuid(0x32850002);
/** The employer org's root login (holds `employer_profiles`). */
const ROOT = uuid(0x32850003);
/** A team member of ROOT's org (no record of its own); its posting carries its own login. */
const MEMBER = uuid(0x32850004);
/** An agency (holds `agency_profiles`); owns a `jobs` row and that job's twin. */
const AGENCY = uuid(0x32850005);
const ORG = uuid(0x32850006);
const WORKER = uuid(0x32851001);
/** A solo company, REJECTED on its own record, that later joins ROOT's (verified) team (M1). */
const SOLO = uuid(0x32850007);
/** A team whose root has NO record, and its member who is verified on a record of its own. */
const ROOT2 = uuid(0x32850008);
const MEMBER2 = uuid(0x32850009);
const ORG2 = uuid(0x3285000a);

const SKILL = "mskill_vmc_operator";
const INDUSTRY = "ind_industrial_manufacturing";
const TITLE_TOKEN = "t3285vis";

/** ROOT's own posting (audience `both`: worker AND Campus reads). */
const P_ROOT = uuid(0x32852001);
/** MEMBER's posting (tenancy off: payer_id is the member's own login). */
const P_MEMBER = uuid(0x32852002);
/** ROOT's Campus-only posting (the greyed cards). */
const P_RVM = uuid(0x32852003);
/** The agency job and its twin. */
const J_AGENCY = uuid(0x32853001);
const P_TWIN = uuid(0x32852004);

const EMPLOYER_POSTINGS = [P_MEMBER, P_ROOT].sort();
/** SOLO's own posting. */
const P_SOLO = uuid(0x32852005);
const ALL_POSTINGS = [P_ROOT, P_MEMBER, P_RVM, P_TWIN, P_SOLO];
const FIXTURES = new Set([...ALL_POSTINGS, J_AGENCY]);
const only = (ids: readonly string[]): string[] => ids.filter((id) => FIXTURES.has(id)).sort();

const ON: CompanyJobsVisibility = { hideUnapprovedCompanies: true };
const OFF: CompanyJobsVisibility = { hideUnapprovedCompanies: false };

type Status = "pending" | "verified" | "rejected" | "suspended";

describe.skipIf(!RUN)(
  "#3285 a rejected or suspended company's jobs are hidden, and come back",
  () => {
    let client!: DbClient;
    let applications!: ApplicationsRepository;
    let jobs!: JobsRepository;
    let matchFeed!: MatchFeedRepository;
    let workerSkills!: WorkerSkillsRepository;
    let reach!: ReachRepository;
    let rvmCards!: RvmCampusJobsRepository;
    let campusFeed!: CampusPostingsRepository;
    let group1!: CampusGroup1Repository;
    let campusApply!: CampusApplicationsRepository;
    let approvalRepo!: CompanyApprovalRepository;
    let matchConfig!: MatchConfigService;
    let events!: EventsService;

    const setEmployer = (status: Status) =>
      client.sql`UPDATE employer_profiles SET verification_status = ${status}, updated_at = now()
               WHERE payer_id = ${ROOT}::uuid`;
    const setAgency = (status: Status) =>
      client.sql`UPDATE agency_profiles SET verification_status = ${status}, updated_at = now()
               WHERE payer_id = ${AGENCY}::uuid`;

    /** Every worker read's fixture ids, under one visibility option. */
    async function workerReads(v: CompanyJobsVisibility) {
      const base = { workerId: WORKER, city: null, state: null, limit: 200, offset: 0 };
      return {
        feed: only(
          (await matchFeed.listFeed(WORKER, 200, {}, undefined, v)).map((r) => r.jobPostingId),
        ),
        unionArm: only(
          (
            await applications.findOpenPostingsForFeed(
              WORKER,
              500,
              { wantedSkillIds: [] },
              undefined,
              v,
            )
          ).map((r) => r.id),
        ),
        jobsArm: only(
          (await applications.findOpenJobs(WORKER, 500, {}, undefined, v)).map((r) => r.id),
        ),
        search: only(
          (
            await jobs.searchOpenPostings({
              ...base,
              q: TITLE_TOKEN,
              profileSkillIds: [],
              visibility: v,
            })
          ).rows.map((r) => r.id),
        ),
        companion: only(
          (
            await jobs.searchOpenPostings({
              ...base,
              q: null,
              profileSkillIds: [SKILL],
              publishedAfter: new Date("2098-12-31T00:00:00Z"),
              visibility: v,
            })
          ).rows.map((r) => r.id),
        ),
        detail: only(
          (
            await Promise.all(
              [P_ROOT, P_MEMBER, P_TWIN, J_AGENCY].map((id) =>
                jobs.findWorkerVisibleJobById(id, v),
              ),
            )
          ).flatMap((r) => (r ? [r.id] : [])),
        ),
        applyGate: only(
          (
            await Promise.all(
              [P_ROOT, P_MEMBER, P_TWIN].map(async (id) =>
                (await workerSkills.findReachRow(WORKER, id, v)) ? id : undefined,
              ),
            )
          ).flatMap((id) => (id ? [id] : [])),
        ),
        decision: only([
          ...(
            await Promise.all(
              [P_ROOT, P_MEMBER].map((id) => applications.findOpenPostingRef(id, v)),
            )
          ).flatMap((r) => (r ? [r.id] : [])),
          ...((await applications.findJobById(J_AGENCY, v)) ? [J_AGENCY] : []),
        ]),
        viewB: only((await reach.listOpenJobSignalRows(v)).map((r) => r.jobId)),
      };
    }

    /** Every student read's fixture ids, under one visibility option. */
    async function studentReads(v: CompanyJobsVisibility) {
      const full = await campusFeed.listFeed({ limit: 500, visibility: v });
      const delta = await campusFeed.listFeed({
        limit: 500,
        changedSince: new Date("2000-01-01T00:00:00Z"),
        visibility: v,
      });
      const g1 = await group1.posting(P_ROOT, v);
      const gate = await campusApply.postingGate(P_ROOT, undefined, v);
      return {
        cards: only((await rvmCards.listOpen({ limit: 500, visibility: v })).map((r) => r.id)),
        feed: only(full.map((r) => r.id)),
        deltaTakesApplications: delta
          .filter((r) => r.id === P_ROOT)
          .map((r) => (r as unknown as { takesApplications: boolean }).takesApplications),
        group1Hidden: g1?.hidden,
        applyGateHidden: gate?.hidden,
      };
    }

    beforeAll(async () => {
      client = createDbClient(DATABASE_URL, { max: 1 });
      await cleanup(client);
      await seed(client);
      applications = new ApplicationsRepository(client.db);
      jobs = new JobsRepository(client.db);
      matchFeed = new MatchFeedRepository(client.db);
      workerSkills = new WorkerSkillsRepository(client.db);
      reach = new ReachRepository(client.db);
      rvmCards = new RvmCampusJobsRepository(client.db);
      campusFeed = new CampusPostingsRepository(client.db);
      group1 = new CampusGroup1Repository(client.db);
      campusApply = new CampusApplicationsRepository(client.db);
      approvalRepo = new CompanyApprovalRepository(client.db);
      matchConfig = new MatchConfigService(new MatchConfigRepository(client.db));
      events = new EventsService(new EventsRepository(client.db), { NODE_ENV: "test" } as never);
    }, 60_000);

    afterAll(async () => {
      if (client !== undefined) {
        await cleanup(client);
        await client.sql.end({ timeout: 5 });
      }
    }, 60_000);

    it("the gate reads the ORG's record for a team member, its own for a root or agency", async () => {
      await setEmployer("rejected");
      expect(await approvalRepo.find(ROOT)).toEqual({
        role: "employer",
        verificationStatus: "rejected",
      });
      expect(await approvalRepo.find(MEMBER)).toEqual({
        role: "employer",
        verificationStatus: "rejected",
      });
      await setAgency("suspended");
      expect(await approvalRepo.find(AGENCY)).toEqual({
        role: "agent",
        verificationStatus: "suspended",
      });
      await setEmployer("verified");
      await setAgency("verified");
      expect(await approvalRepo.find(MEMBER)).toEqual({
        role: "employer",
        verificationStatus: "verified",
      });
      expect(await approvalRepo.find(uuid(0x3285ffff))).toBeUndefined();
    }, 30_000);

    it("switch OFF: a rejected company's jobs are served everywhere, exactly as today", async () => {
      await setEmployer("rejected");
      await setAgency("rejected");
      const w = await workerReads(OFF);
      expect(w.feed).toEqual([...EMPLOYER_POSTINGS, P_TWIN].sort());
      expect(w.unionArm).toEqual(expect.arrayContaining(EMPLOYER_POSTINGS));
      expect(w.jobsArm).toEqual([J_AGENCY]);
      expect(w.detail).toEqual([...EMPLOYER_POSTINGS, P_TWIN, J_AGENCY].sort());
      expect(w.applyGate).toEqual([...EMPLOYER_POSTINGS, P_TWIN].sort());
      expect(w.viewB).toEqual([J_AGENCY]);
      const s = await studentReads(OFF);
      expect(s.feed).toContain(P_ROOT);
      expect(s.group1Hidden).toBe(false);
      expect(s.applyGateHidden).toBe(false);
    }, 60_000);

    it.each(["rejected", "suspended"] as const)(
      "switch ON, company %s: every worker and student read hides its open jobs",
      async (status) => {
        await setEmployer(status);
        await setAgency(status);
        const w = await workerReads(ON);
        expect(w).toEqual({
          feed: [],
          unionArm: [],
          jobsArm: [],
          search: [],
          companion: [],
          detail: [],
          applyGate: [],
          decision: [],
          viewB: [],
        });
        const s = await studentReads(ON);
        expect(s.cards).toEqual([]);
        expect(s.feed).toEqual([]);
        // A `changed_since` pull still lists it, as no longer taking applications: Campus closes it.
        expect(s.deltaTakesApplications).toEqual([false]);
        expect(s.group1Hidden).toBe(true);
        expect(s.applyGateHidden).toBe(true);
      },
      60_000,
    );

    it.each(["pending", "verified"] as const)(
      "switch ON, company %s: nothing is hidden",
      async (status) => {
        await setEmployer(status);
        await setAgency(status);
        const w = await workerReads(ON);
        expect(w.feed).toEqual([...EMPLOYER_POSTINGS, P_TWIN].sort());
        expect(w.detail).toEqual([...EMPLOYER_POSTINGS, P_TWIN, J_AGENCY].sort());
        expect(w.decision).toEqual([...EMPLOYER_POSTINGS, J_AGENCY].sort());
        expect(w.jobsArm).toEqual([J_AGENCY]);
        const s = await studentReads(ON);
        expect(s.cards).toEqual([P_RVM]);
        expect(s.feed).toEqual(expect.arrayContaining([P_ROOT]));
        expect(s.deltaTakesApplications).toEqual([true]);
        expect(s.group1Hidden).toBe(false);
        expect(s.applyGateHidden).toBe(false);
      },
      60_000,
    );

    it("HIDE IS NOT A WRITE: re-approving brings every job back, untouched", async () => {
      const snapshot = async () =>
        client.sql<{ id: string; status: string; updated_at: Date }[]>`
        SELECT id::text, status, updated_at FROM job_postings
         WHERE id = ANY(${ALL_POSTINGS}::uuid[]) ORDER BY id`;
      const reachRows = async () =>
        (
          await client.sql<{ n: number }[]>`
          SELECT count(*)::int AS n FROM job_reach WHERE worker_id = ${WORKER}::uuid`
        )[0]!.n;
      await setEmployer("verified");
      await setAgency("verified");
      const before = await snapshot();
      const reachBefore = await reachRows();

      await setEmployer("rejected");
      await setAgency("suspended");
      expect((await workerReads(ON)).feed).toEqual([]);
      expect(await snapshot()).toEqual(before);
      expect(await reachRows()).toBe(reachBefore);

      await setEmployer("verified");
      await setAgency("verified");
      const back = await workerReads(ON);
      expect(back.feed).toEqual([...EMPLOYER_POSTINGS, P_TWIN].sort());
      expect(back.applyGate).toEqual([...EMPLOYER_POSTINGS, P_TWIN].sort());
      expect(back.jobsArm).toEqual([J_AGENCY]);
      expect(await snapshot()).toEqual(before);
    }, 60_000);

    it("a Campus delta pull sees the job again when its company is rejected, without a posting write", async () => {
      await setEmployer("verified");
      const cursorAt = new Date(Date.now() + 1000);
      await new Promise((r) => setTimeout(r, 1100));
      // Nothing changed since the cursor: the delta is empty for this posting.
      const quiet = await campusFeed.listFeed({
        limit: 500,
        changedSince: cursorAt,
        visibility: ON,
      });
      expect(quiet.map((r) => r.id)).not.toContain(P_ROOT);
      await setEmployer("rejected");
      const moved = await campusFeed.listFeed({
        limit: 500,
        changedSince: cursorAt,
        visibility: ON,
      });
      const row = moved.find((r) => r.id === P_ROOT) as unknown as { takesApplications: boolean };
      expect(row).toBeDefined();
      expect(row.takesApplications).toBe(false);
      await setEmployer("verified");
    }, 30_000);

    it("M1: a rejected company cannot borrow a verified team's approval by joining it", async () => {
      await setEmployer("verified");
      expect(await approvalRepo.find(SOLO)).toEqual({
        role: "employer",
        verificationStatus: "rejected",
      });
      // SOLO accepts an invite into ROOT's verified org.
      await client.sql`
      INSERT INTO payer_members (org_id, member_payer_id, org_role, status, accepted_at)
      VALUES (${ORG}::uuid, ${SOLO}::uuid, 'recruiter', 'active', now())`;
      expect(await approvalRepo.find(SOLO)).toEqual({
        role: "employer",
        verificationStatus: "rejected",
      });
      expect((await workerReads(ON)).feed).not.toContain(P_SOLO);
      expect(await jobs.findWorkerVisibleJobById(P_SOLO, ON)).toBeUndefined();
      // And the team's own rejection still reaches a member whatever its own record says.
      await setEmployer("suspended");
      expect(await approvalRepo.find(MEMBER)).toEqual({
        role: "employer",
        verificationStatus: "suspended",
      });
      await setEmployer("verified");
      await client.sql`DELETE FROM payer_members WHERE org_id = ${ORG}::uuid AND member_payer_id = ${SOLO}::uuid`;
    }, 30_000);

    it("a team member reads its TEAM's record, never its own: a team with no record is pending", async () => {
      expect(await approvalRepo.find(MEMBER2)).toEqual({
        role: "employer",
        verificationStatus: "pending",
      });
    }, 30_000);

    it("APPLY: the real service refuses a new apply on a hidden job with the neutral 404, and allows it again", async () => {
      const approval = (enabled: boolean) =>
        new CompanyApprovalService(
          { COMPANY_APPROVAL_GATE_ENABLED: enabled },
          approvalRepo,
          events,
        );
      const applyOn = new MatchApplyService(client.db, workerSkills, matchConfig, approval(true));
      const applyOff = new MatchApplyService(client.db, workerSkills, matchConfig, approval(false));

      await setEmployer("rejected");
      await expect(applyOn.buildSnapshot(WORKER, P_ROOT)).rejects.toBeInstanceOf(NotFoundException);
      await expect(applyOn.buildSnapshot(WORKER, P_MEMBER)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      // Switch off: today's apply.
      expect(await applyOff.buildSnapshot(WORKER, P_ROOT)).toBeDefined();

      await setEmployer("verified");
      expect(await applyOn.buildSnapshot(WORKER, P_ROOT)).toBeDefined();
    }, 30_000);
  },
);

async function seed(client: DbClient): Promise<void> {
  const { sql } = client;
  await sql`
    INSERT INTO skill (skill_id, label_en, source, status, kind, industry_id)
    VALUES (${SKILL}, 'VMC Operator', 'rvm', 'active', 'match_skill', ${INDUSTRY})
    ON CONFLICT (skill_id) DO NOTHING`;
  // Synthetic markers only — no real phone number or e-mail exists in this fixture.
  await sql`
    INSERT INTO workers (id, phone_e164, phone_hash, status)
    VALUES (${WORKER}::uuid, 'enc:t3285-visibility', 'hash:t3285-visibility', 'active')`;
  await sql`
    INSERT INTO worker_skill (worker_id, skill_id, industry_id, months_bucketed, wants, source)
    VALUES (${WORKER}::uuid, ${SKILL}, ${INDUSTRY}, 48, true, 'derived_coarse')`;
  await sql`
    INSERT INTO worker_industry_tenure (worker_id, industry_id, calendar_months)
    VALUES (${WORKER}::uuid, ${INDUSTRY}, 48)`;

  const payer = (id: string, role: "employer" | "agent", tag: string) => sql`
    INSERT INTO payers (id, role, email_enc, email_hash, org_name_enc, status)
    VALUES (${id}::uuid, ${role}, ${`enc:t3285-${tag}`}, ${`hash:t3285-${tag}`},
            ${`enc:org-t3285-${tag}`}, 'active')`;
  await payer(ROOT, "employer", "root");
  await payer(MEMBER, "employer", "member");
  await payer(AGENCY, "agent", "agency");
  await payer(SOLO, "employer", "solo");
  await payer(ROOT2, "employer", "root2");
  await payer(MEMBER2, "employer", "member2");
  await sql`INSERT INTO employer_profiles (payer_id, verification_status) VALUES (${SOLO}::uuid, 'rejected')`;
  await sql`INSERT INTO employer_profiles (payer_id, verification_status) VALUES (${MEMBER2}::uuid, 'verified')`;
  await sql`INSERT INTO payer_orgs (id, root_payer_id, status) VALUES (${ORG2}::uuid, ${ROOT2}::uuid, 'active')`;
  await sql`
    INSERT INTO payer_members (org_id, member_payer_id, org_role, status, accepted_at)
    VALUES (${ORG2}::uuid, ${MEMBER2}::uuid, 'recruiter', 'active', now())`;
  await sql`INSERT INTO employer_profiles (payer_id, verification_status) VALUES (${ROOT}::uuid, 'verified')`;
  await sql`INSERT INTO agency_profiles (payer_id, verification_status) VALUES (${AGENCY}::uuid, 'verified')`;
  await sql`INSERT INTO payer_orgs (id, root_payer_id, status) VALUES (${ORG}::uuid, ${ROOT}::uuid, 'active')`;
  await sql`
    INSERT INTO payer_members (org_id, member_payer_id, org_role, status, accepted_at)
    VALUES (${ORG}::uuid, ${ROOT}::uuid, 'owner', 'active', now()),
           (${ORG}::uuid, ${MEMBER}::uuid, 'recruiter', 'active', now())`;

  const posting = async (
    id: string,
    owner: string | null,
    audience: "both" | "rvm_students" | "badabhai_workers",
    published: string,
    twinOf: string | null = null,
  ) => {
    await sql`
      INSERT INTO job_postings (id, created_by, payer_id, org_label, role_title, vacancy_band,
                                status, audience, match_skill_ids, reach_skill_ids, published_at,
                                city, sync_source, source_job_id)
      VALUES (${id}::uuid, ${CREATED_BY}::uuid, ${owner}::uuid, 'Approval Fixture',
              ${`${TITLE_TOKEN} VMC Operator`}, '1', 'open', ${audience},
              ${JSON.stringify([SKILL])}::jsonb, ${JSON.stringify([SKILL])}::jsonb,
              ${published}::timestamptz, 'Pune',
              ${twinOf === null ? null : "agency_job"}, ${twinOf}::uuid)`;
  };
  await posting(P_ROOT, ROOT, "both", "2099-04-01T00:00:00Z");
  await posting(P_MEMBER, MEMBER, "badabhai_workers", "2099-04-02T00:00:00Z");
  await posting(P_RVM, ROOT, "rvm_students", "2099-04-03T00:00:00Z");
  await posting(P_SOLO, SOLO, "badabhai_workers", "2099-04-05T00:00:00Z");
  await sql`
    INSERT INTO jobs (id, payer_id, trade_key, title, city, status, match_skill_ids, created_at)
    VALUES (${J_AGENCY}::uuid, ${AGENCY}::uuid, 'cnc_operator', ${`${TITLE_TOKEN} agency job`}, 'Pune',
            'open', ${JSON.stringify([SKILL])}::jsonb, '2099-04-04T00:00:00Z')`;
  await posting(P_TWIN, null, "badabhai_workers", "2099-04-04T00:00:00Z", J_AGENCY);

  // Campus approval of the RVM parts (the content as it is now), so the student reads serve them.
  for (const id of [P_ROOT, P_RVM]) {
    await client.db.execute(dsql`
      INSERT INTO job_posting_institute_reviews
        (job_posting_id, institute_code, state, reviewer_ref, reviewed_at, content_hash)
      SELECT jp.id, 'rvm', 'approved', ${CREATED_BY}, now(), ${postingReviewContentHash("jp")}
        FROM job_postings jp WHERE jp.id = ${id}::uuid`);
  }
  for (const id of [P_ROOT, P_MEMBER, P_TWIN]) {
    await sql`
      INSERT INTO job_reach (job_posting_id, worker_id, match_tier, matched_skill_id)
      VALUES (${id}::uuid, ${WORKER}::uuid, 1, ${SKILL})`;
  }
}

async function cleanup(client: DbClient): Promise<void> {
  const { sql } = client;
  await sql`DELETE FROM job_reach WHERE worker_id = ${WORKER}::uuid`;
  for (const id of ALL_POSTINGS) {
    await sql`DELETE FROM job_posting_institute_reviews WHERE job_posting_id = ${id}::uuid`;
    await sql`DELETE FROM job_postings WHERE id = ${id}::uuid`;
  }
  await sql`DELETE FROM jobs WHERE id = ${J_AGENCY}::uuid`;
  await sql`DELETE FROM worker_skill WHERE worker_id = ${WORKER}::uuid`;
  await sql`DELETE FROM worker_industry_tenure WHERE worker_id = ${WORKER}::uuid`;
  await sql`DELETE FROM workers WHERE id = ${WORKER}::uuid`;
  for (const org of [ORG, ORG2]) {
    await sql`DELETE FROM payer_members WHERE org_id = ${org}::uuid`;
    await sql`DELETE FROM payer_orgs WHERE id = ${org}::uuid`;
  }
  // Profiles cascade with their payers.
  for (const id of [MEMBER, ROOT, AGENCY, SOLO, MEMBER2, ROOT2]) {
    await sql`DELETE FROM payers WHERE id = ${id}::uuid`;
  }
  await sql`DELETE FROM events WHERE correlation_id = ${CORRELATION}::uuid`;
}
