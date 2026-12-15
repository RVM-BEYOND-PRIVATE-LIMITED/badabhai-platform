import { currentSession } from "../../../../lib/auth";
import { can } from "../../../../lib/auth/capabilities";
import { isAdminUnauthorized } from "../../../../lib/admin-http";
import { getCompanyMetricsFor } from "../../../../lib/companies";

/**
 * Batched, deferred company metrics for the current page of the Companies list.
 * Same-origin only: the browser receives counts/dates/₹, never an API token; each metric comes
 * from the same faceless payer detail + payment history reads the list used before.
 */
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request): Promise<Response> {
  const session = await currentSession();
  if (!session) {
    return Response.json({ ok: false, error: "Your session has ended. Sign in again." }, { status: 401 });
  }
  if (!can(session.capabilities, "read_entities")) {
    return Response.json({ ok: false, error: "Your role cannot read companies." }, { status: 403 });
  }
  const raw = new URL(request.url).searchParams.get("ids") ?? "";
  const ids = [...new Set(raw.split(",").map((v) => v.trim()).filter(Boolean))];
  if (ids.length === 0 || ids.length > 100 || ids.some((id) => !UUID.test(id))) {
    return Response.json({ ok: false, error: "The company id list is not valid." }, { status: 400 });
  }
  try {
    const map = await getCompanyMetricsFor(ids);
    const metrics: Record<string, unknown> = {};
    for (const [id, value] of map) metrics[id] = value;
    return Response.json({ ok: true, metrics }, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    if (isAdminUnauthorized(err)) {
      return Response.json({ ok: false, error: "Your session has ended. Sign in again." }, { status: 401 });
    }
    return Response.json({ ok: false }, { status: 502 });
  }
}
