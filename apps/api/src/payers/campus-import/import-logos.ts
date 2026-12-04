/**
 * #3121 (switch-over phase 5) — copy each moved company's Campus logo into BadaBhai's PRIVATE
 * `company-logos` bucket (#3115), so the logo lives once, on BadaBhai (owner, 3 Dec 2026).
 *
 * WHAT IS COPIED. The bundle's `profile.logo_url` of a company the batch PLACED. The link must be
 * https on a Supabase host (Campus's storage); anything else is refused without a request, so a
 * bundle cannot make the move fetch an arbitrary address. The answer must be a PNG, JPEG or WebP of
 * at most 1 MiB (`PAYER_LOGO_CONTENT_TYPES` / `PAYER_LOGO_MAX_BYTES`, the same rules as a company's
 * own upload). It is stored under `company-logos/{payerId}/{uuid}.{ext}` and recorded in
 * `payer_logos`.
 *
 * NEVER OVERWRITES. A company that already has a logo on BadaBhai (it uploaded one, or a matched
 * existing account) keeps it. A rerun therefore copies nothing twice.
 *
 * NEVER FATAL. A logo that cannot be fetched, is the wrong type or too big is counted and skipped:
 * the company still moves. Dormant (nothing fetched) while `COMPANY_LOGOS_BUCKET` is empty.
 */
import { randomUUID } from "node:crypto";
import {
  PAYER_LOGO_CONTENT_TYPES,
  PAYER_LOGO_MAX_BYTES,
  type PayerLogoContentType,
} from "@badabhai/db";
import { payerLogoFolder } from "../payer-logo.service";
import type { CampusBundle } from "./bundle.schema";

const EXTENSION: Readonly<Record<PayerLogoContentType, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export interface LogoImportDeps {
  bucket: string;
  /** GET the link; `null` on any network failure or non-2xx answer. */
  fetchLogo: (url: string) => Promise<{ bytes: Buffer; contentType: string } | null>;
  upload: (key: string, bytes: Buffer, contentType: string, bucket: string) => Promise<void>;
  hasLogo: (payerId: string) => Promise<boolean>;
  record: (
    payerId: string,
    logo: { storageKey: string; contentType: PayerLogoContentType; sizeBytes: number },
  ) => Promise<void>;
}

export type LogoOutcome =
  | "copied"
  | "kept_existing"
  | "no_logo"
  | "link_refused"
  | "fetch_failed"
  | "wrong_type"
  | "too_big"
  | "upload_failed";

export type LogoImportSummary = Partial<Record<LogoOutcome, number>>;

/** https on a Supabase storage host, and nothing else. */
export function logoLinkAllowed(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  return u.protocol === "https:" && (u.hostname === "supabase.co" || u.hostname.endsWith(".supabase.co"));
}

export async function importLogos(
  deps: LogoImportDeps,
  bundle: CampusBundle,
  placed: ReadonlyMap<string, string>,
): Promise<LogoImportSummary> {
  const summary: LogoImportSummary = {};
  const bump = (k: LogoOutcome) => {
    summary[k] = (summary[k] ?? 0) + 1;
  };
  for (const company of bundle.companies) {
    const payerId = placed.get(company.source_id);
    if (payerId === undefined) continue;
    const link = (company.profile as { logo_url?: string | null }).logo_url?.trim() ?? "";
    if (link.length === 0) {
      bump("no_logo");
      continue;
    }
    if (await deps.hasLogo(payerId)) {
      bump("kept_existing");
      continue;
    }
    if (!logoLinkAllowed(link)) {
      bump("link_refused");
      continue;
    }
    const got = await deps.fetchLogo(link);
    if (got === null) {
      bump("fetch_failed");
      continue;
    }
    const contentType = got.contentType.toLowerCase().split(";")[0]!.trim();
    if (!(PAYER_LOGO_CONTENT_TYPES as readonly string[]).includes(contentType)) {
      bump("wrong_type");
      continue;
    }
    if (got.bytes.length < 1 || got.bytes.length > PAYER_LOGO_MAX_BYTES) {
      bump("too_big");
      continue;
    }
    const type = contentType as PayerLogoContentType;
    const key = `${payerLogoFolder(payerId)}${randomUUID()}.${EXTENSION[type]}`;
    try {
      await deps.upload(key, got.bytes, type, deps.bucket);
      await deps.record(payerId, { storageKey: key, contentType: type, sizeBytes: got.bytes.length });
      bump("copied");
    } catch {
      bump("upload_failed");
    }
  }
  return summary;
}

/** The real fetch: 10 s timeout, at most 1 MiB read, no redirects followed. */
export async function fetchLogoOverHttps(
  url: string,
): Promise<{ bytes: Buffer; contentType: string } | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(url, { redirect: "error", signal: controller.signal });
    if (!res.ok) return null;
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > PAYER_LOGO_MAX_BYTES) {
      return { bytes: Buffer.alloc(PAYER_LOGO_MAX_BYTES + 1), contentType: res.headers.get("content-type") ?? "" };
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    return { bytes, contentType: res.headers.get("content-type") ?? "" };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export function formatLogoSummary(summary: LogoImportSummary): string {
  const parts = Object.entries(summary).map(([k, n]) => `${k}=${n}`);
  return `logos: ${parts.length > 0 ? parts.join(" ") : "none"}`;
}
