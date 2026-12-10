import { describe, expect, it } from "vitest";

import { assertGrantsConfirmed, SIGNUP_CREDITS_OPEN_FLAG } from "./grant-free-tier";

/**
 * DV-04 — `db:grant:free-tier --apply` writes no grant unless the operator confirms the sign-up
 * credits are open (`--signup-credits-open`): production closes them and the script cannot read
 * that switch.
 */
describe("assertGrantsConfirmed (DV-04)", () => {
  it("refuses an apply with grants pending and no confirmation, naming the flag", () => {
    expect(() => assertGrantsConfirmed({ apply: true, pending: 3, confirmed: false })).toThrow(
      `--${SIGNUP_CREDITS_OPEN_FLAG}`,
    );
  });

  it.each([
    ["a dry run", { apply: false, pending: 3, confirmed: false }],
    [
      "an apply with nothing pending (balance repair only)",
      { apply: true, pending: 0, confirmed: false },
    ],
    ["a confirmed apply", { apply: true, pending: 3, confirmed: true }],
  ])("allows %s", (_label, opts) => {
    expect(() => assertGrantsConfirmed(opts)).not.toThrow();
  });
});
