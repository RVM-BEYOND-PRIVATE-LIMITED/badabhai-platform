import { timingSafeEqual } from "node:crypto";
import { BlockList, isIPv4, isIPv6 } from "node:net";
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../../config/config.module";

/** Header carrying the shared internal-service secret. */
export const INTERNAL_SERVICE_TOKEN_HEADER = "x-internal-service-token";

/**
 * Headers a reverse proxy adds to what it passes on. The box's nginx sets the first on every
 * request it forwards, so a request carrying any of them came in from outside the server.
 */
export const PROXY_HEADERS = ["x-forwarded-for", "x-real-ip", "forwarded"] as const;

/** Loopback and private ranges: the server itself and the containers beside it. */
const SERVER_SIDE_ADDRESSES = (() => {
  const list = new BlockList();
  list.addSubnet("127.0.0.0", 8, "ipv4");
  list.addSubnet("10.0.0.0", 8, "ipv4");
  list.addSubnet("172.16.0.0", 12, "ipv4");
  list.addSubnet("192.168.0.0", 16, "ipv4");
  list.addAddress("::1", "ipv6");
  list.addSubnet("fc00::", 7, "ipv6");
  return list;
})();

/** True for a loopback or private address, an IPv4-mapped IPv6 one included. */
export function isServerSideAddress(address: string | undefined): boolean {
  if (!address) return false;
  const v4 = address.startsWith("::ffff:") ? address.slice("::ffff:".length) : address;
  if (isIPv4(v4)) return SERVER_SIDE_ADDRESSES.check(v4, "ipv4");
  if (isIPv6(address)) return SERVER_SIDE_ADDRESSES.check(address, "ipv6");
  return false;
}

interface InternalRequest {
  headers: Record<string, unknown>;
  socket?: { remoteAddress?: string };
}

/**
 * Service-to-service auth (NOT user auth) for the ops/backend-only resume routes
 * that return PII or mint signed URLs. Gates them behind a shared secret
 * (`INTERNAL_SERVICE_TOKEN`) until per-request worker auth lands (TD4/R1, R13).
 *
 * FAIL CLOSED: if no token is configured, EVERY request is denied — a mis-configured
 * env cannot accidentally expose these routes. This does NOT establish a per-worker
 * identity; it only restricts the caller to the backend/ops holder of the secret, so
 * a random caller who guesses a resume UUID can no longer reach the name-bearing PDF.
 *
 * ON THE SERVER ONLY (Play launch PL-K24, P-42). Before the token is even read, the request must
 * come from the server itself: no proxy header ({@link PROXY_HEADERS}) and a loopback or private
 * peer address. Anything that came in through the public nginx is a 403 with or without the
 * token, so these routes are used from a shell on the box (`http://127.0.0.1:3001`) or from a
 * container beside the api. A test double with no socket is refused too (fail closed).
 */
@Injectable()
export class InternalServiceGuard implements CanActivate {
  constructor(@Inject(SERVER_CONFIG) private readonly config: ServerConfig) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<InternalRequest>();
    if (!InternalServiceGuard.fromThisServer(req)) {
      throw new ForbiddenException("this route is available on the server only");
    }

    const expected = this.config.INTERNAL_SERVICE_TOKEN;
    // No secret configured => deny all (fail closed). These routes are ops-only.
    if (!expected) {
      throw new UnauthorizedException("internal service auth is not configured");
    }

    const raw = req.headers[INTERNAL_SERVICE_TOKEN_HEADER];
    const provided = Array.isArray(raw) ? raw[0] : raw;
    if (typeof provided !== "string" || !InternalServiceGuard.safeEqual(provided, expected)) {
      throw new UnauthorizedException("invalid or missing internal service token");
    }
    return true;
  }

  /** No proxy header, and the peer is the server itself or a container beside it. */
  static fromThisServer(req: InternalRequest): boolean {
    if (PROXY_HEADERS.some((name) => req.headers[name] !== undefined)) return false;
    return isServerSideAddress(req.socket?.remoteAddress);
  }

  /** Constant-time compare; a length mismatch short-circuits (negligible length leak). */
  private static safeEqual(a: string, b: string): boolean {
    const ab = Buffer.from(a);
    const bb = Buffer.from(b);
    if (ab.length !== bb.length) return false;
    return timingSafeEqual(ab, bb);
  }
}
