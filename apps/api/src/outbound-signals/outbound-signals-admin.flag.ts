import { type CanActivate, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../config/config.module";

/** The one config key the dead-letter view reads. */
export type AdminOutboundSignalsConfig = Pick<ServerConfig, "ADMIN_OUTBOUND_SIGNALS_ENABLED">;

/**
 * `ADMIN_OUTBOUND_SIGNALS_ENABLED` (#2770) — THE ONE READ of the switch. The guard and the service
 * both ask here, so "on" cannot mean two things. Only `true` turns it on; unset, empty and a
 * missing config object are off.
 */
export function adminOutboundSignalsEnabled(
  config: AdminOutboundSignalsConfig | undefined,
): boolean {
  return config?.ADMIN_OUTBOUND_SIGNALS_ENABLED === true;
}

/**
 * `/admin/outbound-signals/*`'s launch gate: a neutral 404 while the switch is off — Nest's bare
 * `NotFoundException` body, with no "disabled" wording. It runs AFTER `AdminAuthGuard` (an
 * unauthenticated caller gets the 401 every `/admin/*` route gives) and BEFORE `AdminRolesGuard`,
 * so while off every role gets the same 404 rather than some a 403 (the `AdminAiTraceFlagGuard`
 * ordering). It runs before any pipe or the service, so a disabled route touches no table.
 */
@Injectable()
export class AdminOutboundSignalsEnabledGuard implements CanActivate {
  constructor(@Inject(SERVER_CONFIG) private readonly config: AdminOutboundSignalsConfig) {}

  canActivate(): boolean {
    if (!adminOutboundSignalsEnabled(this.config)) throw new NotFoundException();
    return true;
  }
}
