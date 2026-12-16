import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * #3241 — on 16 Dec a Campus sign-in crashed the whole page ("Application error: a client-side
 * exception") after the authenticator code. The likely cause: a deploy landed between loading the page and
 * submitting it: Next.js rebuilds Server Action ids on every build, so the old page's action call
 * was REJECTED, and an uncaught rejection inside a transition reaches the root error boundary.
 *
 * Every Server Action these Campus screens call must therefore end in `.catch(...)`, turning a
 * rejection into a normal "start again / reload" state.
 */
const ROOT = join(__dirname, "..", "..", "..", "..");
const SCREENS: Record<string, string[]> = {
  "app/auth/campus/finish/campus-finish.tsx": ["finishCampusAction", "verifyCampusMfaAction"],
  "app/(portal)/account/campus-link-panel.tsx": ["startCampusLinkAction", "unlinkCampusAction"],
};

describe("Campus SSO screens never crash on a rejected Server Action", () => {
  for (const [file, actions] of Object.entries(SCREENS)) {
    const src = readFileSync(join(ROOT, file), "utf8");
    for (const action of actions) {
      it(`${file}: ${action}(...) is followed by .catch`, () => {
        const calls = [...src.matchAll(new RegExp(`${action}\\(([^()]|\\([^()]*\\))*\\)\\s*\\.catch\\(`, "g"))];
        const all = [...src.matchAll(new RegExp(`\\b${action}\\(`, "g"))];
        expect(all.length).toBeGreaterThan(0);
        expect(calls.length).toBe(all.length);
      });
    }
  }
});
