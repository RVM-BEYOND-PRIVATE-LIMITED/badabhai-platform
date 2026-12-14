import { afterEach, describe, expect, it } from "vitest";
import { isWellFormedJobId, jobIntentUrl, jobLandingUrl } from "./job-landing";

const JOB = "11111111-1111-4111-8111-111111111111";

afterEach(() => {
  delete process.env.NEXT_PUBLIC_WORKER_APP_ID;
});

describe("job-landing — the public /j/<id> link (#3196)", () => {
  it("accepts a UUID posting id and rejects anything that is not one", () => {
    expect(isWellFormedJobId(JOB)).toBe(true);
    expect(isWellFormedJobId(JOB.toUpperCase())).toBe(true);
    for (const bad of ["", "not-a-job", "1", "1111", `${JOB}/x`, "  "]) {
      expect(isWellFormedJobId(bad), bad).toBe(false);
    }
  });

  it("builds the canonical Campus link", () => {
    expect(jobLandingUrl(JOB)).toBe(`https://payer.badabhai.ai/j/${JOB}`);
  });

  it("opens the app at /j/<id>, with a percent-encoded Play Store fallback", () => {
    const intent = jobIntentUrl(JOB);
    expect(intent.startsWith(`intent://j/${JOB}#Intent;scheme=badabhai;`)).toBe(true);
    expect(intent).toContain("package=com.badabhai.workerapp");
    expect(intent).toContain("S.browser_fallback_url=https%3A%2F%2Fplay.google.com");
    expect(intent.endsWith(";end")).toBe(true);
    // A raw `&` would terminate the intent's own parameter list.
    expect(intent).not.toMatch(/browser_fallback_url=https:\/\/play/);
  });

  it("uses the CONFIGURED app id, never a hardcoded one", () => {
    process.env.NEXT_PUBLIC_WORKER_APP_ID = "com.badabhai.workerapp.internal";
    expect(jobIntentUrl(JOB)).toContain("package=com.badabhai.workerapp.internal");
  });
});
