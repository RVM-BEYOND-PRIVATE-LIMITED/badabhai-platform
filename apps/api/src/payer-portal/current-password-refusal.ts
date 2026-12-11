import { BadRequestException } from "@nestjs/common";

/**
 * P-24 (#3178) — the machine-readable `reason`s on the 400 `POST /payer/password/set` answers when
 * a payer who already has a password changes it. Clients branch on `reason`, never on the message.
 *
 * - `current_password_required`: the body named no `current_password`, and this session was not
 *   opened by a one-time code in the last few minutes (the forgot-password path). It tells the
 *   caller only what it already knows: it is signed in to an account that has a password.
 * - `current_password_not_accepted`: the ONE answer for a wrong current password AND for an account
 *   whose password attempts are paused, so the two cannot be told apart.
 *
 * A 400, never a 401: the session itself is fine, and a 401 would sign the payer out.
 */
export const CURRENT_PASSWORD_REQUIRED_REASON = "current_password_required" as const;
export const CURRENT_PASSWORD_NOT_ACCEPTED_REASON = "current_password_not_accepted" as const;

/** The messages, pinned by the API tests. Fixed text: never the value, never the cause. */
export const CURRENT_PASSWORD_REQUIRED_MESSAGE = "Enter your current password";
export const CURRENT_PASSWORD_NOT_ACCEPTED_MESSAGE = "Current password not accepted";

type CurrentPasswordReason =
  | typeof CURRENT_PASSWORD_REQUIRED_REASON
  | typeof CURRENT_PASSWORD_NOT_ACCEPTED_REASON;

/**
 * The 400 body (the `error` member on the wire — `AllExceptionsFilter` nests it): the same
 * `statusCode` / `error` / `message` keys a string-form `BadRequestException` produces, plus
 * `reason` — additive, the shape `posting-trade-required.ts` set.
 */
export interface CurrentPasswordErrorBody {
  readonly statusCode: 400;
  readonly error: "Bad Request";
  readonly message: string;
  readonly reason: CurrentPasswordReason;
}

function refusal(reason: CurrentPasswordReason, message: string): BadRequestException {
  const body: CurrentPasswordErrorBody = {
    statusCode: 400,
    error: "Bad Request",
    message,
    reason,
  };
  return new BadRequestException(body);
}

/** No current password was sent, and this change needs one. Thrown before any write. */
export function currentPasswordRequired(): BadRequestException {
  return refusal(CURRENT_PASSWORD_REQUIRED_REASON, CURRENT_PASSWORD_REQUIRED_MESSAGE);
}

/** The current password was wrong, or attempts are paused. Thrown before any write. */
export function currentPasswordNotAccepted(): BadRequestException {
  return refusal(CURRENT_PASSWORD_NOT_ACCEPTED_REASON, CURRENT_PASSWORD_NOT_ACCEPTED_MESSAGE);
}
