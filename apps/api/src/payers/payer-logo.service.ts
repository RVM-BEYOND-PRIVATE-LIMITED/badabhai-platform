import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  PAYER_LOGO_CONTENT_TYPES,
  PAYER_LOGO_MAX_BYTES,
  PAYER_LOGO_PREFIX,
  type PayerLogoContentType,
} from "@badabhai/db";
import type { ServerConfig } from "@badabhai/config";
import { SERVER_CONFIG } from "../config/config.module";
import { StorageService } from "../storage/storage.service";
import { PayerLogoRepository } from "./payer-logo.repository";
import type {
  PayerLogoResponse,
  PayerLogoUploadUrlDto,
  PayerLogoUploadUrlResponse,
  SetPayerLogoDto,
} from "./payer-logo.dto";

/** How long a logo read link lives. Short: every reader asks again (the Campus feed every 5 min). */
export const PAYER_LOGO_READ_TTL_SECONDS = 3600;

const EXTENSION_BY_CONTENT_TYPE: Readonly<Record<PayerLogoContentType, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/** The folder every logo of this company lives in. Shared by the mint, the register check and the deletion sweep. */
export function payerLogoFolder(payerId: string): string {
  return `${PAYER_LOGO_PREFIX}/${payerId}/`;
}

/** A key the server could have minted for THIS company: its folder, one opaque name, a known extension. */
export function payerLogoKeyBelongsTo(payerId: string, key: string): boolean {
  const folder = payerLogoFolder(payerId);
  if (!key.startsWith(folder)) return false;
  return /^[0-9a-f-]{36}\.(png|jpg|webp)$/.test(key.slice(folder.length));
}

/**
 * #3115 (switch-over phase 2b) — a company's logo, stored once on BadaBhai.
 *
 * DORMANT WHILE `COMPANY_LOGOS_BUCKET` IS EMPTY: every route answers 503 and nothing can be
 * uploaded, so nothing can be orphaned (the portfolio contract). The bucket is PRIVATE; every read
 * is a short-lived signed link.
 *
 * THE UPLOAD CANNOT BE TRUSTED. The signed upload link does not constrain what the client PUTs, so
 * registering a key re-checks it: under this company's folder, the object exists, its stored type
 * is one of `PAYER_LOGO_CONTENT_TYPES`, and its size is within `PAYER_LOGO_MAX_BYTES`. The bucket's
 * own `allowed_mime_types` / `file_size_limit` refuse a bad PUT first; this is the second line.
 */
@Injectable()
export class PayerLogoService {
  private readonly logger = new Logger(PayerLogoService.name);

  constructor(
    private readonly logos: PayerLogoRepository,
    private readonly storage: StorageService,
    @Inject(SERVER_CONFIG) private readonly config: ServerConfig,
  ) {}

  private bucket(): string {
    const bucket = this.config.COMPANY_LOGOS_BUCKET;
    if (!bucket) throw new ServiceUnavailableException("company logos are not enabled");
    return bucket;
  }

  /** Mint a signed upload link for one logo image. */
  async createUploadUrl(
    payerId: string,
    dto: PayerLogoUploadUrlDto,
  ): Promise<PayerLogoUploadUrlResponse> {
    const bucket = this.bucket();
    const extension = EXTENSION_BY_CONTENT_TYPE[dto.content_type];
    const key = `${payerLogoFolder(payerId)}${randomUUID()}.${extension}`;
    const signed = await this.storage.createSignedUploadUrl(key, bucket);
    return { upload_url: signed.url, storage_key: key, expires_in: signed.expiresIn };
  }

  /** Record an uploaded logo as the company's logo, replacing any earlier one. */
  async setLogo(payerId: string, dto: SetPayerLogoDto): Promise<PayerLogoResponse> {
    const bucket = this.bucket();
    // A key the server did not mint for THIS company is refused as absent, never stored.
    if (!payerLogoKeyBelongsTo(payerId, dto.storage_key)) {
      throw new NotFoundException("logo not found");
    }
    const info = await this.storage.getObjectInfo(dto.storage_key, bucket);
    if (info === null) throw new NotFoundException("logo not found");
    const contentType = (info.contentType ?? "").toLowerCase().split(";")[0]!.trim();
    if (!(PAYER_LOGO_CONTENT_TYPES as readonly string[]).includes(contentType)) {
      await this.deleteQuietly(dto.storage_key, bucket);
      throw new BadRequestException("the logo must be a PNG, JPEG or WebP image");
    }
    const sizeBytes = info.sizeBytes ?? 0;
    if (sizeBytes < 1 || sizeBytes > PAYER_LOGO_MAX_BYTES) {
      await this.deleteQuietly(dto.storage_key, bucket);
      throw new BadRequestException("the logo must be at most 1 MB");
    }
    const { replacedKey } = await this.logos.upsert(payerId, {
      storageKey: dto.storage_key,
      contentType: contentType as PayerLogoContentType,
      sizeBytes,
    });
    if (replacedKey !== null) await this.deleteQuietly(replacedKey, bucket);
    return this.getLogo(payerId);
  }

  /** The company's own logo as a short-lived link (null when it has none). */
  async getLogo(payerId: string): Promise<PayerLogoResponse> {
    const bucket = this.bucket();
    const row = await this.logos.find(payerId);
    if (row === null) {
      return { logo_url: null, expires_in: null, content_type: null, updated_at: null };
    }
    const url = await this.storage.createSignedUrl(
      row.storageKey,
      PAYER_LOGO_READ_TTL_SECONDS,
      bucket,
    );
    return {
      logo_url: url,
      expires_in: PAYER_LOGO_READ_TTL_SECONDS,
      content_type: row.contentType,
      updated_at: row.updatedAt,
    };
  }

  /** Remove the company's logo. Removing a logo that is not there is not an error. */
  async removeLogo(payerId: string): Promise<{ removed: boolean }> {
    const bucket = this.bucket();
    const key = await this.logos.remove(payerId);
    if (key !== null) await this.deleteQuietly(key, bucket);
    return { removed: key !== null };
  }

  /**
   * Delete an object after its row is settled. A failure leaves an unreferenced object in a
   * private bucket (swept on company deletion), which is not worth failing the request for.
   * Logs carry no key: keys are opaque, but the rule is keys-out-of-logs.
   */
  private async deleteQuietly(key: string, bucket: string): Promise<void> {
    try {
      await this.storage.deletePdf(key, bucket);
    } catch (err) {
      this.logger.warn(`company logo object delete failed (${(err as Error).name})`);
    }
  }
}
