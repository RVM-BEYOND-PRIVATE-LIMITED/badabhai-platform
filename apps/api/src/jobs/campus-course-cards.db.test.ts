import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray, sql } from "drizzle-orm";
import {
  createDbClient,
  jobPostingInstituteReviews,
  jobPostings,
  postingReviewContentHash,
  type DbClient,
  type JobPostingAudience,
} from "@badabhai/db";
import { RvmCampusJobsRepository } from "./rvm-campus-jobs.repository";

/**
 * #3119 against Postgres: the greyed cards list ONLY open, unhidden, Campus-only (`rvm_students`)
 * postings whose RVM approval is for the content as it is now, and never a "both" or BadaBhai-only
 * job (those reach workers through the feed already).
 */

const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

const TAG = randomUUID().slice(0, 8);
const CITY = `Testpur ${TAG}`;
const OWNER = randomUUID();

describe.skipIf(!RUN)("#3119 greyed Campus-only cards against Postgres", () => {
  let client!: DbClient;
  let repo!: RvmCampusJobsRepository;
  const made: string[] = [];

  async function posting(opts: {
    audience: JobPostingAudience;
    status?: "open" | "closed" | "draft";
    approved?: boolean;
    hidden?: boolean;
    title?: string;
  }): Promise<string> {
    const [row] = await client.db
      .insert(jobPostings)
      .values({
        createdBy: OWNER,
        payerId: OWNER,
        orgLabel: `Secret Co ${TAG}`,
        roleTitle: opts.title ?? `CNC Turner ${TAG}`,
        vacancyBand: "2-5",
        status: opts.status ?? "open",
        audience: opts.audience,
        city: CITY,
        payMin: 16000,
        payMax: 22000,
        publishedAt: new Date(),
        // The hidden state is all four columns or none (`job_postings_hidden_state_chk`).
        hiddenAt: opts.hidden ? new Date() : null,
        hiddenBy: opts.hidden ? OWNER : null,
        hiddenReasonCode: opts.hidden ? "other" : null,
        hiddenReasonText: opts.hidden ? "test" : null,
      })
      .returning({ id: jobPostings.id });
    const id = row!.id;
    made.push(id);
    if (opts.approved) {
      await client.db.insert(jobPostingInstituteReviews).values({
        jobPostingId: id,
        instituteCode: "rvm",
        state: "approved",
        reviewerRef: OWNER,
        reviewedAt: new Date(),
        contentHash: sql`(SELECT ${postingReviewContentHash("p")} FROM job_postings p WHERE p.id = ${id}::uuid)`,
      });
    }
    return id;
  }

  beforeAll(async () => {
    client = createDbClient(DATABASE_URL);
    repo = new RvmCampusJobsRepository(client.db);
  });

  afterAll(async () => {
    if (made.length > 0) {
      await client.db
        .delete(jobPostingInstituteReviews)
        .where(inArray(jobPostingInstituteReviews.jobPostingId, made));
      await client.db.delete(jobPostings).where(inArray(jobPostings.id, made));
    }
    await client.sql.end({ timeout: 5 });
  });

  it("lists only open, unhidden, approved Campus-only jobs, without the company", async () => {
    const shown = await posting({ audience: "rvm_students", approved: true });
    await posting({ audience: "rvm_students", approved: false }); // waiting for the admin
    await posting({ audience: "both", approved: true }); // reaches workers in the feed already
    await posting({ audience: "badabhai_workers" });
    await posting({ audience: "rvm_students", approved: true, status: "closed" });
    await posting({ audience: "rvm_students", approved: true, hidden: true });

    const rows = await repo.listOpen({ city: CITY, limit: 50 });
    expect(rows.map((r) => r.id)).toEqual([shown]);
    expect(rows[0]).toMatchObject({ roleTitle: `CNC Turner ${TAG}`, city: CITY, payMin: 16000 });
    expect(JSON.stringify(rows[0])).not.toContain("Secret Co");
  });

  it("an approval for content the company has since changed no longer lists the job", async () => {
    const id = await posting({ audience: "rvm_students", approved: true, title: `Fitter ${TAG}` });
    expect((await repo.listOpen({ city: CITY, limit: 50 })).map((r) => r.id)).toContain(id);
    await client.db.execute(
      sql`UPDATE job_postings SET role_title = ${`Fitter edited ${TAG}`} WHERE id = ${id}::uuid`,
    );
    expect((await repo.listOpen({ city: CITY, limit: 50 })).map((r) => r.id)).not.toContain(id);
  });

  it("a worker with no RVM link is not an RVM student", async () => {
    expect(await repo.isRvmStudent(randomUUID())).toBe(false);
  });
});
