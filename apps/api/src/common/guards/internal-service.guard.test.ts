import "reflect-metadata";
import { describe, it, expect } from "vitest";
import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
  type ExecutionContext,
} from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import {
  InternalServiceGuard,
  INTERNAL_SERVICE_TOKEN_HEADER,
  isServerSideAddress,
  usableInternalToken,
} from "./internal-service.guard";

type Opts = { remoteAddress?: string | null; extraHeaders?: Record<string, string> };

/** A request from a shell on the box (loopback peer, no proxy header) unless told otherwise. */
function contextWithHeader(value: string | string[] | undefined, opts: Opts = {}) {
  const headers: Record<string, unknown> = {
    ...(value === undefined ? {} : { [INTERNAL_SERVICE_TOKEN_HEADER]: value }),
    ...opts.extraHeaders,
  };
  const remoteAddress = opts.remoteAddress === undefined ? "127.0.0.1" : opts.remoteAddress;
  const socket = remoteAddress === null ? undefined : { remoteAddress };
  return { headers, socket, method: "PUT", route: { path: "/pricing/catalog" } };
}

/** The same request wrapped as the ExecutionContext Nest hands canActivate. */
function execution(req: ReturnType<typeof contextWithHeader>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getClass: () => ({ name: "PricingController" }),
    getHandler: () => ({ name: "replaceCatalog" }),
  } as unknown as ExecutionContext;
}

type AuditRow = { actorType: string; action: string; metadata: Record<string, unknown> };

function fakeDb(fail = false) {
  const rows: AuditRow[] = [];
  const db = {
    insert: () => ({
      values: async (row: AuditRow) => {
        if (fail) throw new Error("db down");
        rows.push(row);
      },
    }),
  };
  return { db, rows };
}

function guard(
  token: string | undefined,
  opts: { nodeEnv?: string; db?: ReturnType<typeof fakeDb>["db"] } = {},
): InternalServiceGuard {
  return new InternalServiceGuard(
    { INTERNAL_SERVICE_TOKEN: token, NODE_ENV: opts.nodeEnv ?? "test" } as ServerConfig,
    (opts.db ?? fakeDb().db) as never,
  );
}

describe("InternalServiceGuard", () => {
  const TOKEN = "s3cret-ops-token";

  it("allows a request carrying the correct token", () => {
    expect(guard(TOKEN).authorize(contextWithHeader(TOKEN))).toBe(true);
  });

  it("rejects a wrong token (401)", () => {
    expect(() => guard(TOKEN).authorize(contextWithHeader("nope"))).toThrow(UnauthorizedException);
  });

  it("rejects a missing token (401)", () => {
    expect(() => guard(TOKEN).authorize(contextWithHeader(undefined))).toThrow(
      UnauthorizedException,
    );
  });

  it("FAILS CLOSED when no secret is configured — denies even an empty header", () => {
    expect(() => guard(undefined).authorize(contextWithHeader(""))).toThrow(UnauthorizedException);
    expect(() => guard(undefined).authorize(contextWithHeader("anything"))).toThrow(
      UnauthorizedException,
    );
  });

  it("rejects a length-different token (constant-time compare short-circuits)", () => {
    expect(() => guard(TOKEN).authorize(contextWithHeader(TOKEN + "x"))).toThrow(
      UnauthorizedException,
    );
  });

  it("uses the first value when the header arrives as an array", () => {
    expect(guard(TOKEN).authorize(contextWithHeader([TOKEN, "other"]))).toBe(true);
  });
});

/**
 * PL-K24 (P-42) — these routes answer on the server only: a shell on the box or a container beside
 * the api. Anything the public nginx passed on is a 403 before the token is read.
 */
