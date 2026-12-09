import { describe, expect, it } from "vitest";
import { footerEnvironmentLabel } from "./chrome-footer";

describe("footerEnvironmentLabel (#3179 P-32)", () => {
  it("names no environment on production", () => {
    expect(footerEnvironmentLabel("production")).toBeNull();
  });

  it.each(["development", "test", "staging"] as const)("names %s off production", (env) => {
    expect(footerEnvironmentLabel(env)).toBe(env);
  });
});
