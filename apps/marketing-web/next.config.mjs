import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  /**
   * `next dev` and `next build` must never share a dist directory. Running a
   * production build while the dev server is up overwrites `.next/server/*`
   * and the live server then dies with "Cannot find module './<chunk>.js'".
   * Dev keeps `.next`; build/start use `.next-build`, so both can coexist.
   *
   * NOTE for Docker: the Dockerfile copies from `.next-build/standalone`
   * (not `.next/standalone`) to match this setting. If this changes, the
   * Dockerfile COPY lines must change with it.
   */
  distDir: process.env.NODE_ENV === "production" ? ".next-build" : ".next",
  output: "standalone",
  outputFileTracingRoot: path.join(__dirname, "../.."),
  // @badabhai/icons ships TypeScript SOURCE (no build step, no dist), so Next compiles it with
  // this app's compiler. Same setup as payer-web and admin-web; the icons stylesheet is imported
  // first in globals.css so the self-hosted Phosphor FILL subset is emitted from this origin.
  transpilePackages: ["@badabhai/icons"],
  eslint: {
    // The monorepo lints via the root flat ESLint config (`pnpm lint`), so we
    // don't run Next's own ESLint during `next build`.
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;
