import { NextResponse, type NextRequest } from "next/server";
import { adminFetch } from "../../../../lib/admin-http";
import { campusFlowCookie, campusStartedSchema } from "../../../../lib/campus-sso";

export const dynamic = "force-dynamic";

/** Headers every Campus sign-in response carries: never cached, never a Referer onward. */
const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } as const;

/**
 * GET /auth/campus/start?return_to=<path> — #3241 / ADR-0074 §2 step 1.
 *
 * Asks the API to begin (the API writes nothing: the flow rides in a signed token), keeps that
 * token in the httpOnly flow cookie, and sends the browser to Campus's authorize URL. The API
 * normalizes `return_to`; this only bounds its length. Any failure (switched off, API down) goes
 * back to the sign-in page with a neutral note, never an error page.
 */
export async function GET(req: NextRequest): Promise<Response> {
  const returnTo = req.nextUrl.searchParams.get("return_to");
  try {
    const started = await adminFetch("/admin/sso/campus/begin", {
      method: "POST",
      public: true,
      body: returnTo ? { return_to: returnTo.slice(0, 512) } : {},
      schema: campusStartedSchema,
    });
    const res = new NextResponse(null, {
      status: 302,
      headers: { Location: started.authorize_url, ...NO_STORE },
    });
    res.cookies.set(...campusFlowCookie("sign_in", started.flow_token));
    return res;
  } catch {
    return new NextResponse(null, {
      status: 303,
      headers: { Location: "/login?campus=unavailable", ...NO_STORE },
    });
  }
}
