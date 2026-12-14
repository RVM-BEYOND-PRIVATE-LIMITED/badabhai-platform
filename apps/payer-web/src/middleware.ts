import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_PATH_HEADER, requestPathOf } from "./lib/return-path";

/**
 * Records which page was asked for (#3178, P-71), so a signed-out company returns to it after
 * sign-in instead of always landing on the dashboard.
 *
 * A server component cannot read its own URL, and `requirePayer()` runs in layouts and Server
 * Actions as well as pages. So this middleware copies the request's path and query into one
 * request header ({@link REQUEST_PATH_HEADER}) that `requirePayer()` reads when it sends the company
 * to `/login?next=…`. The header is SET here on every page request, so a value a browser sends is
 * always overwritten; `next` is checked again (`safeReturnPath`) wherever it is read.
 *
 * Nothing else: no session read, no redirect, no response header. Static files, Next's own assets
 * and `/health` are not matched.
 */
export function middleware(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  headers.set(REQUEST_PATH_HEADER, requestPathOf(request.nextUrl.pathname, request.nextUrl.search));
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Pages only: not Next's assets, not the health check, not a path with a dot in it (icons,
  // /.well-known/assetlinks.json). A page left unmatched only loses its `next`: sign-in then
  // opens the dashboard, as it always did.
  matcher: ["/((?!_next/|health|.*\\..*).*)"],
};
