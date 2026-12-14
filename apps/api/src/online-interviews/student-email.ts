/**
 * #3227 — a Campus student's email as BadaBhai keeps it: trimmed and lower-cased, or null when it is
 * not a plain email. Deliberately strict: one @, a dot after it, at most 254 characters. Pure, so
 * the student import (a CLI) and the API share it without loading Nest.
 */
export function normalizeEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v.length === 0 || v.length > 254) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}
