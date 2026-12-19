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
import { AdminActionsRepository } from "../admin-actions.repository";
import { AdminErasureReasonCheck } from "../admin-details-erasure";
import { AdminScopeRepository } from "../admin-scope.repository";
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
  let pii: PiiCryptoService;
  const T = randomUUID().slice(0, 8);
  const CTX = { correlationId: randomUUID(), requestId: `campus-sso-db-${T}` };
  const created: string[] = [];
  let superAdmin: string;

  const t0 = new Date("2026-12-15T10:00:00.000Z");
  const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000).toISOString();

  async function campusAdmin(status: "pending" | "active", role = "analyst" as const) {
    const email = `c-${T}-${randomUUID()}@campus.test`;
    const made = await admins.createPendingFromCampus({ email, name: "Campus Staff", role });
    created.push(made!.id);
    const sub = randomUUID();
    await links.insert({
      adminId: made!.id,
      campusAdminId: sub,
      roleSource: "campus",
      campusRole: "admin",
      campusSyncedAt: t0,
    });
    if (status === "active") {
      await client.sql`UPDATE admin_campus_links SET approved_at = now() WHERE admin_id = ${made!.id}::uuid`;
      await client.sql`UPDATE admin_users SET status = 'active' WHERE id = ${made!.id}::uuid`;
    }
    return { id: made!.id, sub, email };
  }

  async function row(id: string) {
    const [r] = await client.sql<
      {
        status: string;
        role: string;
        campus_deactivated: boolean;
        session_epoch: number;
        badabhai_suspended_at: Date | null;
      }[]
    >`SELECT u.status, u.role, l.campus_deactivated, l.session_epoch, l.badabhai_suspended_at
      FROM admin_users u JOIN admin_campus_links l ON l.admin_id = u.id WHERE u.id = ${id}::uuid`;
    return r!;
  }

  const send = (
    sub: string,
    event_name: CampusAdminEvent["event_name"],
    occurred: number,
    campus_role?: CampusAdminEvent["campus_role"],
  ) =>
    receiver.apply(
      {
        event_id: randomUUID(),
        event_name,
        sub,
        occurred_at: at(occurred),
        ...(campus_role ? { campus_role } : {}),
      } as CampusAdminEvent,
      CTX,
    );

  beforeAll(async () => {
    client = createDbClient(DATABASE_URL, { max: 4 });
    const config = { ...loadServerConfig({ NODE_ENV: "test" }) } as ServerConfig;
    pii = new PiiCryptoService(config);
    const events = new EventsService(new EventsRepository(client.db), config);
    admins = new AdminRepository(client.db, pii);
    links = new AdminCampusLinkRepository(client.db);
    receiver = new CampusAdminEventsService(
      admins,
      links,
      events,
      new AdminScopeRepository(client.db),
    );
    sso = new AdminSsoService(
      config,
      admins,
      links,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      events,
    );
    actions = new AdminActionsService(
      new AdminActionsRepository(client.db),
      admins,
      events,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      links,
      new AdminErasureReasonCheck(pii),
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
      await client.sql`DELETE FROM audit_logs WHERE entity_type = 'admin_user' AND entity_id = ANY(${created}::uuid[])`;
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
    expect(await row(a.id)).toMatchObject({
      status: "suspended",
      campus_deactivated: true,
      session_epoch: 1,
    });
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
    await expect(
      actions.changeAdminRole(superAdmin, a.id, { role: "super_admin" }, CTX),
    ).rejects.toThrow(/comes from Campus/);
  });

  it("a BadaBhai-owned linked admin keeps its status and role; only the Campus sessions end", async () => {
    const [own] = await client.sql<{ id: string }[]>`
      INSERT INTO admin_users (role, status, email_enc, email_hash)
      VALUES ('super_admin', 'active', 'x', ${`hash:3240-${T}-own`}) RETURNING id`;
    created.push(own!.id);
    const sub = randomUUID();
    await links.insert({
      adminId: own!.id,
      campusAdminId: sub,
      roleSource: "badabhai",
      campusRole: "super_admin",
      campusSyncedAt: t0,
    });
    await send(sub, "admin.deactivated", 20);
    await send(sub, "admin.role_changed", 30, "admin");
    expect(await row(own!.id)).toMatchObject({
      status: "active",
      role: "super_admin",
      campus_deactivated: true,
      session_epoch: 2,
    });
  });

  it("approval: listed while pending, pending → active once, then gone from the list", async () => {
    const p = await campusAdmin("pending");
    expect((await sso.awaitingApproval()).map((r) => r.admin_id)).toContain(p.id);
    const out = await sso.approve({ id: superAdmin } as never, p.id, CTX);
    expect(out).toEqual({ admin_id: p.id, status: "active" });
    expect((await row(p.id)).status).toBe("active");
    await expect(sso.approve({ id: superAdmin } as never, p.id, CTX)).rejects.toThrow(
      /not awaiting approval/,
    );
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

  const ERASE_REASON = {
    reason_code: "dpdp_erasure_request",
    reason_text: "The person asked us by letter to erase their details",
  } as const;

  it("#3243: erasing details tombstones the row, ends sessions, refuses the old email, and is idempotent", async () => {
    const a = await campusAdmin("active");
    const oldHash = admins.emailHash(a.email);
    expect((await admins.findByEmailHash(oldHash))?.id).toBe(a.id);

    expect(await actions.eraseAdminDetails(superAdmin, a.id, ERASE_REASON, CTX)).toEqual({
      target_id: a.id,
      changed: true,
    });

    const [u] = await client.sql<
      {
        email_enc: string;
        email_hash: string;
        name_enc: string | null;
        status: string;
        mfa_secret_enc: string | null;
        password_hash: string | null;
      }[]
    >`
      SELECT email_enc, email_hash, name_enc, status, mfa_secret_enc, password_hash FROM admin_users WHERE id = ${a.id}::uuid`;
    expect(u).toMatchObject({
      email_enc: "erased",
      name_enc: null,
      status: "suspended",
      mfa_secret_enc: null,
      password_hash: null,
    });
    expect(u!.email_hash).toMatch(/^erased:[0-9a-f]{64}$/);
    // The old email signs in nowhere: every door looks the admin up by this hash.
    expect(await admins.findByEmailHash(oldHash)).toBeUndefined();
    // Sessions end (epoch + 1) and the suspension is sticky: a Campus reactivation does not undo it.
    expect(await row(a.id)).toMatchObject({ session_epoch: 1 });
    expect((await row(a.id)).badabhai_suspended_at).not.toBeNull();
    await send(a.sub, "admin.reactivated", 30);
    expect((await row(a.id)).status).toBe("suspended");
    // The same Campus account signing in again is refused (ADR-0074 §4, B5).
    const signIn = (
      sso as unknown as {
        signIn: (c: unknown, r: string, d: undefined, x: unknown) => Promise<unknown>;
      }
    ).signIn.bind(sso);
    await expect(signIn({ sub: a.sub }, "/", undefined, CTX)).rejects.toThrow(
      "campus sso refused: campus_deactivated",
    );

    // The audit row carries the reason, never the erased values; the event is value-free.
    const audits = await client.sql<{ metadata: unknown }[]>`
      SELECT metadata FROM audit_logs WHERE entity_type = 'admin_user' AND entity_id = ${a.id}::uuid AND action = 'admin_details_erased'`;
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits)).not.toContain(a.email);
    const evs = await client.sql<{ payload: unknown }[]>`
      SELECT payload FROM events WHERE event_name = 'admin.action_performed'
        AND payload->>'action_code' = 'admin_details_erased' AND payload->>'target_id' = ${a.id}`;
    expect(evs).toHaveLength(1);
    expect(JSON.stringify(evs)).not.toContain(a.email);

    // Idempotent: a second erase changes nothing — same tombstone, no second audit row or event.
    expect(await actions.eraseAdminDetails(superAdmin, a.id, ERASE_REASON, CTX)).toEqual({
      target_id: a.id,
      changed: false,
    });
    const [again] = await client.sql<
      { email_hash: string }[]
    >`SELECT email_hash FROM admin_users WHERE id = ${a.id}::uuid`;
    expect(again!.email_hash).toBe(u!.email_hash);
    expect(await row(a.id)).toMatchObject({ session_epoch: 1 });

    // The same person under a NEW Campus account is a first sign-in: the email is free again.
    const fresh = await admins.createPendingFromCampus({
      email: a.email,
      name: "Campus Staff",
      role: "analyst",
    });
    expect(fresh?.id).toBeDefined();
    created.push(fresh!.id);
  });

  it("#3243: an erased PENDING admin can never be approved (the approval rolls back)", async () => {
    const p = await campusAdmin("pending");
    expect((await actions.eraseAdminDetails(superAdmin, p.id, ERASE_REASON, CTX)).changed).toBe(
      true,
    );
    expect((await sso.awaitingApproval()).map((r) => r.admin_id)).not.toContain(p.id);
    await expect(sso.approve({ id: superAdmin } as never, p.id, CTX)).rejects.toThrow();
    const [l] = await client.sql<
      { approved_at: Date | null }[]
    >`SELECT approved_at FROM admin_campus_links WHERE admin_id = ${p.id}::uuid`;
    expect(l!.approved_at).toBeNull();
    expect((await row(p.id)).status).toBe("suspended");
  });

  it("#3243: an admin Campus already deactivated is erased, and a later reactivation leaves it suspended", async () => {
    const a = await campusAdmin("active");
    await send(a.sub, "admin.deactivated", 20);
    expect((await actions.eraseAdminDetails(superAdmin, a.id, ERASE_REASON, CTX)).changed).toBe(
      true,
    );
    expect(await row(a.id)).toMatchObject({ status: "suspended", session_epoch: 2 });
    await send(a.sub, "admin.reactivated", 30);
    expect(await row(a.id)).toMatchObject({ status: "suspended", campus_deactivated: false });
  });

  it("#3243: a BadaBhai-owned linked admin is out of scope (409) and untouched", async () => {
    const [own] = await client.sql<{ id: string }[]>`
      INSERT INTO admin_users (role, status, email_enc, email_hash)
      VALUES ('ops_admin', 'active', ${pii.encrypt(`own-${T}@b.test`)}, ${`hash:3243-${T}-own`}) RETURNING id`;
    created.push(own!.id);
    await links.insert({
      adminId: own!.id,
      campusAdminId: randomUUID(),
      roleSource: "badabhai",
      campusRole: "admin",
      campusSyncedAt: t0,
    });
    await expect(actions.eraseAdminDetails(superAdmin, own!.id, ERASE_REASON, CTX)).rejects.toThrow(
      /Campus-created/,
    );
    expect(await row(own!.id)).toMatchObject({ status: "active", session_epoch: 0 });
  });

  it("RLS is forced on the table (the hand-written tail of 0208)", async () => {
    const [r] = await client.sql<{ relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'admin_campus_links'`;
    expect(r).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
  });
});
