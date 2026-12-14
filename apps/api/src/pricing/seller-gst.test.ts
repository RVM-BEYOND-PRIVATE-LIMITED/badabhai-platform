import { describe, expect, it } from "vitest";
import { chargeGstRateBps, isReceiptOrder, isSellerUnregistered } from "./seller-gst";

/** #3223 — the one reader of SELLER_GST_MODE, and how a paid order picks its document. */
describe("seller-gst", () => {
  it("registered, or no value at all, charges 18%: nothing stops charging GST by accident", () => {
    expect(chargeGstRateBps({ SELLER_GST_MODE: "registered" })).toBe(1800);
    expect(chargeGstRateBps({})).toBe(1800);
    expect(isSellerUnregistered({})).toBe(false);
  });

  it("unregistered charges 0%", () => {
    expect(chargeGstRateBps({ SELLER_GST_MODE: "unregistered" })).toBe(0);
    expect(isSellerUnregistered({ SELLER_GST_MODE: "unregistered" })).toBe(true);
  });

  it("the ORDER's stamped rate picks the document: 0% → receipt; 18% or unstamped → invoice path", () => {
    expect(isReceiptOrder({ gstRateBps: 0 })).toBe(true);
    expect(isReceiptOrder({ gstRateBps: 1800 })).toBe(false);
    expect(isReceiptOrder({ gstRateBps: null })).toBe(false);
  });
});
