/**
 * Liveness probe for the box container — DevOps-owned infrastructure surface,
 * not a product page. Mirrors apps/payer-web/src/app/health/route.ts.
 *
 * DELIBERATELY TRIVIAL AND UNAUTHENTICATED: answers only "is the Next.js
 * server up and routing?" — no PII, no session, no upstream call. Chaining a
 * dependency here would make this route's health a function of another
 * service's health (the TD81 failure class deploy-lightsail exists to avoid).
 */
export const dynamic = "force-dynamic";

const BUILD_ID_SHAPE = /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/;

function buildId(): string {
  const raw = (process.env.GIT_COMMIT_SHA ?? "").trim();
  return BUILD_ID_SHAPE.test(raw) ? raw : "unknown";
}

export function GET(): Response {
  return new Response(JSON.stringify({ status: "ok", build: buildId() }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
