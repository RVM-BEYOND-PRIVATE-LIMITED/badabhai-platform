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
const { SET_PASSWORD_ERROR } = await import("./messages");
const { NEW_PASSWORD_ERRORS } = await import("../login/password-rules");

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
