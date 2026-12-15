import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadServerConfig, type ServerConfig } from "@badabhai/config";
import { createDbClient, type DbClient } from "@badabhai/db";
import { PiiCryptoService } from "../../common/pii-crypto.service";
import { EventsRepository } from "../../events/events.repository";
import { EventsService } from "../../events/events.service";
import { AdminRepository } from "../admin.repository";
import { AdminActionsService } from "../admin-actions.service";
import { AdminCampusLinkRepository } from "./admin-campus-link.repository";
import { CampusAdminEventsService, type CampusAdminEvent } from "./campus-admin-events.service";
import { AdminSsoService } from "./admin-sso.service";

/**
 * #3240 / ADR-0074 — Campus admin SSO against real Postgres (migration 0208).
 *
 *   RUN_DB_TESTS=1 pnpm --filter @badabhai/api test campus-sso.db
 *
 * Pins the parts that live in SQL guards:
 *   - Campus events apply in order: an older fact is `stale`, a deactivation wins a tie (B4);
 *   - a deactivation suspends an ACTIVE Campus-owned admin, leaves a PENDING one pending (N4), and
 *     bumps the session epoch; a role change maps (never super_admin) and bumps it (B6);
 *   - a reactivation reactivates only an APPROVED admin BadaBhai never suspended (B5);
 *   - a BadaBhai-owned linked admin's status and role are never touched by Campus;
 *   - the approval moves pending → active once; the awaiting list shows exactly the pending ones;
 *   - the table's CHECKs, the unique Campus id and the cascade from admin_users.
 */
const RUN = process.env.RUN_DB_TESTS === "1";
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  process.env.DATABASE_URL ??
  "postgresql://badabhai:badabhai@localhost:5432/badabhai";

