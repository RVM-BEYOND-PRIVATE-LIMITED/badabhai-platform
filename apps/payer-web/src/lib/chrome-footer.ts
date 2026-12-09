import type { PublicConfig } from "@badabhai/config/public";

type Environment = PublicConfig["NEXT_PUBLIC_ENVIRONMENT"];

/**
 * #3179 (P-32): the footer names the environment only off production, so a company never reads
 * "production" while a developer or tester still sees which stack they are on.
 */
export function footerEnvironmentLabel(environment: Environment): string | null {
  return environment === "production" ? null : environment;
}
