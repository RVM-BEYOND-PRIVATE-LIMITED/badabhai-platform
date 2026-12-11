/**
 * #3178 (P-19) — the billing-details copy, kept OUT of the `"use server"` action module so plain
 * constants are legal, and shared by the action, the form, the page and the tests.
 *
 * Each refusal names its own field and what to do; none ever echoes the value typed.
 */

/**
 * The billing section's anchor (the Credits page shows it just above the packs, where the company
 * pays). Here, not in the client form module: a server page cannot read a plain value exported by
 * a `"use client"` file.
 */
export const BILLING_DETAILS_ANCHOR = "billing-details";

export const BILLING_DETAILS_COPY = {
  state: "Choose your GST state or UT.",
  gstinFormat: "Enter a valid 15-character GSTIN, or leave it blank.",
  gstinCheck: "This GSTIN is not valid. Check it for a typo.",
  gstinState: "The GSTIN's first two digits must match the state you chose.",
  legalName: "Enter the legal name, as on your GST certificate.",
  address: "Enter the billing address.",
  /** The banner beside per-field messages: the fields say what is wrong. */
  checkFields: "Check the details marked below.",
  /** Network, server or any other failure that names no field. */
  saveFailed: "Could not save the billing details. Please retry.",
  saved: "Billing details saved.",
  /** The form was filled in from the company profile; nothing is saved until Save. */
  prefilled: "Filled in from your company profile. Check the details, then save.",
  readFailedTitle: "Billing details unavailable",
  readFailedBody:
    "We couldn't load your billing details right now. Nothing has changed. Please retry.",
} as const;
