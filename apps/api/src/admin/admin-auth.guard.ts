import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
  createParamDecorator,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { ServerConfig } from "@badabhai/config";
import type { AdminRole } from "@badabhai/db";
import { SERVER_CONFIG } from "../config/config.module";
import type { AdminDataScope } from "./admin-data-scope";
import { AdminScopeService } from "./admin-scope.service";
import { AdminSessionService, type CampusSessionOrigin } from "./admin-session.service";

/**
 * The authenticated admin attached to the request by {@link AdminAuthGuard}. PII-FREE: the
 * opaque admin id + the RBAC role + the session id ONLY — NEVER the admin's email.
 */
export interface AuthenticatedAdmin {
  id: string;
  role: AdminRole;
  sid: string;
  /** #3242 — live row scope attached by AdminAuthGuard (`all` for unscoped admins). */
  scope?: AdminDataScope;
}

/**
 * What {@link AdminAuthGuard} actually attaches: the identity PLUS the credential epoch the
 * session was validated against (security review B2 — `admin-credential-epoch.ts`). A refresh
 * re-mints with exactly this epoch, never a re-read one, so a refresh that lands after a password
 * reset cannot carry the old session onto the new epoch. A number, not PII.
 */
export interface AuthenticatedAdminSession extends AuthenticatedAdmin {
  passwordEpoch: number;
  /** #3240 — set on a session born from a Campus sign-in (12 h absolute, ADR-0074 §5). */
  campus?: CampusSessionOrigin;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      admin?: AuthenticatedAdminSession;
    }
  }
}

/**
 * Guards admin-only routes (ADR-0025 ADMIN-1) — the 4th, highly-privileged principal.
 * Reads `Authorization: Bearer <jwt>`, validates the ADMIN session (audience-pinned
 * `typ:"admin"`, own Redis namespace, signed with the admin's OWN secret), and attaches
 * `req.admin = { id, role, sid, passwordEpoch }`. Missing/invalid → 401 (fail-closed).
 *
 * ISOLATION: this is a DISTINCT principal from the worker session, the payer session, and the
 * ops `InternalServiceGuard`. A worker/payer token can NEVER satisfy this guard (different JWT
 * secret + `typ` + Redis namespace), and an admin token can never satisfy theirs — proven by
 * the horizontal-isolation test. AUTHORIZATION (which capability a route needs) is the
 * separate {@link import("./admin-roles.guard").AdminRolesGuard}'s job; this guard only
 * AUTHENTICATES who the admin is — it never 403s on role.
 *
 * ROLLING TOKEN: past the half-life a fresh JWT is returned in `x-session-token` (the admin
 * web stores it httpOnly — see ADR-0025 Decision 2.2).
 */
@Injectable()
export class AdminAuthGuard implements CanActivate {
  constructor(
    private readonly session: AdminSessionService,
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
    private readonly scopes: AdminScopeService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();

    const token = AdminAuthGuard.extractBearer(req);
    if (!token) throw new UnauthorizedException("Missing or malformed Authorization header");

    const validated = await this.session.validateAndTouch(token);
    if (!validated) throw new UnauthorizedException("Invalid or expired admin session");

    // #3242 / ADR-0075 — resolve the live row scope on EVERY admin request (same posture as
    // the admin row/link re-read). A lookup failure is fail-closed (503), never `all`.
    let scope: AdminDataScope;
    try {
      scope = await this.scopes.resolve(validated.adminId);
    } catch {
      throw new ServiceUnavailableException("Admin scope is unavailable");
    }

    req.admin = {
      id: validated.adminId,
      role: validated.role,
      sid: validated.sid,
      passwordEpoch: validated.passwordEpoch,
      scope,
      ...(validated.campus ? { campus: validated.campus } : {}),
    };

    const fullTtl = this.config.SESSION_TTL_DAYS * 86400;
    // A Campus-born session never rolls: its token already ends at the absolute cap, so a refresh
    // could only re-issue the same end (#3240).
    if (!validated.campus && validated.remainingSeconds < fullTtl / 2) {
      const fresh = await this.session.mint(
        validated.adminId,
        validated.sid,
        validated.role,
        validated.passwordEpoch,
      );
      res.setHeader("x-session-token", fresh.token);
    }

    return true;
  }

  private static extractBearer(req: Request): string | null {
    const header = req.header("authorization");
    if (!header) return null;
    const [scheme, value] = header.split(" ");
    if (scheme?.toLowerCase() !== "bearer" || !value) return null;
    return value.trim() || null;
  }
}

/**
 * Param decorator surfacing the authenticated admin attached by {@link AdminAuthGuard}.
 * Use only on guarded routes. Exposes `{ id, role, sid, passwordEpoch }` — NEVER PII.
 */
export const CurrentAdmin = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedAdminSession => {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!req.admin) {
      throw new UnauthorizedException("No authenticated admin on request");
    }
    return req.admin;
  },
);
