import { NextResponse, type NextRequest } from "next/server";
import { campusCallbackCookie } from "../../../../lib/campus-sso";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } as const;

/**
 * GET /auth/campus/callback?code&state — #3241 / ADR-0074 §2 step 3, the exact `redirect_uri`
 * registered with Campus.
 *
 * Does nothing but move Campus's `code` and `state` out of the URL into a 2-minute httpOnly cookie
 * and 303 to a clean URL, so the code never sits in history, a log line or a Referer. The holding
 * page there finishes the sign-in from a same-origin Server Action: the session and device
 * cookies are SameSite=Strict, so a request that is part of Campus's cross-site redirect never
 * carries them, and they stay Strict.
 *
 * Campus answering with an error (the admin cancelled, or was refused) or a malformed pair goes
 * back to the sign-in page with one neutral note.
 */
export async function GET(req: NextRequest): Promise<Response> {
  const params = req.nextUrl.searchParams;
  const cookie = params.has("error") ? null : campusCallbackCookie(params.get("code"), params.get("state"));
  if (!cookie) {
    return new NextResponse(null, {
      status: 303,
      headers: { Location: "/login?campus=refused", ...NO_STORE },
    });
  }
  const res = new NextResponse(null, {
    status: 303,
    headers: { Location: "/auth/campus/finish", ...NO_STORE },
  });
  res.cookies.set(...cookie);
  return res;
}
