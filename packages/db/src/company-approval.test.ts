import { PgDialect } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import {
  andPostingCompanyShown,
  APPROVED_COMPANY_STATUS,
  companyJobsHidden,
  HIDDEN_COMPANY_STATUSES,
  isCompanyApproved,
  jobCompanyShown,
  postingCompanyShown,
} from "./company-approval";
import { PAYER_PROFILE_VERIFICATION_STATUSES } from "./schema";

const dialect = new PgDialect();
const render = (q: ReturnType<typeof sql>) => dialect.sqlToQuery(q).sql;

/**
 * #3285 — the one place a company's approval is decided. What may publish, what hides, and the SQL
 * every worker and student read puts beside `status = 'open'`.
 */
describe("company approval — the decision", () => {
  it("only `verified` publishes; a missing record (pending) does not", () => {
    expect(APPROVED_COMPANY_STATUS).toBe("verified");
    const approved = PAYER_PROFILE_VERIFICATION_STATUSES.filter((s) => isCompanyApproved(s));
    expect(approved).toEqual(["verified"]);
    expect(isCompanyApproved(null)).toBe(false);
    expect(isCompanyApproved(undefined)).toBe(false);
  });

  it("only `rejected` and `suspended` hide jobs; `pending` and `verified` do not (ruling 5)", () => {
    expect([...HIDDEN_COMPANY_STATUSES]).toEqual(["rejected", "suspended"]);
    const hidden = PAYER_PROFILE_VERIFICATION_STATUSES.filter((s) => companyJobsHidden(s));
    expect(hidden).toEqual(["rejected", "suspended"]);
    expect(companyJobsHidden(null)).toBe(false);
  });
});

describe("company approval — the SQL", () => {
  it("switch OFF: nothing at all, so every statement is byte-identical to today", () => {
    expect(postingCompanyShown("jp", false)).toBeUndefined();
    expect(postingCompanyShown(undefined, false)).toBeUndefined();
    expect(jobCompanyShown(undefined, false)).toBeUndefined();
    expect(render(sql`a${andPostingCompanyShown("jp", false)}b`)).toBe("ab");
  });

  it("switch ON: a posting's owner is its payer_id, or a twin's source agency job's", () => {
    const text = render(postingCompanyShown("jp", true)!);
    expect(text).toContain(
      "coalesce(jp.payer_id, (SELECT cj.payer_id FROM jobs cj WHERE cj.id = jp.source_job_id))",
    );
    expect(text).toContain("NOT IN ('rejected', 'suspended')");
    // The org's record first (a team member), then the login's own, then pending.
    expect(text).toContain("payer_members tpm");
    expect(text).toContain("employer_profiles ep");
    expect(text).toContain("agency_profiles ap");
    expect(text).toContain("'pending')");
    // The unaliased form names the table.
    expect(render(postingCompanyShown(undefined, true)!)).toContain("job_postings.payer_id");
  });

  it("switch ON: an agency job's owner is jobs.payer_id", () => {
    expect(render(jobCompanyShown(undefined, true)!)).toContain("jobs.payer_id");
    expect(render(jobCompanyShown("j", true)!)).toContain("j.payer_id");
  });

  it("the raw form appends ` AND (...)` after another condition", () => {
    expect(render(sql`x${andPostingCompanyShown("jp", true)}`)).toMatch(/^x AND \(coalesce\(/);
  });

  it("refuses an alias that is not a plain identifier (it is spliced into the statement)", () => {
    expect(() => postingCompanyShown("jp; drop table x", true)).toThrow(/bad SQL alias/);
    expect(() => jobCompanyShown("j.x", true)).toThrow(/bad SQL alias/);
  });
});
