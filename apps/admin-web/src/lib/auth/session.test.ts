import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * `requireCapabilities` — the page gate for a page whose reads sit on more than one capability
 * (#1900). It must refuse on ANY missing capability, and name the first one missing in the
 * redirect so the dashboard's denial notice says which.
 */
const stub = vi.hoisted(() => ({
  capabilities: [] as string[],
  scope: undefined as unknown,
}));

class Redirect extends Error {
  constructor(public readonly to: string) {
    super(`redirect ${to}`);
  }
}

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
}));

vi.mock("../admin-http", () => ({
  adminFetch: async () => ({
    admin_id: "a-1",
    role: "analyst",
    capabilities: stub.capabilities,
    ...(stub.scope !== undefined ? { scope: stub.scope } : {}),
  }),
  isAdminUnauthorized: () => false,
}));

const { currentSession, requireCapabilities, requireCapability } = await import("./session");

const redirectOf = async (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => (e instanceof Redirect ? e.to : Promise.reject(e)),
  );

beforeEach(() => {
  stub.capabilities = [];
  stub.scope = undefined;
});

describe("the row scope (#3242 / ADR-0075)", () => {
  it("parses an assigned scope from /admin/me", async () => {
    stub.capabilities = ["read_entities"];
    stub.scope = { mode: "assigned" };
    const s = await currentSession();
    expect(s?.scope).toEqual({ mode: "assigned" });
  });

  it("defaults absent and malformed scopes to all", async () => {
    stub.capabilities = ["read_entities"];
    expect((await currentSession())?.scope).toEqual({ mode: "all" });
    stub.scope = { mode: "future-scope" };
    expect((await currentSession())?.scope).toEqual({ mode: "all" });
    stub.scope = null;
    expect((await currentSession())?.scope).toEqual({ mode: "all" });
  });

  it("sends an assigned admin off a global route before a read can 403", async () => {
    stub.capabilities = ["read_entities", "read_events"];
    stub.scope = { mode: "assigned" };
    expect(await redirectOf(requireCapability("read_events"))).toBe("/companies");
    expect(await redirectOf(requireCapabilities(["read_events", "read_entities"]))).toBe(
      "/companies",
    );
  });

  it("lets an assigned admin through a route that declares its scoped data class", async () => {
    stub.capabilities = ["read_entities"];
    stub.scope = { mode: "assigned" };
    const s = await requireCapability("read_entities", "company");
    expect(s.scope).toEqual({ mode: "assigned" });
    await expect(requireCapability("read_entities", "finance")).resolves.toBeTruthy();
  });

  it("sends an assigned admin missing a capability to their own account, not a redirect loop", async () => {
    stub.capabilities = [];
    stub.scope = { mode: "assigned" };
    expect(await redirectOf(requireCapability("read_entities", "company"))).toBe("/account");
  });
});

describe("requireCapabilities", () => {
  it("passes, returning the session, when every capability is held", async () => {
    stub.capabilities = ["read_events", "read_entities"];
    const s = await requireCapabilities(["read_events", "read_entities"]);
    expect(s.capabilities).toEqual(["read_events", "read_entities"]);
  });

  it("refuses when ANY is missing, naming the first missing one", async () => {
    stub.capabilities = ["read_events"];
    expect(await redirectOf(requireCapabilities(["read_events", "read_entities"]))).toBe(
      "/?denied=read_entities",
    );
    stub.capabilities = [];
    expect(await redirectOf(requireCapabilities(["read_events", "read_entities"]))).toBe(
      "/?denied=read_events",
    );
  });

  it("requireCapability is the one-capability case", async () => {
    stub.capabilities = ["read_entities"];
    expect(await redirectOf(requireCapability("read_events"))).toBe("/?denied=read_events");
    await expect(requireCapability("read_entities")).resolves.toBeTruthy();
  });
});
