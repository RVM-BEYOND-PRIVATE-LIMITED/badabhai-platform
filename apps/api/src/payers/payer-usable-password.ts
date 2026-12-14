/**
 * #3110 / P-24 (#3178) — does this payer hold a USABLE login password: one that is set and not
 * revoked?
 *
 * ONE reading, shared by `GET /payer/me` (`has_password`, which the website uses to choose between
 * "Set a password" and "Change your password") and by `POST /payer/password/set` (which asks for the
 * current password only when there is one). Two readings would drift, and the website would then
 * ask for a password the server does not need, or skip one it does.
 *
 * A temporary password (`must_change_password`) never reaches either caller with a live session:
 * the sign-in doors refuse to mint one and `PayerAuthGuard` refuses one that exists.
 */
export function hasUsablePassword(row: {
  passwordHash: string | null;
  passwordRevokedAt: Date | null;
}): boolean {
  return Boolean(row.passwordHash) && row.passwordRevokedAt == null;
}
