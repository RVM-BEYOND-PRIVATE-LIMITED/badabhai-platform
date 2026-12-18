import { describe, expect, it } from "vitest";
import type { PayerProfileVerificationStatus } from "@badabhai/db";
import { adminRefusal, parseGrandfatherVerifiedArgs } from "./grandfather-verified-companies.cli";
import {
  bucketOf,
  grandfatherVerifiedCompanies,
  printGrandfatherSummary,
} from "./grandfather-verified";
import type { PublishedCompanyRow } from "./grandfather-verified.repository";
import {
  GRANDFATHER_REASON_CODE,
  GRANDFATHER_REASON_TEXT,
  grandfatherUpdateDto,
  unreachable,
} from "./grandfather-verified.writer";

/** #3285 ruling 3 — the one-time approval step's rule, without a database. */

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function row(n: number, over: Partial<PublishedCompanyRow> = {}): PublishedCompanyRow {
  return {
    companyId: id(n),
    role: "employer",
    payerStatus: "active",
    verificationStatus: "pending",
    isTeamLogin: false,
    hasBothProfiles: false,
    isTestAccount: false,
    sources: ["events"],
    ...over,
  };
}

const ROWS: PublishedCompanyRow[] = [
  row(1, { sources: ["events", "published_at", "status"] }),
  row(2, { verificationStatus: null, role: "agent", sources: ["agency_jobs"] }),
  row(3, { verificationStatus: "verified" }),
  row(4, { verificationStatus: "rejected", sources: ["published_at"] }),
  row(5, { verificationStatus: "suspended", sources: ["status"] }),
  row(6, { payerStatus: "archived" }),
  row(7, { isTeamLogin: true }),
  // An archived company an admin rejected stays in the REJECTED list: the decision comes first.
  row(8, { payerStatus: "archived", verificationStatus: "rejected" }),
  // An ACCOUNT an admin suspended (ADR-0037): its frozen postings are evidence, the admin decides.
  row(9, { payerStatus: "suspended", sources: ["status"] }),
  row(10, { hasBothProfiles: true }),
  row(11, { isTestAccount: true, sources: ["published_at"] }),
];

function fakes(
  rows: PublishedCompanyRow[],
  now?: Map<string, PayerProfileVerificationStatus | null>,
) {
  const lines: string[] = [];
  const verified: string[] = [];
  const locked: string[][] = [];
  return {
    lines,
    verified,
    locked,
    deps: {
      listPublishedCompanies: async () => rows,
      lockCurrentApproval: async (ids: readonly string[]) => {
        locked.push([...ids]);
        return (
          now ??
          new Map(ids.map((i) => [i, rows.find((r) => r.companyId === i)!.verificationStatus]))
        );
      },
      verify: async (companyId: string) => {
        verified.push(companyId);
      },
      log: (line: string) => lines.push(line),
    },
  };
}

describe("#3285 grandfather step — which bucket a company lands in", () => {
  it("only a pending (or row-less) company that is not archived and not a team login is verified", () => {
    expect(ROWS.map(bucketOf)).toEqual([
      "verify",
      "verify",
      "already_verified",
      "rejected",
      "suspended",
      "archived",
      "team_login",
      "rejected",
      "account_suspended",
      "both_profiles",
      "verify",
    ]);
  });
});

describe("#3285 grandfather step — dry run", () => {
  it("writes nothing, locks nothing, and reports every bucket by id", async () => {
    const f = fakes(ROWS);
    const out = await grandfatherVerifiedCompanies(f.deps, { apply: false });
    printGrandfatherSummary(out, f.deps.log);
    expect(f.verified).toEqual([]);
    expect(f.locked).toEqual([]);
    expect(out.verified).toEqual([id(1), id(2), id(11)]);
    expect(out.withoutProfileRow).toBe(1);
    expect(out.testAccounts).toBe(1);
    expect(out.accountSuspended).toEqual([id(9)]);
    expect(out.bothProfiles).toEqual([id(10)]);
    expect(out.alreadyVerified).toBe(1);
    expect(out.rejected).toEqual([id(4), id(8)]);
    expect(out.suspended).toEqual([id(5)]);
    expect(out.archived).toEqual([id(6)]);
    expect(out.teamLogins).toEqual([id(7)]);
    expect(out.bySource).toEqual({ events: 6, published_at: 3, status: 3, agency_jobs: 1 });
    expect(out.onlyBySource).toEqual({ events: 5, published_at: 2, status: 2, agency_jobs: 1 });
    expect(f.lines.at(-1)).toContain(
      "DRY RUN with_evidence=11 would_verify=3 (no_profile_row=1 test_accounts=1)",
    );
    expect(f.lines.at(-1)).toContain("account_suspended=1");
    expect(f.lines).toContain(`    ${id(9)}`);
    expect(f.lines.at(-1)).toContain("nothing written");
  });

  it("prints ids, roles, statuses and counts only — every line is from a closed vocabulary", async () => {
    const f = fakes(ROWS);
    printGrandfatherSummary(
      await grandfatherVerifiedCompanies(f.deps, { apply: false }),
      f.deps.log,
    );
    const stripped = f.lines.map((l) =>
      l.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>"),
    );
    for (const line of stripped) {
      // No @, no + digits run (phone), no free text from a row: the rows above carry none, and
      // the output is built only from ids, enums and numbers.
      expect(line).not.toMatch(/@|\+?\d{10,}/);
    }
  });
});

