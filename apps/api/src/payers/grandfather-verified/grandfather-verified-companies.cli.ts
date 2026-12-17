/**
 * #3285 ruling 3 (owner, 17 Dec 2026) — the ONE-TIME APPROVAL STEP that runs before the company
 * approval gate is switched on: mark `verified` every company and agency that has ever published
 * a job or has an open job now, so the gate does not switch off the companies already posting.
 *
 *   pnpm --filter @badabhai/api build
 *   node apps/api/dist/payers/grandfather-verified/grandfather-verified-companies.cli.js \
 *     [--admin-id=<admin uuid>] [--apply]
 *
 * THE RULE, the evidence sources and what each misses: `grandfather-verified.repository.ts`.
 * Only `pending` moves to `verified`; `rejected`, `suspended`, archived companies and team logins
 * are listed, never written; `verified` is left alone. A second run changes nothing.
 *
 * THE WRITE is the admin PATCH's own (`grandfather-verified.writer.ts`): per company, the profile
 * row, an `audit_logs` row, `payer.company_updated` and `admin.action_performed`, with reason
 * `verification_review` / "grandfathered: posted before approval gate (#3285)". `--admin-id`
 * names the admin those records carry: an ACTIVE admin whose role holds `manage_companies` (the
 * PATCH's own floor). It is required for `--apply`; on a dry run it is checked when given, and a
 * dry run without it lists the admins who may apply (id, role, last sign-in) instead.
 *
 * DRY RUN BY DEFAULT, inside a READ ONLY transaction: ids and counts only, never a name, email or
 * phone. `--apply` writes every company in ONE transaction: any failure rolls all of it back.
 *
 * TARGET SAFETY: the shared ops guard. A write to a production-like database needs
 * `--i-am-authorised-to-write-to-production` AND `OPS_ALLOW_PRODUCTION=grandfather-verified-companies`.
 */
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  PRODUCTION_WRITE_FLAG,
  createDbClient,
  enforceOpsGuard,
  type AdminRole,
  type Database,
} from "@badabhai/db";
import { ADMIN_CAPABILITY_MATRIX, can } from "../../admin/admin-capabilities";
import {
  grandfatherVerifiedCompanies,
  printGrandfatherSummary,
  type GrandfatherVerifiedSummary,
} from "./grandfather-verified";
import { GrandfatherVerifiedRepository } from "./grandfather-verified.repository";
import { buildGrandfatherWriter } from "./grandfather-verified.writer";

export const GRANDFATHER_VERIFIED_SCRIPT = "grandfather-verified-companies";

export interface GrandfatherVerifiedArgs {
  apply: boolean;
  adminId: string | null;
}

/** Strict argv parsing: an unknown or malformed flag is an error, never a guess. */
export function parseGrandfatherVerifiedArgs(argv: readonly string[]): GrandfatherVerifiedArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      apply: { type: "boolean", default: false },
      "admin-id": { type: "string" },
      [PRODUCTION_WRITE_FLAG.replace(/^--/, "")]: { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  const raw = values["admin-id"];
  if (raw !== undefined && !z.string().uuid().safeParse(raw).success) {
    throw new Error("--admin-id must be an admin's id (a UUID)");
  }
  const apply = values.apply === true;
  if (apply && raw === undefined) {
    throw new Error("--apply needs --admin-id=<the admin the audit rows and events name>");
  }
  return { apply, adminId: raw ?? null };
}

/** The admin is usable only when ACTIVE and allowed the PATCH (`manage_companies`). */
export function adminRefusal(admin: { role: string; status: string } | undefined): string | null {
  if (!admin) return "--admin-id names no admin";
  if (admin.status !== "active") return `--admin-id names an admin who is ${admin.status}`;
  if (!can(admin.role as AdminRole, "manage_companies")) {
    return `--admin-id names a ${admin.role}, who may not edit companies (manage_companies)`;
  }
  return null;
}

export interface GrandfatherVerifiedRunResult {
  summary: GrandfatherVerifiedSummary;
  /** Set on an apply: the correlation id every record of the run carries. */
  correlationId: string | null;
}

/**
 * Everything after the target guard: the admin check, then the dry run (READ ONLY) or the apply
 * (ONE transaction). Exported so the database test drives exactly what the command runs.
 */
