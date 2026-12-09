import "reflect-metadata";
import { describe, it, expect } from "vitest";
import { ForbiddenException, UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import {
  InternalServiceGuard,
  INTERNAL_SERVICE_TOKEN_HEADER,
  isServerSideAddress,
} from "./internal-service.guard";

/** A request from a shell on the box (loopback peer, no proxy header) unless told otherwise. */
function contextWithHeader(
  value: string | string[] | undefined,
  opts: { remoteAddress?: string | null; extraHeaders?: Record<string, string> } = {},
): ExecutionContext {
  const headers: Record<string, unknown> = {
    ...(value === undefined ? {} : { [INTERNAL_SERVICE_TOKEN_HEADER]: value }),
    ...opts.extraHeaders,
  };
  const remoteAddress = opts.remoteAddress === undefined ? "127.0.0.1" : opts.remoteAddress;
  const socket = remoteAddress === null ? undefined : { remoteAddress };
  return {
    switchToHttp: () => ({ getRequest: () => ({ headers, socket }) }),
  } as unknown as ExecutionContext;
}

function guard(token: string | undefined): InternalServiceGuard {
  return new InternalServiceGuard({ INTERNAL_SERVICE_TOKEN: token } as ServerConfig);
}

describe("InternalServiceGuard", () => {
  const TOKEN = "s3cret-ops-token";

  it("allows a request carrying the correct token", () => {
    expect(guard(TOKEN).canActivate(contextWithHeader(TOKEN))).toBe(true);
  });

  it("rejects a wrong token (401)", () => {
    expect(() => guard(TOKEN).canActivate(contextWithHeader("nope"))).toThrow(UnauthorizedException);
  });

  it("rejects a missing token (401)", () => {
    expect(() => guard(TOKEN).canActivate(contextWithHeader(undefined))).toThrow(
      UnauthorizedException,
    );
  });

  it("FAILS CLOSED when no secret is configured — denies even an empty header", () => {
    expect(() => guard(undefined).canActivate(contextWithHeader(""))).toThrow(UnauthorizedException);
    expect(() => guard(undefined).canActivate(contextWithHeader("anything"))).toThrow(
      UnauthorizedException,
    );
  });

  it("rejects a length-different token (constant-time compare short-circuits)", () => {
    expect(() => guard(TOKEN).canActivate(contextWithHeader(TOKEN + "x"))).toThrow(
      UnauthorizedException,
    );
  });

  it("uses the first value when the header arrives as an array", () => {
    expect(guard(TOKEN).canActivate(contextWithHeader([TOKEN, "other"]))).toBe(true);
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
      expect(guard(TOKEN).canActivate(contextWithHeader(TOKEN, { remoteAddress }))).toBe(true);
    },
  );

  it.each(["x-forwarded-for", "x-real-ip", "forwarded"])(
    "refuses a request that carries %s (it came through a proxy), even with the right token",
    (name) => {
      expect(() =>
        guard(TOKEN).canActivate(contextWithHeader(TOKEN, { extraHeaders: { [name]: "127.0.0.1" } })),
      ).toThrow(ForbiddenException);
    },
  );

  it.each(["203.0.113.7", "::ffff:203.0.113.7", "2001:db8::1", "172.32.0.1"])(
    "refuses a public peer %s, even with the right token",
    (remoteAddress) => {
      expect(() => guard(TOKEN).canActivate(contextWithHeader(TOKEN, { remoteAddress }))).toThrow(
        ForbiddenException,
      );
    },
  );

  it("refuses when the peer address is unknown (fail closed)", () => {
    expect(() => guard(TOKEN).canActivate(contextWithHeader(TOKEN, { remoteAddress: null }))).toThrow(
      ForbiddenException,
    );
    expect(() => guard(TOKEN).canActivate(contextWithHeader(TOKEN, { remoteAddress: "" }))).toThrow(
      ForbiddenException,
    );
  });

  it("from outside, the answer is the same 403 whatever the token, so the token is never tested", () => {
    const outside = { remoteAddress: "203.0.113.7" };
    for (const value of [TOKEN, "nope", undefined]) {
      expect(() => guard(TOKEN).canActivate(contextWithHeader(value, outside))).toThrow(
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
