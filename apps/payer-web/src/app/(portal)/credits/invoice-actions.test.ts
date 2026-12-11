import { beforeEach, describe, expect, it, vi } from "vitest";
import { PayerHttpError, PayerValidationError } from "../../../lib/payer-errors";

/**
 * #3178 (P-19) — saving the billing details. Before: every refusal (a bad GSTIN included) read
 * "Could not save the billing details. Please retry." Now:
 *  - identity FIRST (`requirePayer()`);
 *  - the rules are checked before the seam, each refusal under its own field;
 *  - the API's 400 `issues` map to the same per-field messages;
 *  - only a failure that names no field is the one retry line.
 */

const requirePayer = vi.fn();
const putBillingDetails = vi.fn();
vi.mock("../../../lib/auth", () => ({ requirePayer: () => requirePayer() }));
vi.mock("../../../lib/invoices", () => ({
  putBillingDetails: (i: unknown) => putBillingDetails(i),
  downloadInvoice: vi.fn(),
  downloadCreditNote: vi.fn(),
}));

const { saveBillingDetailsAction } = await import("./invoice-actions");
const { BILLING_DETAILS_COPY: COPY } = await import("./billing-details-messages");

const GSTIN_MH = "27AAPFU0939F1ZV";
const SAVED = { saved: true, state_code: "27", gstin: GSTIN_MH, legal_name: "Acme", address: "Pune" };
const VALID = { stateCode: "27", gstin: GSTIN_MH, legalName: "Acme", address: "Pune" };

beforeEach(() => {
  requirePayer.mockReset().mockResolvedValue({ payerId: "p1", role: "employer" });
  putBillingDetails.mockReset().mockResolvedValue(SAVED);
});

describe("saveBillingDetailsAction", () => {
  it("calls requirePayer FIRST; a lost session never reaches the seam", async () => {
    requirePayer.mockRejectedValueOnce(new Error("NEXT_REDIRECT"));
    await expect(saveBillingDetailsAction(VALID)).rejects.toThrow("NEXT_REDIRECT");
    expect(putBillingDetails).not.toHaveBeenCalled();
  });

  it("saves a valid body, normalised the API's way", async () => {
    const res = await saveBillingDetailsAction({ ...VALID, gstin: " 27aapfu0939f1zv " });
    expect(res).toEqual({ ok: true, details: SAVED });
    expect(putBillingDetails).toHaveBeenCalledWith({
      stateCode: "27",
      gstin: GSTIN_MH,
      legalName: "Acme",
      address: "Pune",
    });
  });

  it("saves a company with NO GSTIN (state only): GSTIN is optional", async () => {
    await saveBillingDetailsAction({ stateCode: "07", gstin: null, legalName: null, address: null });
    expect(putBillingDetails).toHaveBeenCalledWith({
      stateCode: "07",
      gstin: null,
      legalName: null,
      address: null,
    });
  });

  it("a bad GSTIN is refused under the GSTIN field, before the seam", async () => {
    const res = await saveBillingDetailsAction({ ...VALID, gstin: "27AAPFU0939F1Z" });
    expect(res).toEqual({
      ok: false,
      error: COPY.checkFields,
      fieldErrors: { gstin: COPY.gstinFormat },
    });
    expect(putBillingDetails).not.toHaveBeenCalled();
  });

  it("a missing state is refused under the state field", async () => {
    const res = await saveBillingDetailsAction({ stateCode: "" });
    expect(res).toEqual({ ok: false, error: COPY.checkFields, fieldErrors: { stateCode: COPY.state } });
    expect(putBillingDetails).not.toHaveBeenCalled();
  });

  it("the API's 400 issues come back per field, never as the retry line", async () => {
    putBillingDetails.mockRejectedValueOnce(
      new PayerValidationError("/payer/billing-details", [
        { path: "gstin", message: "The GSTIN's first two digits must be the state code" },
        { path: "address", message: "An address is required with a GSTIN" },
      ]),
    );
    const res = await saveBillingDetailsAction(VALID);
    expect(res).toEqual({
      ok: false,
      error: COPY.checkFields,
      fieldErrors: { gstin: COPY.gstinState, address: COPY.address },
    });
  });

  it("a 400 naming no known field, a 5xx or a network error: the one retry line", async () => {
    for (const failure of [
      new PayerValidationError("/payer/billing-details", [{ path: "(root)", message: "x" }]),
      new PayerHttpError("/payer/billing-details", 503),
      new TypeError("fetch failed"),
    ]) {
      putBillingDetails.mockRejectedValueOnce(failure);
      expect(await saveBillingDetailsAction(VALID)).toEqual({ ok: false, error: COPY.saveFailed });
    }
  });
});