export async function runGrandfatherVerified(
  db: Database,
  args: GrandfatherVerifiedArgs,
  opts: { nodeEnv: string; log: (line: string) => void },
): Promise<GrandfatherVerifiedRunResult> {
  const { log } = opts;
  const repo = new GrandfatherVerifiedRepository(db);
  let admin: { id: string; role: AdminRole } | null = null;
  if (args.adminId !== null) {
    const row = await repo.findAdmin(args.adminId);
    const refusal = adminRefusal(row);
    if (refusal !== null) throw new Error(refusal);
    admin = { id: row!.id, role: row!.role as AdminRole };
    log(`  acting admin: ${admin.id} (${admin.role})`);
  } else {
    // A dry run with no admin named: list who may run --apply, so the owner can find their id.
    const admins = await repo.listApplyingAdmins(ADMIN_CAPABILITY_MATRIX.manage_companies);
    log(`  admins who may run --apply (active, may edit companies; latest sign-in first, IST):`);
    for (const a of admins) log(`    ${a.id} ${a.role} last_sign_in=${a.lastLoginAt ?? "never"}`);
  }

  // Drizzle types the transaction apart from the pool; the repositories take either (house cast).
  const asDb = (tx: unknown): Database => tx as Database;

  if (!args.apply) {
    const summary = await db.transaction(
      (tx) =>
        grandfatherVerifiedCompanies(
          {
            listPublishedCompanies: () => repo.listPublishedCompanies(asDb(tx)),
            lockCurrentApproval: () => {
              throw new Error("a dry run never locks");
            },
            verify: () => {
              throw new Error("a dry run never writes");
            },
            log,
          },
          { apply: false },
        ),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    printGrandfatherSummary(summary, log);
    return { summary, correlationId: null };
  }
  if (admin === null) throw new Error("--apply needs --admin-id");
  const actor = admin;

  // One run, one correlation id (a UUID, as the envelope requires): every record this run writes
  // is findable together.
  const ctx = {
    correlationId: randomUUID(),
    requestId: `${GRANDFATHER_VERIFIED_SCRIPT}:${randomUUID()}`,
  };
  log(`  correlation_id: ${ctx.correlationId}`);
  const summary = await db.transaction((tx) =>
    grandfatherVerifiedCompanies(
      {
        listPublishedCompanies: () => repo.listPublishedCompanies(asDb(tx)),
        lockCurrentApproval: (ids) => repo.lockCurrentApproval(asDb(tx), ids),
        verify: buildGrandfatherWriter({
          db: asDb(tx),
          admin: actor,
          ctx,
          nodeEnv: opts.nodeEnv,
        }),
        log,
      },
      { apply: true },
    ),
  );
  // Only now has it committed: the summary may say APPLIED.
  printGrandfatherSummary(summary, log);
  return { summary, correlationId: ctx.correlationId };
}

async function run(argv: readonly string[]): Promise<number> {
  const args = parseGrandfatherVerifiedArgs(argv);
  const { connectionString } = enforceOpsGuard({
    script: GRANDFATHER_VERIFIED_SCRIPT,
    connectionString: process.env.DATABASE_URL,
    mutating: args.apply,
  });
  const log = (line: string) => console.log(line);
  log(`[${GRANDFATHER_VERIFIED_SCRIPT}] ${args.apply ? "APPLY" : "DRY-RUN"}`);

  const client = createDbClient(connectionString, { max: 2 });
  try {
    await runGrandfatherVerified(client.db, args, {
      nodeEnv: process.env.NODE_ENV ?? "development",
      log,
    });
    return 0;
  } catch (err) {
    // A throw from the run means its transaction rolled back (or never wrote): nothing committed.
    // Messages carry ids and statuses only (no write binds PII).
    console.error(
      `[${GRANDFATHER_VERIFIED_SCRIPT}] failed, nothing written: ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    // Closing the pool after a committed run is not a failure of the run.
    await client.sql.end({ timeout: 5 }).catch(() => undefined);
  }
}

if (require.main === module) {
  run(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      // Before any database work (argv or the target guard): nothing was written.
      console.error(
        `[${GRANDFATHER_VERIFIED_SCRIPT}] refused: ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exitCode = 1;
    });
}
