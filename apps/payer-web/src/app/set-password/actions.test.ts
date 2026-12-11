import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #3110 set-password Server Action.
 *
 * Locks the security-relevant contract:
 *  - the policy mirror refuses an invalid value BEFORE any network call;
 *  - a valid value is sent to `POST /payer/password/set` as `{ password }` and nothing else;
 *  - every transport/API failure collapses to ONE neutral message (no cause, no account oracle);
 *  - the raw password is never returned, logged or persisted.
 */

const payerFetch = vi.fn();

vi.mock("../../lib/payer-http", () => ({ payerFetch: (path: string, opts: unknown) => payerFetch(path, opts) }));

const { setPasswordAction } = await import("./actions");
const { CURRENT_PASSWORD_NOT_ACCEPTED, CURRENT_PASSWORD_REQUIRED, SET_PASSWORD_ERROR } = await import(
  "./messages"
);
const { NEW_PASSWORD_ERRORS } = await import("../login/password-rules");
const { PayerBadRequestError, PayerValidationError } = await import("../../lib/payer-errors");

beforeEach(() => {
  payerFetch.mockReset();
});

describe("setPasswordAction", () => {
  it("posts the password to the set endpoint with no extra fields", async () => {
    payerFetch.mockResolvedValue({});
    const res = await setPasswordAction({ password: "GoodPass1" });
    expect(res).toEqual({ ok: true });
    expect(payerFetch).toHaveBeenCalledTimes(1);
    const [path, opts] = payerFetch.mock.calls[0]!;
    expect(path).toBe("/payer/password/set");
    expect(opts).toMatchObject({ method: "POST", body: { password: "GoodPass1" } });
  });

  it("refuses a too-short password without calling the API", async () => {
    const res = await setPasswordAction({ password: "abc1" });
    expect(res).toEqual({ ok: false, error: NEW_PASSWORD_ERRORS.too_short });
    expect(payerFetch).not.toHaveBeenCalled();
  });

  it("refuses a password with no digit without calling the API", async () => {
    const res = await setPasswordAction({ password: "onlyletters" });
    expect(res).toEqual({ ok: false, error: NEW_PASSWORD_ERRORS.letter_and_digit });
    expect(payerFetch).not.toHaveBeenCalled();
  });

  it("collapses an API/network failure to ONE neutral message", async () => {
    payerFetch.mockRejectedValue(new Error("payer API /payer/password/set returned 500"));
    const res = await setPasswordAction({ password: "GoodPass1" });
    expect(res).toEqual({ ok: false, error: SET_PASSWORD_ERROR });
  });
});

/**
 * P-24 (#3178) — the CURRENT password. Sent as `current_password` whenever it was typed (an older
 * API ignores the key); the API's two refusals come back as their own lines, marked for the field.
 */
describe("setPasswordAction — the current password (P-24)", () => {
  const PATH = "/payer/password/set";

  it("sends current_password beside the new one when the payer typed it", async () => {
    payerFetch.mockResolvedValue({});
    const res = await setPasswordAction({ password: "GoodPass1", currentPassword: "OldPass9" });
    expect(res).toEqual({ ok: true });
    const [, opts] = payerFetch.mock.calls[0]!;
    expect((opts as { body: unknown }).body).toEqual({
      password: "GoodPass1",
      current_password: "OldPass9",
    });
  });

  it("an empty current password is not sent at all (the reset step, a first password)", async () => {
    payerFetch.mockResolvedValue({});
    await setPasswordAction({ password: "GoodPass1", currentPassword: "" });
    const [, opts] = payerFetch.mock.calls[0]!;
    expect((opts as { body: unknown }).body).toEqual({ password: "GoodPass1" });
  });

  it("the API's current_password_required → its own line, marked for the field", async () => {
    payerFetch.mockRejectedValue(new PayerBadRequestError(PATH, "current_password_required"));
    const res = await setPasswordAction({ password: "GoodPass1" });
    expect(res).toEqual({
      ok: false,
      error: CURRENT_PASSWORD_REQUIRED,
      currentPassword: "required",
    });
  });

  it("the API's current_password_not_accepted → its own line, marked for the field", async () => {
    payerFetch.mockRejectedValue(new PayerBadRequestError(PATH, "current_password_not_accepted"));
    const res = await setPasswordAction({ password: "GoodPass1", currentPassword: "Wrong1234" });
    expect(res).toEqual({
      ok: false,
      error: CURRENT_PASSWORD_NOT_ACCEPTED,
      currentPassword: "not_accepted",
    });
  });

  it("any OTHER 400 (another reason, field issues) stays the one neutral message", async () => {
    payerFetch.mockRejectedValueOnce(new PayerBadRequestError(PATH, "something_else"));
    expect(await setPasswordAction({ password: "GoodPass1" })).toEqual({
      ok: false,
      error: SET_PASSWORD_ERROR,
    });
    payerFetch.mockRejectedValueOnce(
      new PayerValidationError(PATH, [{ path: "current_password", message: "Too big" }]),
    );
    expect(await setPasswordAction({ password: "GoodPass1", currentPassword: "x" })).toEqual({
      ok: false,
      error: SET_PASSWORD_ERROR,
    });
  });

  it("a current password longer than any account can hold is refused without a call", async () => {
    const res = await setPasswordAction({ password: "GoodPass1", currentPassword: "x".repeat(129) });
    expect(res).toEqual({
      ok: false,
      error: CURRENT_PASSWORD_NOT_ACCEPTED,
      currentPassword: "not_accepted",
    });
    expect(payerFetch).not.toHaveBeenCalled();
  });

  it("neither password is ever in the result", async () => {
    payerFetch.mockRejectedValue(new PayerBadRequestError(PATH, "current_password_not_accepted"));
    const res = await setPasswordAction({ password: "GoodPass1", currentPassword: "OldPass9" });
    const blob = JSON.stringify(res);
    expect(blob).not.toContain("GoodPass1");
    expect(blob).not.toContain("OldPass9");
  });
});