describe.skipIf(!RUN)("Campus admin SSO (#3240) — against real Postgres", () => {
  let client: DbClient;
  let admins: AdminRepository;
  let links: AdminCampusLinkRepository;
  let receiver: CampusAdminEventsService;
  let sso: AdminSsoService;
  let actions: AdminActionsService;
  const T = randomUUID().slice(0, 8);
  const CTX = { correlationId: randomUUID(), requestId: `campus-sso-db-${T}` };
  const created: string[] = [];
  let superAdmin: string;

  const t0 = new Date("2026-12-15T10:00:00.000Z");
  const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000).toISOString();

  async function campusAdmin(status: "pending" | "active", role = "analyst" as const) {
    const made = await admins.createPendingFromCampus({ email: `c-${T}-${randomUUID()}@campus.test`, name: "Campus Staff", role });
    created.push(made!.id);
    const sub = randomUUID();
    await links.insert({ adminId: made!.id, campusAdminId: sub, roleSource: "campus", campusRole: "admin", campusSyncedAt: t0 });
    if (status === "active") {
      await client.sql`UPDATE admin_campus_links SET approved_at = now() WHERE admin_id = ${made!.id}::uuid`;
      await client.sql`UPDATE admin_users SET status = 'active' WHERE id = ${made!.id}::uuid`;
    }
    return { id: made!.id, sub };
  }

  async function row(id: string) {
    const [r] = await client.sql<
      { status: string; role: string; campus_deactivated: boolean; session_epoch: number; badabhai_suspended_at: Date | null }[]
    >`SELECT u.status, u.role, l.campus_deactivated, l.session_epoch, l.badabhai_suspended_at
      FROM admin_users u JOIN admin_campus_links l ON l.admin_id = u.id WHERE u.id = ${id}::uuid`;
    return r!;
  }

  const send = (sub: string, event_name: CampusAdminEvent["event_name"], occurred: number, campus_role?: CampusAdminEvent["campus_role"]) =>
    receiver.apply({ event_id: randomUUID(), event_name, sub, occurred_at: at(occurred), ...(campus_role ? { campus_role } : {}) } as CampusAdminEvent, CTX);

  beforeAll(async () => {
    client = createDbClient(DATABASE_URL, { max: 4 });
    const config = { ...loadServerConfig({ NODE_ENV: "test" }) } as ServerConfig;
    const pii = new PiiCryptoService(config);
    const events = new EventsService(new EventsRepository(client.db), config);
    admins = new AdminRepository(client.db, pii);
    links = new AdminCampusLinkRepository(client.db);
    receiver = new CampusAdminEventsService(admins, links, events);
    sso = new AdminSsoService(config, admins, links, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, events);
    actions = new AdminActionsService(
      {} as never, admins, events, {} as never, {} as never, {} as never, {} as never, undefined, undefined, links,
    );
    const [sa] = await client.sql<{ id: string }[]>`
      INSERT INTO admin_users (role, status, email_enc, email_hash)
      VALUES ('super_admin', 'active', ${pii.encrypt(`sa-${T}@b.test`)}, ${`hash:3240-${T}-sa`}) RETURNING id`;
    superAdmin = sa!.id;
    created.push(superAdmin);
  });

  afterAll(async () => {
    if (!client) return;
    if (created.length) {
      await client.sql`DELETE FROM admin_campus_links WHERE admin_id = ANY(${created}::uuid[])`;
      await client.sql`DELETE FROM admin_users WHERE id = ANY(${created}::uuid[])`;
    }
    await client.sql.end();
  });

  it("an unknown Campus admin is `unknown_admin` and changes nothing", async () => {
    expect(await send(randomUUID(), "admin.deactivated", 10)).toBe("unknown_admin");
  });

  it("a deactivation suspends an active Campus-owned admin and bumps the epoch; an older fact is stale", async () => {
    const a = await campusAdmin("active");
    expect(await send(a.sub, "admin.deactivated", 20)).toBe("applied");
    expect(await row(a.id)).toMatchObject({ status: "suspended", campus_deactivated: true, session_epoch: 1 });
    expect(await send(a.sub, "admin.reactivated", 10)).toBe("stale");
    expect((await row(a.id)).status).toBe("suspended");
    // A repeat of the same deactivation (a tie) still applies, and changes nothing harmful.
    expect(await send(a.sub, "admin.deactivated", 20)).toBe("applied");
    // A reactivation at the SAME instant as the deactivation loses the tie.
    expect(await send(a.sub, "admin.reactivated", 20)).toBe("stale");
    expect(await send(a.sub, "admin.reactivated", 30)).toBe("applied");
    expect(await row(a.id)).toMatchObject({ status: "active", campus_deactivated: false });
  });

  it("a pending admin stays pending when deactivated, and is not activated by a reactivation", async () => {
    const p = await campusAdmin("pending");
    await send(p.sub, "admin.deactivated", 20);
    expect(await row(p.id)).toMatchObject({ status: "pending", campus_deactivated: true });
    await send(p.sub, "admin.reactivated", 30);
    expect(await row(p.id)).toMatchObject({ status: "pending", campus_deactivated: false });
  });

  it("a role change maps (Campus super_admin → ops_admin, never super_admin) and bumps the epoch", async () => {
    const a = await campusAdmin("active");
    expect(await send(a.sub, "admin.role_changed", 20, "super_admin")).toBe("applied");
    expect(await row(a.id)).toMatchObject({ role: "ops_admin", session_epoch: 1 });
    expect(await send(a.sub, "admin.role_changed", 10, "admin")).toBe("stale");
    expect((await row(a.id)).role).toBe("ops_admin");
  });

  it("a BadaBhai suspension is sticky: a Campus reactivation does not undo it (B5)", async () => {
    const a = await campusAdmin("active");
    await send(a.sub, "admin.deactivated", 20);
    // Already suspended by Campus; BadaBhai suspends too — recorded on the link, not a no-op.
    const out = await actions.suspendAdmin(superAdmin, a.id, CTX);
    expect(out.changed).toBe(true);
    expect((await row(a.id)).badabhai_suspended_at).not.toBeNull();
    await send(a.sub, "admin.reactivated", 30);
    expect((await row(a.id)).status).toBe("suspended");
  });

  it("BadaBhai cannot change a Campus-owned admin's role", async () => {
    const a = await campusAdmin("active");
    await expect(actions.changeAdminRole(superAdmin, a.id, { role: "super_admin" }, CTX)).rejects.toThrow(/comes from Campus/);
  });

  it("a BadaBhai-owned linked admin keeps its status and role; only the Campus sessions end", async () => {
    const [own] = await client.sql<{ id: string }[]>`
      INSERT INTO admin_users (role, status, email_enc, email_hash)
      VALUES ('super_admin', 'active', 'x', ${`hash:3240-${T}-own`}) RETURNING id`;
    created.push(own!.id);
    const sub = randomUUID();
    await links.insert({ adminId: own!.id, campusAdminId: sub, roleSource: "badabhai", campusRole: "super_admin", campusSyncedAt: t0 });
    await send(sub, "admin.deactivated", 20);
    await send(sub, "admin.role_changed", 30, "admin");
    expect(await row(own!.id)).toMatchObject({ status: "active", role: "super_admin", campus_deactivated: true, session_epoch: 2 });
  });

  it("approval: listed while pending, pending → active once, then gone from the list", async () => {
    const p = await campusAdmin("pending");
    expect((await sso.awaitingApproval()).map((r) => r.admin_id)).toContain(p.id);
    const out = await sso.approve({ id: superAdmin } as never, p.id, CTX);
    expect(out).toEqual({ admin_id: p.id, status: "active" });
    expect((await row(p.id)).status).toBe("active");
    await expect(sso.approve({ id: superAdmin } as never, p.id, CTX)).rejects.toThrow(/not awaiting approval/);
    expect((await sso.awaitingApproval()).map((r) => r.admin_id)).not.toContain(p.id);
  });

  it("the table refuses a bad owner or role and a second link to one Campus admin; deleting the admin cascades", async () => {
    const a = await campusAdmin("active");
    await expect(
      client.sql`UPDATE admin_campus_links SET role_source = 'nobody' WHERE admin_id = ${a.id}::uuid`,
    ).rejects.toThrow();
    await expect(
      client.sql`UPDATE admin_campus_links SET campus_role = 'bot_readonly' WHERE admin_id = ${a.id}::uuid`,
    ).rejects.toThrow();
    const other = await campusAdmin("active");
    await expect(
      client.sql`UPDATE admin_campus_links SET campus_admin_id = ${a.sub}::uuid WHERE admin_id = ${other.id}::uuid`,
    ).rejects.toThrow();
    await client.sql`DELETE FROM admin_users WHERE id = ${a.id}::uuid`;
    expect(await links.findByAdminId(a.id)).toBeUndefined();
  });

  it("RLS is forced on the table (the hand-written tail of 0208)", async () => {
    const [r] = await client.sql<{ relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'admin_campus_links'`;
    expect(r).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
  });
});
