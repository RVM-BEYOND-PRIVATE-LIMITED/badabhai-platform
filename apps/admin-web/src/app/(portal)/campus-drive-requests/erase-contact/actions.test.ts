import { describe, it, expect, beforeEach, vi } from "vitest";
import { AdminForbiddenError, AdminRequestError } from "../../../../lib/admin-http";

/**
 * Every answer the campus-drive contact-erasure route documents (#3156).
 *
 * `changed: false` is not an error — it means the contact was already erased and nothing was
 * written, so a repeat is safe. The rest map to the rows in the reference: a bad id or reason
 * (the caller keeps what was typed), a role without `manage_companies`, a request that does not
 * exist, and a genuine fault.
 */

const mocks = vi.hoisted(() => ({ erase: vi.fn() }));

vi.mock("../../../../lib/campus-drive-contact", () => ({
  eraseCampusDriveContact: mocks.erase,
}));

const { eraseContactAction } = await import("./actions");

const ID = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const REASON = "The person named on this request asked us by letter to erase his details";

beforeEach(() => {
  mocks.erase.mockReset();
});

describe("a successful erasure", () => {
  it("reports changed: true and the request id", async () => {
    mocks.erase.mockResolvedValue({ campus_drive_request_id: ID, changed: true });
    await expect(eraseContactAction(ID, REASON)).resolves.toEqual({
      ok: true,
      changed: true,
      requestId: ID,
    });
  });

  it("changed: false is a success, not an error — the contact was already erased", async () => {
    mocks.erase.mockResolvedValue({ campus_drive_request_id: ID, changed: false });
    await expect(eraseContactAction(ID, REASON)).resolves.toEqual({
      ok: true,
      changed: false,
      requestId: ID,
    });
  });

  it("trims the reason and sends the id as typed", async () => {
    mocks.erase.mockResolvedValue({ campus_drive_request_id: ID, changed: true });
    await eraseContactAction(ID, `  ${REASON}  `);
    expect(mocks.erase).toHaveBeenCalledWith(ID, REASON);
  });
});

describe("refusals before any round trip", () => {
  it("refuses an id that is not a uuid", async () => {
    await expect(eraseContactAction("not-a-uuid", REASON)).resolves.toMatchObject({
      ok: false,
      code: "invalid_id",
    });
    expect(mocks.erase).not.toHaveBeenCalled();
  });

  it("refuses a reason shorter than 15 characters", async () => {
    await expect(eraseContactAction(ID, "too short")).resolves.toMatchObject({
      ok: false,
      code: "reason",
    });
    expect(mocks.erase).not.toHaveBeenCalled();
  });

  it("refuses a reason longer than 500 characters", async () => {
    await expect(eraseContactAction(ID, "x".repeat(501))).resolves.toMatchObject({
      ok: false,
      code: "reason",
    });
    expect(mocks.erase).not.toHaveBeenCalled();
  });
});

describe("the route's refusals", () => {
  it("a 400 states the reason rule, including the contact's name", async () => {
    mocks.erase.mockRejectedValue(new AdminRequestError(400, "reason_text contains the name"));
    const res = await eraseContactAction(ID, REASON);
    expect(res).toMatchObject({ ok: false, code: "reason" });
    if (!res.ok) {
      expect(res.message).toContain("15–500");
      expect(res.message).toContain("contact's name");
    }
  });

  it("a 403 says the role cannot do this", async () => {
    mocks.erase.mockRejectedValue(new AdminForbiddenError());
    await expect(eraseContactAction(ID, REASON)).resolves.toMatchObject({
      ok: false,
      code: "forbidden",
    });
  });

  it("a 404 says no drive request has that id", async () => {
    mocks.erase.mockRejectedValue(new AdminRequestError(404, "Not found"));
    await expect(eraseContactAction(ID, REASON)).resolves.toMatchObject({
      ok: false,
      code: "gone",
      message: "No drive request has that id.",
    });
  });

  it("an outage is a safe generic failure, never raw server text", async () => {
    mocks.erase.mockRejectedValue(new AdminRequestError(500, "postgres at 10.0.0.7 died"));
    const res = await eraseContactAction(ID, REASON);
    expect(res).toMatchObject({ ok: false, code: "error" });
    if (!res.ok) expect(res.message).not.toContain("10.0.0.7");
  });
});
