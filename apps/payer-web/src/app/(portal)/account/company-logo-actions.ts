"use server";

import { revalidatePath } from "next/cache";
import { requirePayer } from "../../../lib/auth";
import {
  deleteCompanyLogo,
  getCompanyLogo,
  uploadCompanyLogo,
} from "../../../lib/payer-api";
import {
  COMPANY_LOGO_CONTENT_TYPES,
  COMPANY_LOGO_MAX_BYTES,
  type CompanyLogo,
  type CompanyLogoContentType,
} from "../../../lib/contracts";
import { rethrowNavigation } from "../../../lib/navigation-signal";

export type CompanyLogoResult =
  | { ok: true; logo: CompanyLogo }
  | { ok: false; error: string };

const UPLOAD_FAILED =
  "The logo could not be saved. Use a PNG, JPEG or WebP image up to 1 MB and try again.";

/**
 * #3116 — the company's own logo. The browser picks one file; the server mints a signed upload
 * link, PUTs the bytes straight to the private bucket, then registers the key. The API re-checks
 * the type and size, so this validation is the fast, friendly first pass, never the authority.
 */
export async function uploadCompanyLogoAction(formData: FormData): Promise<CompanyLogoResult> {
  await requirePayer(); // identity FIRST — never a client payer id.
  const file = formData.get("logo");
  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, error: "Choose an image to upload." };
  }
  if (!(COMPANY_LOGO_CONTENT_TYPES as readonly string[]).includes(file.type)) {
    return { ok: false, error: "Choose a PNG, JPEG or WebP image." };
  }
  if (file.size > COMPANY_LOGO_MAX_BYTES) {
    return { ok: false, error: "The image must be at most 1 MB." };
  }
  try {
    const logo = await uploadCompanyLogo({
      bytes: await file.arrayBuffer(),
      contentType: file.type as CompanyLogoContentType,
    });
    revalidatePath("/account");
    revalidatePath("/postings");
    return { ok: true, logo };
  } catch (err) {
    rethrowNavigation(err);
    return { ok: false, error: UPLOAD_FAILED };
  }
}

/** #3116 — remove the logo. Removing one that is not there is not an error. */
export async function removeCompanyLogoAction(): Promise<CompanyLogoResult> {
  await requirePayer();
  try {
    await deleteCompanyLogo();
    const logo = await getCompanyLogo();
    revalidatePath("/account");
    revalidatePath("/postings");
    return { ok: true, logo };
  } catch (err) {
    rethrowNavigation(err);
    return { ok: false, error: "The logo could not be removed. Try again." };
  }
}
