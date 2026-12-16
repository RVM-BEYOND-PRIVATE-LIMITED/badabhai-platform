import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * OLD ADDRESSES STILL OPEN (A6, #2576). The navigation was regrouped and three sections moved;
 * a bookmark, a link pasted into an incident report or an audit note, or a browser's history
 * must still land on the screen it meant. Every rule keeps the query string (Next passes it
 * through and merges it with the destination's), so a filtered list stays filtered.
 *
 *   /workers/*        → /candidates/*            Workers is Candidates (the whole tree, ids kept)
 *   /agencies         → /companies?kind=agency   Companies and Agencies are one list, Kind filter
 *   /agencies/<id>/*  → /companies/<id>/*        …and one customer page, for either kind
 *   /agency-jobs      → /jobs/agency             Agency match skills is a view of Postings
 *   /agency-jobs/<id> → …/<id>/match-skills      …and a tab on the agency posting
 *   /postings/*       → /jobs/*                  the name operators read, for the route that serves it
 *
 * The renames are PERMANENT (308): the old names are retired, and a browser may remember the
 * hop. `/postings` is an ALIAS, not a retired name, so it is TEMPORARY (307) — a cached alias
 * could not be taken back if the route itself is ever renamed to it. Redirects run before any
 * page renders, so they decide nothing about access: the destination's own gate still does.
 * `src/app/legacy-redirects.test.ts` resolves each rule with Next's own matcher.
 */
const LEGACY_ROUTE_REDIRECTS = [
  { source: "/workers/:path*", destination: "/candidates/:path*", permanent: true },
  { source: "/agencies", destination: "/companies?kind=agency", permanent: true },
  { source: "/agencies/:path+", destination: "/companies/:path+", permanent: true },
  { source: "/agency-jobs", destination: "/jobs/agency", permanent: true },
  {
    source: "/agency-jobs/:jobId",
    destination: "/jobs/agency/:jobId/match-skills",
    permanent: true,
  },
  { source: "/postings/:path*", destination: "/jobs/:path*", permanent: false },
  // #3241 — the dashboard is "/" ((portal)/page.tsx). "/dashboard" has only a data route under it,
  // yet links arrive with it: Campus's "BadaBhai admin" switch sends return_to=/dashboard, and a
  // Campus sign-in that landed there was a 404 (16 Dec). Exact path only: /dashboard/data stays.
  // Not permanent: a real /dashboard page may exist one day.
  { source: "/dashboard", destination: "/", permanent: false },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // A1 (#2571) — the dev-only Next indicator defaults to bottom-left, where it sat on top of the
  // sidebar footer (who-am-I, Account, Sign out). Bottom-right puts it over page whitespace.
  // Development only: a production build renders no indicator.
  devIndicators: { position: "bottom-right" },
  eslint: {
    // The monorepo lints via the root flat ESLint config (`pnpm lint`), so we
    // don't run Next's own ESLint during `next build`.
    ignoreDuringBuilds: true,
  },
  // The box container (apps/admin-web/Dockerfile) needs a lean, self-contained runtime
  // image rather than shipping the whole builder tree — `standalone` traces only the
  // files this app actually needs (including the workspace `@badabhai/config`,
  // `@badabhai/pricing` and `@badabhai/validators` packages it imports) and emits a
  // minimal `server.js`.
  //
  // VERIFIED SAFE for what THIS app actually uses, not assumed by analogy with
  // payer-web — the three things standalone changes or does not support were each
  // checked against this app's own source before this line was added:
  //   * NO `middleware.ts` / `middleware.js` anywhere in this app. Worth stating
  //     explicitly because an admin portal doing auth is exactly where you would expect
  //     one: this portal's auth is instead per-route, in the `(portal)` layout and the
  //     server actions (`src/lib/auth/*` reading the httpOnly `bb_admin_token` cookie).
  //     Standalone DOES support middleware, but it lands in a different place in the
  //     traced output — so if middleware is ever added here, re-verify the Dockerfile's
  //     COPY set rather than assuming it still holds.
  //   * NO `next/image` usage anywhere in `src`, so the runtime image needs no `sharp`.
  //   * NO `next/font` usage. The four RobotoMono files under `public/fonts/` are plain
  //     static assets, and standalone does NOT copy `public/` — the Dockerfile copies it
  //     explicitly, which is what keeps them from 404ing.
  output: "standalone",
  // Monorepo root, explicit rather than inferred. Next infers the workspace root by
  // walking up for a lockfile, which is usually right but prints a warning (and, in a
  // Docker builder stage that COPYs the whole repo, is worth pinning rather than
  // trusting auto-detection silently picks the same root every time). This must match
  // the Dockerfile's build context (repo root).
  outputFileTracingRoot: path.join(__dirname, "../.."),
  // @badabhai/icons ships TypeScript SOURCE (no build step, no dist), so Next compiles it with
  // the app. It is bundled into the app's own chunks, which also means `standalone` needs
  // nothing extra traced for it; its stylesheet is `@import`ed by src/app/globals.css.
  transpilePackages: ["@badabhai/icons", "@badabhai/theme-web"],
  async redirects() {
    return LEGACY_ROUTE_REDIRECTS;
  },
  // The admin portal is INTERNAL and highly privileged. It must never be framed,
  // sniffed into a different content type, or leak a referrer to another origin.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          // The portal renders operator data; nothing here should ever be indexed.
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          // Since the 2026-08-18 ruling these pages carry decrypted worker, organisation and
          // admin NAMES. A shared cache holding one is a name disclosed outside the audited,
          // capped read that produced it — served to whoever asks next, with no
          // `admin.identity_viewed` row and no budget charged.
          //
          // ASSERTED AT THE ORIGIN, NOT DELEGATED. The box is nginx-fronted and that config
          // lives outside this repo, so a proxy adding the header is something this app cannot
          // see, test, or be sure survives the next box change. `no-store` here is also the
          // exact directive the API sets on the five name-bearing routes, so the two hops
          // agree rather than each assuming the other did it.
          //
          // Applied to `/:path*` unconditionally rather than only to the name-bearing routes:
          // a caching header that varies by page is one refactor away from being wrong, and no
          // PAGE under this origin is worth caching — every one is `force-dynamic` operational
          // data behind an admin session. The build's own hashed assets are the one exception,
          // and they are put back below rather than carved out of the pattern here, so the
          // security headers keep their unconditional `/:path*` scope.
          { key: "Cache-Control", value: "no-store" },
        ],
      },
      {
        // THE BUILD OUTPUT, PUT BACK.
        //
        // MEASURED, not assumed: with only the rule above, `curl -I` on
        // `/_next/static/chunks/<hash>.js` against a built server returned
        // `Cache-Control: no-store`. Next applies `headers()` output to the response FIRST
        // (`next/dist/server/lib/router-server.js`, `for (const key of Object.keys(resHeaders))
        // res.setHeader(...)`) and only THEN decides its own static caching, behind
        // `if (!res.getHeader('cache-control') && matchedOutput.type === 'nextStaticFolder')`.
        // The `/:path*` rule has already set the header, so that guard is permanently false and
        // `public, max-age=31536000, immutable` never runs — every content-hashed JS/CSS chunk
        // in the portal is re-downloaded on every navigation.
        //
        // Safe to cache forever, for the same reason Next does it by default: everything under
        // `/_next/static/` is named by a content hash of itself, so a changed file is a changed
        // URL. It is compiled build output — no session, no operator data, no name has ever
        // been in it. The `no-store` above is a claim about RESPONSE BODIES that may carry
        // decrypted names, and this directory cannot contain one.
        //
        // A LATER RULE WINS: `resolve-routes.js` assembles matches with `resHeaders[key] =
        // value`, so for a non-`set-cookie` key the last matching rule's value is the one sent.
        // The four security headers above are NOT repeated here — they are still applied by the
        // `/:path*` match, since both rules match and only `Cache-Control` collides.
        source: "/_next/static/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
    ];
  },
};

export default nextConfig;
