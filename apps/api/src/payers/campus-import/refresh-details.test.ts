import { describe, expect, it } from "vitest";
import type { CampusCompany } from "./bundle.schema";
import { cleanGstin } from "./import-companies";
import {
  BADABHAI_EDIT_KEYS,
  campusDetailsOf,
  decideRefresh,
  type CampusDetails,
  type CurrentDetails,
} from "./refresh-details";

/** #3272 — the refresh rule, pure: refresh a field only where BadaBhai left it alone. */

const hash = (g: string) => `h:${g}`;
const GSTIN = "27AAAAA1234A1Z5";
const current: CurrentDetails = {
  name: "Sharma Precision Works",
  contactPerson: "R. Sharma",
  cities: ["Pune"],
  gstinHash: hash(GSTIN),
};
const campus: CampusDetails = {
  name: "Sharma Precision Works Pvt Ltd",
  contactPerson: "Anita Sharma",
  city: "Chakan",
  gstin: "27BBBBB1234B1Z5",
};

describe("decideRefresh", () => {
  it("refreshes every field nobody changed on BadaBhai", () => {
    expect(decideRefresh(current, campus, new Set(), hash)).toEqual({
      name: "refresh",
      contact_person: "refresh",
      city: "refresh",
      gstin: "refresh",
    });
  });

  it("keeps a field a company or an admin changed, by any of its edit keys", () => {
    for (const [field, keys] of Object.entries(BADABHAI_EDIT_KEYS)) {
      for (const key of keys) {
        const out = decideRefresh(current, campus, new Set([key]), hash);
        expect(out[field as keyof typeof out]).toBe("kept_badabhai_edit");
      }
    }
    // The registration form names hq_city, hiring_locations, contact_person and phone at once.
    const registered = decideRefresh(
      current,
      campus,
      new Set(["phone", "contact_person", "hq_city", "hq_state", "hiring_locations"]),
      hash,
    );
    expect(registered).toEqual({
      name: "refresh",
      contact_person: "kept_badabhai_edit",
      city: "kept_badabhai_edit",
      gstin: "refresh",
    });
  });

  it("an unrelated edit (phone, email, website) keeps nothing back", () => {
    const out = decideRefresh(current, campus, new Set(["phone", "email", "website", "address"]), hash);
    expect(Object.values(out).every((d) => d === "refresh")).toBe(true);
  });

  it("an empty Campus value never clears, and an equal one is a no-op", () => {
    const empty: CampusDetails = { name: null, contactPerson: null, city: null, gstin: null };
    expect(Object.values(decideRefresh(current, empty, new Set(), hash))).toEqual([
      "no_campus_value",
      "no_campus_value",
      "no_campus_value",
      "no_campus_value",
    ]);
    const same: CampusDetails = { name: current.name, contactPerson: current.contactPerson, city: "Pune", gstin: GSTIN };
    expect(Object.values(decideRefresh(current, same, new Set(), hash))).toEqual(["same", "same", "same", "same"]);
  });

  it("a city list the company widened is never replaced by one Campus city", () => {
    // Widening is an edit (hiring_locations), but a stored two-city list is not "the same" either.
    const two = { ...current, cities: ["Pune", "Chakan"] };
    expect(decideRefresh(two, { ...campus, city: "Pune" }, new Set(["hiring_locations"]), hash).city).toBe(
      "kept_badabhai_edit",
    );
  });
});

describe("campusDetailsOf", () => {
  it("trims, drops blanks, and passes the GSTIN through the import's own cleaner", () => {
    const company = {
      name: "  Acme Tools  ",
      contact: { name: "   ", email: null, phone: null },
      profile: { city: " Nashik " },
      gst: { gstin: "27bbbbb 1234b1z5" },
    } as unknown as CampusCompany;
    expect(campusDetailsOf(company, cleanGstin)).toEqual({
      name: "Acme Tools",
      contactPerson: null,
      city: "Nashik",
      gstin: "27BBBBB1234B1Z5",
    });
    const noGst = { ...company, gst: null } as unknown as CampusCompany;
    expect(campusDetailsOf(noGst, cleanGstin).gstin).toBeNull();
    const badGst = { ...company, gst: { gstin: "not-a-gstin" } } as unknown as CampusCompany;
    expect(campusDetailsOf(badGst, cleanGstin).gstin).toBeNull();
  });
});
