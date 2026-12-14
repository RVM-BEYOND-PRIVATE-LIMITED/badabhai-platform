import { beforeEach, describe, expect, it, vi } from "vitest";
import { PayerHttpError } from "../../../lib/payer-errors";

/**
 * Account update action (PROF-4) — #3178 (P-70): the contact phone is taken the way people write
 * it and sent to `PATCH /payer/me` as E.164; a value that is not a mobile number never leaves the
 * server; and a redirect raised inside the call (company registration unfinished) is not turned
 * into the neutral save error.
 */

const payerFetch = vi.fn();
vi.mock("../../../lib/payer-http", () => ({
  payerFetch: (path: string, opts: unknown) => payerFetch(path, opts),
}));

const { updateAccountAction } = await import("./actions");
const { ACCOUNT_SAVE_ERROR } = await import("./messages");

/** What Next's `redirect()` throws: an error whose digest starts with NEXT_REDIRECT. */
function redirectSignal(to: string): Error {
  return Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
}

beforeEach(() => {
  payerFetch.mockReset().mockResolvedValue({});
});

describe("updateAccountAction — the contact phone (#3178)", () => {
  it.each(["98765 43210", "09876543210", "+91 98765 43210", "+919876543210"])(
    "%j is sent as +919876543210",
    async (typed) => {
      await expect(updateAccountAction({ phone: typed })).resolves.toEqual({ ok: true });
      expect(payerFetch).toHaveBeenCalledWith(
        "/payer/me",
        expect.objectContaining({ method: "PATCH", body: { phone: "+919876543210" } }),
      );
    },
  );

  it("a value that is not a mobile number gets the neutral error without a request", async () => {
    await expect(updateAccountAction({ phone: "12345" })).resolves.toEqual({
      ok: false,
      error: ACCOUNT_SAVE_ERROR,
    });
    expect(payerFetch).not.toHaveBeenCalled();
  });

  it("an API failure is still the one neutral error", async () => {
    payerFetch.mockRejectedValue(new PayerHttpError("/payer/me", 500));
    await expect(updateAccountAction({ orgName: "Acme Tools" })).resolves.toEqual({
      ok: false,
      error: ACCOUNT_SAVE_ERROR,
    });
  });

  it("a redirect raised by the call goes through (it is not a failed save)", async () => {
    const signal = redirectSignal("/onboarding");
    payerFetch.mockRejectedValue(signal);
    await expect(updateAccountAction({ orgName: "Acme Tools" })).rejects.toBe(signal);
  });
});