describe("#3285 grandfather step — apply", () => {
  it("re-checks under the lock and verifies only what is still pending, in id order", async () => {
    const now = new Map<string, PayerProfileVerificationStatus | null>([
      [id(1), "pending"],
      [id(2), null],
      [id(11), "pending"],
    ]);
    const f = fakes(ROWS, now);
    const out = await grandfatherVerifiedCompanies(f.deps, { apply: true });
    expect(f.locked).toEqual([[id(1), id(2), id(11)]]);
    expect(f.verified).toEqual([id(1), id(2), id(11)]);
    expect(out.verified).toEqual([id(1), id(2), id(11)]);
    expect(out.changedSinceRead).toEqual([]);
    // The core never claims a commit: the summary is printed by the caller after it.
    expect(f.lines.some((l) => l.includes("summary"))).toBe(false);
    printGrandfatherSummary(out, f.deps.log);
    expect(f.lines.at(-1)).toContain("APPLIED (committed) with_evidence=11 verified=3");
  });

  it("leaves a company an admin decided between the read and the lock", async () => {
    const now = new Map<string, PayerProfileVerificationStatus | null>([
      [id(1), "rejected"],
      [id(2), null],
      [id(11), "pending"],
    ]);
    const f = fakes(ROWS, now);
    const out = await grandfatherVerifiedCompanies(f.deps, { apply: true });
    expect(f.verified).toEqual([id(2), id(11)]);
    expect(out.changedSinceRead).toEqual([id(1)]);
  });

  it("a failed write throws out (the CLI's one transaction rolls everything back)", async () => {
    const f = fakes(ROWS);
    f.deps.verify = async (companyId: string) => {
      if (companyId === id(2)) throw new Error("boom");
      f.verified.push(companyId);
    };
    await expect(grandfatherVerifiedCompanies(f.deps, { apply: true })).rejects.toThrow(
      `company ${id(2)}: boom`,
    );
  });

  it("is idempotent: with nothing pending, a second run writes and locks nothing", async () => {
    const after = ROWS.map((r) =>
      bucketOf(r) === "verify" ? { ...r, verificationStatus: "verified" as const } : r,
    );
    const f = fakes(after);
    const out = await grandfatherVerifiedCompanies(f.deps, { apply: true });
    expect(f.locked).toEqual([]);
    expect(f.verified).toEqual([]);
    expect(out.verified).toEqual([]);
    expect(out.alreadyVerified).toBe(4);
  });
});

describe("#3285 grandfather step — the command line", () => {
  it("is a dry run by default and takes an optional admin id", () => {
    expect(parseGrandfatherVerifiedArgs([])).toEqual({ apply: false, adminId: null });
    expect(parseGrandfatherVerifiedArgs([`--admin-id=${id(9)}`])).toEqual({
      apply: false,
      adminId: id(9),
    });
  });

  it("--apply needs an admin id, and the id must be a UUID", () => {
    expect(() => parseGrandfatherVerifiedArgs(["--apply"])).toThrow(/--admin-id/);
    expect(() => parseGrandfatherVerifiedArgs(["--admin-id=me"])).toThrow(/UUID/);
    expect(parseGrandfatherVerifiedArgs(["--apply", `--admin-id=${id(9)}`])).toEqual({
      apply: true,
      adminId: id(9),
    });
  });

  it("refuses an unknown flag or a positional instead of guessing", () => {
    expect(() => parseGrandfatherVerifiedArgs(["--aply"])).toThrow();
    expect(() => parseGrandfatherVerifiedArgs(["apply"])).toThrow();
  });

  it("accepts only an ACTIVE admin whose role may edit companies", () => {
    expect(adminRefusal(undefined)).toMatch(/no admin/);
    expect(adminRefusal({ role: "super_admin", status: "suspended" })).toMatch(/suspended/);
    expect(adminRefusal({ role: "support", status: "active" })).toMatch(/manage_companies/);
    expect(adminRefusal({ role: "analyst", status: "active" })).toMatch(/manage_companies/);
    expect(adminRefusal({ role: "super_admin", status: "active" })).toBeNull();
    expect(adminRefusal({ role: "ops_admin", status: "active" })).toBeNull();
  });
});

describe("#3285 grandfather step — the write is the admin PATCH's", () => {
  it("the body passes the PATCH controller's own schema (reason length, no hard identifier)", () => {
    expect(grandfatherUpdateDto()).toEqual({
      reason_code: GRANDFATHER_REASON_CODE,
      reason_text: GRANDFATHER_REASON_TEXT,
      changes: { verification_status: "verified" },
    });
  });

  it("a stand-in dependency fails closed on any use, but survives a promise probe", async () => {
    const dep = unreachable<{ createLogin(): void }>("AdminPayerLoginsService");
    expect(() => dep.createLogin()).toThrow(/AdminPayerLoginsService.createLogin is not available/);
    await expect(Promise.resolve(dep)).resolves.toBe(dep);
  });
});
