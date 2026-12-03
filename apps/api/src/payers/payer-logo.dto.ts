import { z } from "zod";
import { PAYER_LOGO_CONTENT_TYPES } from "@badabhai/db";

/**
 * #3115 — a company's logo. The company asks for a signed upload link for ONE image type, PUTs the
 * file straight to the private bucket, then registers the key the server minted.
 */
export const PayerLogoUploadUrlSchema = z
  .object({
    content_type: z.enum(PAYER_LOGO_CONTENT_TYPES),
  })
  .strict();
export type PayerLogoUploadUrlDto = z.infer<typeof PayerLogoUploadUrlSchema>;

export const SetPayerLogoSchema = z
  .object({
    // Shape only. The service re-checks that the key is under THIS payer's folder and that the
    // stored object exists, is an allowed type and is within the size cap.
    storage_key: z.string().min(1).max(200),
  })
  .strict();
export type SetPayerLogoDto = z.infer<typeof SetPayerLogoSchema>;

export interface PayerLogoUploadUrlResponse {
  upload_url: string;
  storage_key: string;
  expires_in: number;
}

/** The company's own logo, as a short-lived link. `logo_url` is null when it has none. */
export interface PayerLogoResponse {
  logo_url: string | null;
  expires_in: number | null;
  content_type: string | null;
  updated_at: Date | null;
}
