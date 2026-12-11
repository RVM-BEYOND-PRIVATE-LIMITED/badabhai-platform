/**
 * PAY-SEC-08 + Play launch PL-K24 (P-75) — the portal's security headers, including the content
 * security policy and (production builds only) HSTS. The list and the reason for every source in
 * the policy live in ./security-headers.mjs, which src/security-headers.test.ts reads.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { securityHeaders } from "./security-headers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// `next build` runs with NODE_ENV=production and `next dev` with development, so the built image
// carries the production policy and HSTS, and the dev server keeps what it needs to reload.
const PRODUCTION = process.env.NODE_ENV === "production";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Absent is better than decorative — do not advertise the framework.
  poweredByHeader: false,
  eslint: {
    // The monorepo lints via the root flat ESLint config (`pnpm lint`), so we
    // don't run Next's own ESLint during `next build`.
    ignoreDuringBuilds: true,
  },
  // GAP-XC-06 (#920): the box container (apps/payer-web/Dockerfile) needs a lean,
  // self-contained runtime image rather than shipping the whole builder tree —
  // `standalone` traces only the files this app actually needs (including the
  // workspace `@badabhai/config` / `@badabhai/pricing` / `@badabhai/validators`
  // packages it imports) and emits a minimal `server.js`. VERIFIED SAFE for what
  // this app actually uses, not assumed: the one `src/middleware.ts` (#3178) only
  // copies the request path onto a request header, which standalone output runs as-is;
  // every Server Action / `next/headers` cookie read (`src/lib/auth/*`,
  // `src/app/login/actions.ts`, etc.) is a standard App Router feature standalone
  // output fully supports; there is no `next/image` usage anywhere in `src`, so no
  // extra `sharp` dependency is needed in the runtime image.
  output: "standalone",
  // Monorepo root, explicit rather than inferred. Next infers the workspace root by
  // walking up for a lockfile, which is usually right but prints a warning (and, in
  // a Docker builder stage that COPYs the whole repo like apps/api/Dockerfile does,
  // is worth pinning rather than trusting auto-detection silently picks the same
  // root every time). This must match the Dockerfile's build context (repo root).
  outputFileTracingRoot: path.join(__dirname, "../.."),
  // @badabhai/icons ships TypeScript SOURCE (no build step, no dist), so Next compiles it with
  // the app. It is bundled into the app's own chunks, which also means `standalone` needs
  // nothing extra traced for it; its stylesheet is `@import`ed by src/app/globals.css.
  // @badabhai/role-art (the job-card role illustrations) is the same shape: TS source + one
  // stylesheet (`role-art.css`, `@import`ed by globals.css), compiled with the app.
  transpilePackages: ["@badabhai/icons", "@badabhai/role-art", "@badabhai/theme-web"],
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders({ production: PRODUCTION }) }];
  },
};

export default nextConfig;
