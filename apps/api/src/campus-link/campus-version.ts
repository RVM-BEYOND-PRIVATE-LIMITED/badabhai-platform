import { createHash } from "node:crypto";

/**
 * #3204 B1 / #3301 — content versions for the Campus answers.
 *
 * JSON with every object's keys sorted, recursively. Arrays keep their order, so a list's order is
 * part of the version (which is what the Campus routes document: "keys sorted, arrays in order").
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** sha256 hex of the canonical JSON. */
export function contentVersion(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}
