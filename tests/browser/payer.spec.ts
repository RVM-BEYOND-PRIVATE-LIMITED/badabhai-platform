import { expect, test, type Page } from "@playwright/test";

/**
 * Company portal (payer-web) browser smoke suite (UI revamp P4). The NestJS API is replaced by the
 * deterministic stand-in in `tests/browser/fake-payer-api.mjs` — a company owner with made-up
 * postings, credits and unlocks; the real Next.js pages run unchanged. A browser is signed in by
 * the `bb_payer_token` cookie, which payer-web forwards to the API as a bearer token.
 */
const PAYER_TOKEN = "test-payer-token";

async function signIn(page: Page, baseURL: string | undefined) {
  await page.context().addCookies([
    {
      name: "bb_payer_token",
      value: PAYER_TOKEN,
      url: baseURL ?? "http://localhost:3002",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

test.describe("company portal: signed out", () => {
  test("a portal page sends a visitor with no session to sign in", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe("company portal: signed in (fake API)", () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await signIn(page, baseURL);
  });

  test("the dashboard renders for a company owner, balance in the top bar", async ({ page }) => {
    await page.goto("/dashboard", { waitUntil: "networkidle" });
    await expect(page.locator(".pshell__pagetitle-text")).toHaveText("Dashboard");
    await expect(page.getByText("42", { exact: true }).first()).toBeVisible();
  });

  test("on a desktop the postings are compact rows, each row's buttons beside its role", async ({
    page,
  }) => {
    await page.goto("/postings", { waitUntil: "networkidle" });
    const rows = page.locator(".postings-list > .posting-card");
    await expect(rows).toHaveCount(6);
    // A card was ~200px with its buttons under a divider; a row at 1440 is one band.
    const first = await rows.first().boundingBox();
    expect(first!.height).toBeLessThan(100);
    const pause = rows.first().getByRole("button", { name: "Pause" });
    const button = await pause.boundingBox();
    expect(button!.y).toBeGreaterThan(first!.y);
    expect(button!.y + button!.height).toBeLessThan(first!.y + first!.height);
  });

  // UI revamp P4b — an applicant (per posting, and in the Applied inbox) is a compact row on a
  // desktop: a stacked card was 340-460px with the unlock band under everything.
  for (const [where, path] of [
    ["on a posting", "/postings/33333333-3333-4333-8333-333333333301/applicants"],
    ["in the Applied inbox", "/candidates/applied"],
  ] as const) {
    test(`on a desktop applicants ${where} are compact rows, the unlock band in a column on the right`, async ({
      page,
    }) => {
      await page.goto(path, { waitUntil: "networkidle" });
      const card = page.locator(".applicant").first();
      await expect(card).toBeVisible();
      const box = (await card.boundingBox())!;
      expect(box.height).toBeLessThan(260);
      const head = (await card.locator(".applicant__head").boundingBox())!;
      const band = (await card.locator(".applicant__contact").boundingBox())!;
      expect(band.x).toBeGreaterThanOrEqual(head.x + head.width);
      expect(band.y).toBeLessThanOrEqual(head.y);
    });
  }

  // UI revamp P4c — /account on a desktop: "Edit details" in the company panel's head, and the
  // company facts two pairs to a line (GSTIN sits beside Verification, not under it).
  test("on a desktop the account's company details are two columns, Edit in the panel head", async ({
    page,
  }) => {
    await page.goto("/account", { waitUntil: "networkidle" });
    const panel = page.locator("#company-profile");
    await expect(
      panel.locator(".panel__head").getByRole("button", { name: "Edit details" }),
    ).toBeVisible();
    const first = (await panel.getByText("Verification", { exact: true }).boundingBox())!;
    const second = (await panel.getByText("GSTIN", { exact: true }).boundingBox())!;
    expect(Math.abs(second.y - first.y)).toBeLessThan(8);
    expect(second.x).toBeGreaterThan(first.x + 300);
  });
});
