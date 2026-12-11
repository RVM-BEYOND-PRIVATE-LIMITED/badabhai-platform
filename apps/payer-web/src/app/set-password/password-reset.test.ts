import { describe, expect, it } from "vitest";
import { PASSWORD_RESET_FROM, PASSWORD_RESET_PATH, SET_PASSWORD_PATH } from "../../lib/password-gate";
import {
  CURRENT_PASSWORD_NOT_ACCEPTED_REASON,
  CURRENT_PASSWORD_REQUIRED_REASON,
  PayerBadRequestError,
  PayerForbiddenError,
  PayerHttpError,
  currentPasswordRefusalOf,
} from "../../lib/payer-errors";
import { ACCOUNT_PASSWORD_PANEL_SUB, SET_PASSWORD_COPY, setPasswordModeFor } from "./messages";

/**
 * P-24 (#3178) — the wiring of "Forgot password?" and the current-password change: the route the
 * login card opens, the step the page shows for it, and the API reasons the form reads.
 */

describe("the reset route", () => {
  it("is the set-password step with ?from=reset", () => {
    expect(PASSWORD_RESET_FROM).toBe("reset");
    expect(PASSWORD_RESET_PATH).toBe(`${SET_PASSWORD_PATH}?from=reset`);
  });
});

describe("setPasswordModeFor — which step the page shows", () => {
  it.each([
    // A usable password: change it from /account, or reset it after "Forgot password?".
    [true, "account", "change"],
    [true, undefined, "change"],
    [true, "reset", "reset"],
    // No usable password: from /account or a reset it is "set"; otherwise the compulsory step.
    [false, "account", "set"],
    [false, "reset", "set"],
    [false, undefined, "create"],
    // An older API (no has_password) never reads as holding a password.
    [undefined, "reset", "set"],
    [undefined, undefined, "create"],
  ] as const)("has_password %s, from %s → %s", (hasPassword, from, mode) => {
    expect(setPasswordModeFor(hasPassword, from)).toBe(mode);
  });

  it("every mode has its copy; only the reset step says a code was used", () => {
    for (const mode of ["create", "set", "change", "reset"] as const) {
      expect(SET_PASSWORD_COPY[mode].title.length).toBeGreaterThan(0);
    }
    expect(SET_PASSWORD_COPY.reset.lead).toContain("one-time code");
    expect(SET_PASSWORD_COPY.change.lead).toContain("current password");
  });

  it("the /account panel no longer says the old password is not needed", () => {
    expect(ACCOUNT_PASSWORD_PANEL_SUB.change).toContain("current password");
    expect(ACCOUNT_PASSWORD_PANEL_SUB.change).not.toMatch(/don.t need/i);
  });
});

describe("currentPasswordRefusalOf — read by the API's reason, never its message", () => {
  const PATH = "/payer/password/set";

  it("names the two current-password refusals", () => {
    expect(CURRENT_PASSWORD_REQUIRED_REASON).toBe("current_password_required");
    expect(CURRENT_PASSWORD_NOT_ACCEPTED_REASON).toBe("current_password_not_accepted");
    expect(currentPasswordRefusalOf(new PayerBadRequestError(PATH, "current_password_required"))).toBe(
      "required",
    );
    expect(
      currentPasswordRefusalOf(new PayerBadRequestError(PATH, "current_password_not_accepted")),
    ).toBe("not_accepted");
  });

  it("anything else is not one: another reason, another status, a plain error", () => {
    expect(currentPasswordRefusalOf(new PayerBadRequestError(PATH, "posting_trade_required"))).toBeNull();
    expect(currentPasswordRefusalOf(new PayerForbiddenError(PATH, "current_password_required"))).toBeNull();
    expect(currentPasswordRefusalOf(new PayerHttpError(PATH, 400))).toBeNull();
    expect(currentPasswordRefusalOf(new Error("current_password_required"))).toBeNull();
    expect(currentPasswordRefusalOf(null)).toBeNull();
  });
});
