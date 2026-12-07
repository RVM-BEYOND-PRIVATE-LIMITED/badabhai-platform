import { describe, it, expect, beforeEach, vi } from "vitest";
import { AdminForbiddenError, AdminRequestError } from "../../../../lib/admin-http";

/**
 * Every answer the replay route documents (#3155), turned into the row's own outcome copy.
 *
 * The route's reference names six things an operator can meet — `replayed`,
 * `already_replayed`, `signal_not_dead`, `signal_superseded`, a 404 (gone, or the switch is
 * off) and a 403 — plus the reason rule's 400. Each must survive as its own answer: collapsing
 * a harmless repeat into a failure, or a newer-signal conflict into "try again", teaches the
 * operator to click the one control that cannot work.
 */

const mocks = vi.hoisted(() => ({ replay: vi.fn() }));

vi.mock("../../../../lib/outbound-signals", () => ({
  replayOutboundSignal: mocks.replay,
}));

const { replaySignalAction } = await import("./actions");

const ID = "aa000000-0001-4a00-8000-000000000001";
const REASON = "RVM was unreachable that day and can take it now";

beforeEach(() => {
  mocks.replay.mockReset();
});

describe("a replay that went through", () => {
  it("returns `replayed`", async () => {
    mocks.replay.mockResolvedValue({ outcome: "replayed", signal: {} });
    await expect(replaySignalAction(ID, REASON)).resolves.toEqual({
      ok: true,
      outcome: "replayed",
    });
  });

  it("returns `already_replayed` — a repeat is harmless, not a failure", async () => {
    mocks.replay.mockResolvedValue({ outcome: "already_replayed", signal: {} });
    await expect(replaySignalAction(ID, REASON)).resolves.toEqual({
      ok: true,
      outcome: "already_replayed",
    });
  });

  it("trims the reason and sends the signal id unchanged", async () => {
    mocks.replay.mockResolvedValue({ outcome: "replayed", signal: {} });
    await replaySignalAction(ID, `  ${REASON}  `);
    expect(mocks.replay).toHaveBeenCalledWith(ID, REASON);
  });
});

describe("the documented conflicts", () => {
  it("`signal_not_dead` says it is no longer failed", async () => {
    mocks.replay.mockRejectedValue(
      new AdminRequestError(409, "Only a dead signal can be replayed", {
        reason: "signal_not_dead",
      }),
    );
    await expect(replaySignalAction(ID, REASON)).resolves.toEqual({
      ok: false,
      code: "not_dead",
      message: "This signal is no longer failed.",
    });
  });

  it("`signal_superseded` names the newer signal", async () => {
    mocks.replay.mockRejectedValue(
      new AdminRequestError(409, "A later signal exists", { reason: "signal_superseded" }),
    );
    await expect(replaySignalAction(ID, REASON)).resolves.toEqual({
      ok: false,
      code: "superseded",
      message: "A newer signal for this mark exists, so this one can't be sent again.",
    });
  });

  it("an unfamiliar 409 falls through to the catalogue's conflict copy", async () => {
    mocks.replay.mockRejectedValue(new AdminRequestError(409, "Conflict"));
    const res = await replaySignalAction(ID, REASON);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("error");
  });
});

describe("the other refusals", () => {
  it("a 404 means the signal is gone or the feature is off", async () => {
    mocks.replay.mockRejectedValue(new AdminRequestError(404, "Not found"));
    await expect(replaySignalAction(ID, REASON)).resolves.toEqual({
      ok: false,
      code: "gone",
      message: "This signal no longer exists, or the feature is off.",
    });
  });

  it("a 403 says the role lost the capability", async () => {
    mocks.replay.mockRejectedValue(new AdminForbiddenError());
    const res = await replaySignalAction(ID, REASON);
    expect(res).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("a 400 is the reason rule, and keeps the typed text at the caller", async () => {
    mocks.replay.mockRejectedValue(new AdminRequestError(400, "reason_text has a phone"));
    const res = await replaySignalAction(ID, REASON);
    expect(res).toMatchObject({ ok: false, code: "reason" });
    if (!res.ok) expect(res.message).toContain("no phone, email or other ID");
  });

  it("refuses a reason shorter than 15 characters before any round trip", async () => {
    await expect(replaySignalAction(ID, "too short")).resolves.toMatchObject({
      ok: false,
      code: "reason",
    });
    expect(mocks.replay).not.toHaveBeenCalled();
  });

  it("refuses a reason longer than 500 characters before any round trip", async () => {
    await expect(replaySignalAction(ID, "x".repeat(501))).resolves.toMatchObject({
      ok: false,
      code: "reason",
    });
    expect(mocks.replay).not.toHaveBeenCalled();
  });

  it("an outage is a safe generic failure, never raw server text", async () => {
    mocks.replay.mockRejectedValue(new AdminRequestError(500, "upstream at 10.0.0.7 died"));
    const res = await replaySignalAction(ID, REASON);
    expect(res).toMatchObject({ ok: false, code: "error" });
    if (!res.ok) expect(res.message).not.toContain("10.0.0.7");
  });
});