describe("InternalServiceGuard — on the server only (PL-K24)", () => {
  const TOKEN = "s3cret-ops-token";

  it.each(["127.0.0.1", "::1", "::ffff:127.0.0.1", "172.18.0.5", "::ffff:172.17.0.1", "10.0.3.4", "192.168.1.9"])(
    "allows the right token from %s",
    (remoteAddress) => {
      expect(guard(TOKEN).authorize(contextWithHeader(TOKEN, { remoteAddress }))).toBe(true);
    },
  );

  it.each(["x-forwarded-for", "x-real-ip", "forwarded"])(
    "refuses a request that carries %s (it came through a proxy), even with the right token",
    (name) => {
      expect(() =>
        guard(TOKEN).authorize(contextWithHeader(TOKEN, { extraHeaders: { [name]: "127.0.0.1" } })),
      ).toThrow(ForbiddenException);
    },
  );

  it.each(["203.0.113.7", "::ffff:203.0.113.7", "2001:db8::1", "172.32.0.1"])(
    "refuses a public peer %s, even with the right token",
    (remoteAddress) => {
      expect(() => guard(TOKEN).authorize(contextWithHeader(TOKEN, { remoteAddress }))).toThrow(
        ForbiddenException,
      );
    },
  );

  it("refuses when the peer address is unknown (fail closed)", () => {
    expect(() => guard(TOKEN).authorize(contextWithHeader(TOKEN, { remoteAddress: null }))).toThrow(
      ForbiddenException,
    );
    expect(() => guard(TOKEN).authorize(contextWithHeader(TOKEN, { remoteAddress: "" }))).toThrow(
      ForbiddenException,
    );
  });

  it("from outside, the answer is the same 403 whatever the token, so the token is never tested", () => {
    const outside = { remoteAddress: "203.0.113.7" };
    for (const value of [TOKEN, "nope", undefined]) {
      expect(() => guard(TOKEN).authorize(contextWithHeader(value, outside))).toThrow(
        ForbiddenException,
      );
    }
  });

  it("isServerSideAddress: loopback and private ranges only", () => {
    expect(isServerSideAddress("127.0.0.1")).toBe(true);
    expect(isServerSideAddress("fd00::1")).toBe(true);
    expect(isServerSideAddress("8.8.8.8")).toBe(false);
    expect(isServerSideAddress("169.254.1.1")).toBe(false);
    expect(isServerSideAddress("not-an-ip")).toBe(false);
    expect(isServerSideAddress(undefined)).toBe(false);
  });
});

/**
 * DV-08 (BBC-SEC-002): every call that reaches the token check is recorded, an accepted call is
 * refused when it cannot be recorded, and production refuses a weak or public token.
 */
describe("InternalServiceGuard — audit and token strength (DV-08)", () => {
  const STRONG = "x".repeat(40);

  it("an accepted call writes one audit row (route template and handler, never the token)", async () => {
    const { db, rows } = fakeDb();
    await expect(guard(STRONG, { db }).canActivate(execution(contextWithHeader(STRONG)))).resolves.toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorType: "internal_service",
      action: "internal_service.call",
      metadata: { outcome: "accepted", method: "PUT", path: "/pricing/catalog", handler: "PricingController.replaceCatalog" },
    });
    expect(JSON.stringify(rows[0])).not.toContain(STRONG);
  });

  it("an accepted call that cannot be recorded is refused (503)", async () => {
    const { db } = fakeDb(true);
    await expect(guard(STRONG, { db }).canActivate(execution(contextWithHeader(STRONG)))).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it("a wrong token is recorded as refused, and still a 401", async () => {
    const { db, rows } = fakeDb();
    await expect(guard(STRONG, { db }).canActivate(execution(contextWithHeader("nope")))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(rows.map((r) => r.metadata.outcome)).toEqual(["refused_token"]);
  });

  it("a call from outside the server is a 403 and is not recorded", async () => {
    const { db, rows } = fakeDb();
    await expect(
      guard(STRONG, { db }).canActivate(execution(contextWithHeader(STRONG, { remoteAddress: "203.0.113.7" }))),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(rows).toHaveLength(0);
  });

  it("production refuses a short token or a public development value, even when it matches", () => {
    for (const weak of ["short-token", "dev-internal-token", "e2e-internal-service-token", "x".repeat(31)]) {
      expect(() => guard(weak, { nodeEnv: "production" }).authorize(contextWithHeader(weak))).toThrow(
        UnauthorizedException,
      );
    }
  });

  it("production accepts a strong token; outside production any non-empty value works", () => {
    expect(guard(STRONG, { nodeEnv: "production" }).authorize(contextWithHeader(STRONG))).toBe(true);
    expect(guard("dev-internal-token").authorize(contextWithHeader("dev-internal-token"))).toBe(true);
  });

  it("usableInternalToken: null for a weak production token, the token otherwise", () => {
    expect(usableInternalToken({ INTERNAL_SERVICE_TOKEN: "dev-internal-token", NODE_ENV: "production" } as ServerConfig)).toBeNull();
    expect(usableInternalToken({ INTERNAL_SERVICE_TOKEN: STRONG, NODE_ENV: "production" } as ServerConfig)).toBe(STRONG);
    expect(usableInternalToken({ INTERNAL_SERVICE_TOKEN: undefined, NODE_ENV: "test" } as ServerConfig)).toBeNull();
  });
});
