/**
 * The shared "does this written reason name the person being erased?" rule. An erasure reason is
 * stored on `audit_logs`, which no erasure reaches, so it must not keep the name the erasure
 * removes. Used by the campus-drive contact erasure (#2991) and the admin details erasure (#3243).
 */

/** A name part shorter than this is too common to refuse a reason over ("Al", "Om"). */
const MIN_NAME_PART = 3;
/** Splits on anything that is not a letter, a combining mark (Devanagari vowel signs) or a digit. */
const WORD_BREAK = /[^\p{L}\p{M}\p{N}]+/u;

function wordsOf(text: string): string[] {
  return text.normalize("NFKC").toLocaleLowerCase().split(WORD_BREAK).filter(Boolean);
}

/**
 * Does the reason carry the person's name (any part of it of {@link MIN_NAME_PART} or more
 * characters, as a whole word, case-insensitive)? Pure.
 */
export function reasonNamesPerson(reason: string, personName: string): boolean {
  const words = new Set(wordsOf(reason));
  return wordsOf(personName).some((part) => part.length >= MIN_NAME_PART && words.has(part));
}
