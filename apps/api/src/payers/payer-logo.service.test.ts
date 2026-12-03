import { describe, expect, it, vi } from "vitest";
import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { ServerConfig } from "@badabhai/config";
import type { StorageService } from "../storage/storage.service";
import type { PayerLogoRepository } from "./payer-logo.repository";
import {
  PAYER_LOGO_READ_TTL_SECONDS,
  PayerLogoService,
  payerLogoFolder,
  payerLogoKeyBelongsTo,
} from "./payer-logo.service";

/** #3115 — the company logo: dormant without a bucket, and an upload is never trusted. */

const PAYER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const KEY = `company-logos/${PAYER}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.png`;
const OLD_KEY = `company-logos/${PAYER}/00000000-0000-4000-8000-000000000000.jpg`;

function make(opts: {
  bucket?: string;
  info?: { contentType: string | null; sizeBytes: number | null } | null;
  stored?: { storageKey: string; contentType: string; updatedAt: Date } | null;
  replacedKey?: string | null;
  removedKey?: string | null;
}) {
  const storage = {
    createSignedUploadUrl: vi.fn(async (key: string) => ({ url: `https://up/${key}`, expiresIn: 7200 })),
    createSignedUrl: vi.fn(async (key: string) => `https://get/${key}`),
    getObjectInfo: vi.fn(async () =>
      opts.info === undefined ? { contentType: "image/png", sizeBytes: 2048 } : opts.info,
    ),
    deletePdf: vi.fn(async () => undefined),
  };
  const repo = {
    find: vi.fn(async () => (opts.stored === undefined ? null : opts.stored)),
    upsert: vi.fn(async () => ({ replacedKey: opts.replacedKey ?? null })),
    remove: vi.fn(async () => opts.removedKey ?? null),
  };
  const config = { COMPANY_LOGOS_BUCKET: opts.bucket ?? "company-logos" } as ServerConfig;
  const svc = new PayerLogoService(
    repo as unknown as PayerLogoRepository,
    storage as unknown as StorageService,
    config,
  );
  return { svc, storage, repo };
}

describe("payerLogoKeyBelongsTo — only a key the server could have minted for THIS company", () => {
  it("accepts the minted shape and refuses another company's folder, traversal and odd names", () => {
    expect(payerLogoKeyBelongsTo(PAYER, KEY)).toBe(true);
    expect(payerLogoKeyBelongsTo(OTHER, KEY)).toBe(false);
    expect(payerLogoKeyBelongsTo(PAYER, `${payerLogoFolder(PAYER)}../${OTHER}/x.png`)).toBe(false);
    expect(payerLogoKeyBelongsTo(PAYER, `${payerLogoFolder(PAYER)}logo.svg`)).toBe(false);
    expect(payerLogoKeyBelongsTo(PAYER, `portfolio/${PAYER}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.png`)).toBe(false);
  });
});

describe("PayerLogoService", () => {
  it("every route answers 503 while COMPANY_LOGOS_BUCKET is empty", async () => {
    const { svc, storage } = make({ bucket: "" });
    await expect(svc.createUploadUrl(PAYER, { content_type: "image/png" })).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(svc.setLogo(PAYER, { storage_key: KEY })).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(svc.getLogo(PAYER)).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(svc.removeLogo(PAYER)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it("mints a key under the company's own folder with the type's extension", async () => {
    const { svc } = make({});
    const out = await svc.createUploadUrl(PAYER, { content_type: "image/jpeg" });
    expect(out.storage_key.startsWith(payerLogoFolder(PAYER))).toBe(true);
    expect(out.storage_key.endsWith(".jpg")).toBe(true);
    expect(payerLogoKeyBelongsTo(PAYER, out.storage_key)).toBe(true);
    expect(out.expires_in).toBe(7200);
  });

  it("refuses another company's key as not found, without reading storage", async () => {
    const { svc, storage, repo } = make({});
    const foreign = `company-logos/${OTHER}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.png`;
    await expect(svc.setLogo(PAYER, { storage_key: foreign })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(storage.getObjectInfo).not.toHaveBeenCalled();
    expect(repo.upsert).not.toHaveBeenCalled();
  });

  it("refuses a key that was never uploaded", async () => {
    const { svc, repo } = make({ info: null });
    await expect(svc.setLogo(PAYER, { storage_key: KEY })).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.upsert).not.toHaveBeenCalled();
  });

  it("refuses and deletes an upload whose stored type is not an allowed image", async () => {
    const { svc, storage, repo } = make({ info: { contentType: "text/html", sizeBytes: 100 } });
    await expect(svc.setLogo(PAYER, { storage_key: KEY })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(storage.deletePdf).toHaveBeenCalledWith(KEY, "company-logos");
    expect(repo.upsert).not.toHaveBeenCalled();
  });

  it("refuses and deletes an upload over 1 MB", async () => {
    const { svc, storage, repo } = make({
      info: { contentType: "image/png", sizeBytes: 1_048_577 },
    });
    await expect(svc.setLogo(PAYER, { storage_key: KEY })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(storage.deletePdf).toHaveBeenCalledWith(KEY, "company-logos");
    expect(repo.upsert).not.toHaveBeenCalled();
  });

  it("records a valid logo, deletes the one it replaced, and returns a short-lived link", async () => {
    const stored = { storageKey: KEY, contentType: "image/png", updatedAt: new Date() };
    const { svc, storage, repo } = make({
      info: { contentType: "image/png; charset=binary", sizeBytes: 2048 },
      replacedKey: OLD_KEY,
      stored,
    });
    const out = await svc.setLogo(PAYER, { storage_key: KEY });
    expect(repo.upsert).toHaveBeenCalledWith(PAYER, {
      storageKey: KEY,
      contentType: "image/png",
      sizeBytes: 2048,
    });
    expect(storage.deletePdf).toHaveBeenCalledWith(OLD_KEY, "company-logos");
    expect(out.logo_url).toBe(`https://get/${KEY}`);
    expect(out.expires_in).toBe(PAYER_LOGO_READ_TTL_SECONDS);
  });

  it("a failed delete of the replaced object does not fail the request", async () => {
    const { svc, storage } = make({
      replacedKey: OLD_KEY,
      stored: { storageKey: KEY, contentType: "image/png", updatedAt: new Date() },
    });
    storage.deletePdf.mockRejectedValueOnce(new Error("storage down"));
    await expect(svc.setLogo(PAYER, { storage_key: KEY })).resolves.toMatchObject({
      logo_url: `https://get/${KEY}`,
    });
  });

  it("reads null when the company has no logo, and removing nothing is not an error", async () => {
    const { svc, storage } = make({ stored: null, removedKey: null });
    expect(await svc.getLogo(PAYER)).toEqual({
      logo_url: null,
      expires_in: null,
      content_type: null,
      updated_at: null,
    });
    expect(await svc.removeLogo(PAYER)).toEqual({ removed: false });
    expect(storage.deletePdf).not.toHaveBeenCalled();
  });

  it("removing a logo deletes its object", async () => {
    const { svc, storage } = make({ removedKey: KEY });
    expect(await svc.removeLogo(PAYER)).toEqual({ removed: true });
    expect(storage.deletePdf).toHaveBeenCalledWith(KEY, "company-logos");
  });
});
