import { NextResponse } from "next/server";
import { payerServerConfig } from "../../../lib/server-config";
import { isSitePage } from "../../../lib/site-links";

/**
 * `/site/<page>` → the public site's page (#3178, P-36): the terms, privacy policy, refund policy
 * and contact page live on the marketing site, at `MARKETING_SITE_URL` (server-config.ts).
 *
 * Only the four named pages redirect; anything else is a plain 404, so this is never a way to send
 * a visitor to another address. No session read, no upstream call, nothing logged.
 */
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ page: string }> },
): Promise<Response> {
  const { page } = await context.params;
  if (!isSitePage(page)) return new NextResponse(null, { status: 404 });
  return NextResponse.redirect(`${payerServerConfig().marketingSiteUrl}/${page}`, 307);
}
