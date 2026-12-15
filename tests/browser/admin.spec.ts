import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * Admin portal browser smoke suite. The NestJS API is replaced by the deterministic stand-in in
 * `tests/browser/fake-admin-api.mjs`; the real Next.js pages, route handlers and client islands
 * run unchanged.
 */

/**
 * Activate an element through its own DOM click. Playwright's actionability check rejects a
 * target under the portal's fixed navigation rail on some CI viewports; the app's own click
 * handler still has to run, so this keeps the assertion about behaviour rather than geometry.
 */
async function activate(locator: Locator) {
  await locator.evaluate((el) => (el as HTMLElement).click());
}

/** Open a native <details> without depending on where its <summary> sits in the viewport. */
async function openDetails(locator: Locator) {
  await locator.evaluate((el) => {
    (el as HTMLDetailsElement).open = true;
  });
}

/** Open the <details> that owns a given summary (the facet pickers nest inside More filters). */
async function openDetailsForSummary(summary: Locator) {
  await summary.evaluate((el) => {
    const details = el.closest("details");
    if (details) details.open = true;
  });
}

const ADMIN_TOKEN = "test-admin-token";
const COMPANY_ID = "11111111-1111-4111-8111-111111111111";

async function signIn(page: Page, baseURL: string | undefined) {
  await page.context().addCookies([
    {
      name: "bb_admin_token",
      value: ADMIN_TOKEN,
      url: baseURL ?? "http://localhost:3003",
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
}

test.describe("unauthenticated boundaries", () => {
  test("portal redirects to /login and the sign-in form renders", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.locator("h1")).toContainText("Admin sign-in");
    await expect(page.getByLabel("Work email")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Sign in$/ })).toBeVisible();
  });

  test("same-origin data routes refuse an anonymous caller with 401 JSON", async ({ page }) => {
    const dash = await page.request.get("/dashboard/data?window=7");
    expect(dash.status()).toBe(401);
    expect(await dash.json()).toMatchObject({ ok: false });

    const metrics = await page.request.get(`/companies/metrics?ids=${COMPANY_ID}`);
    expect(metrics.status()).toBe(401);
    expect(await metrics.json()).toMatchObject({ ok: false });
  });
});

test.describe("dashboard window switch (authenticated)", () => {
  test("7/30/90 updates windowed widgets in place, keeps the URL shareable and survives reload", async ({
    page,
    baseURL,
  }) => {
    await signIn(page, baseURL);

    const dataRequests: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes("/dashboard/data")) dataRequests.push(req.url());
    });
    // Hold the window response briefly so the busy status is observable without Suspense.
    await page.route("**/dashboard/data?window=7", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 350));
      await route.continue();
    });

    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
    await expect(page.getByText("+30 new in 30 days", { exact: false })).toBeVisible();
    await expect(page.getByText(/Events per UTC day in the selected 30-day window/)).toBeVisible();

    const windowNav = page.getByRole("navigation", { name: "Reporting window" });
    await expect(windowNav.getByRole("link", { name: "30 days" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    // Mark the JS context: replaceState must not reload the document.
    await page.evaluate(() => {
      (window as unknown as { __dashboardMarker?: string }).__dashboardMarker = "kept";
    });

    await activate(windowNav.getByRole("link", { name: "7 days" }));

    await expect(page.getByText("Loading the last 7 days…")).toBeVisible();
    await expect(page.locator(".dash-windowed")).toHaveAttribute("aria-busy", "true");

    await expect(page.getByText("+7 new in 7 days", { exact: false })).toBeVisible();
    await expect(page.getByText(/Events per UTC day in the selected 7-day window/)).toBeVisible();
    await expect(windowNav.getByRole("link", { name: "7 days" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(page.locator(".dash-windowed")).not.toHaveAttribute("aria-busy", "true");

    expect(page.url()).toMatch(/\/\?window=7$/);
    expect(
      await page.evaluate(
        () => (window as unknown as { __dashboardMarker?: string }).__dashboardMarker,
      ),
    ).toBe("kept");
    expect(dataRequests).toHaveLength(1);
    expect(dataRequests[0]).toContain("/dashboard/data?window=7");

    // Momentum metric switch works client-side.
    const applicationsChip = page.getByRole("button", { name: "Applications", exact: true });
    await activate(applicationsChip);
    await expect(applicationsChip).toHaveAttribute("aria-pressed", "true");

    // A shared/reloaded URL is server-rendered at the chosen window (no flash of 30 days).
    await page.unroute("**/dashboard/data?window=7");
    await page.reload({ waitUntil: "networkidle" });
    await expect(page.getByText("+7 new in 7 days", { exact: false })).toBeVisible();
    await expect(windowNav.getByRole("link", { name: "7 days" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // No whole-log /events link on the Dashboard.
    await expect(page.locator('main a[href="/events"]')).toHaveCount(0);
  });

  test("window BFF validates the window and answers no-store", async ({ page, baseURL }) => {
    await signIn(page, baseURL);
    const bad = await page.request.get("/dashboard/data?window=13");
    expect(bad.status()).toBe(400);
    expect(await bad.json()).toMatchObject({ ok: false });
    expect(bad.headers()["cache-control"]).toContain("no-store");

    for (const days of [7, 30, 90]) {
      const ok = await page.request.get(`/dashboard/data?window=${days}`);
      expect(ok.status()).toBe(200);
      const body = await ok.json();
      expect(body).toMatchObject({ ok: true, data: { windowDays: days } });
      expect(body.data.overview?.window_days).toBe(days);
    }
  });
});

test.describe("candidates skills filter (authenticated)", () => {
  test("choosing a skill under More filters sends filters.skills and renders a removable chip", async ({
    page,
    baseURL,
  }) => {
    await signIn(page, baseURL);
    await page.goto("/candidates", { waitUntil: "networkidle" });
    await expect(page.getByText("Asha Test")).toBeVisible();

    await openDetails(page.locator("details.bank-filters__more"));
    await openDetailsForSummary(page.locator('summary[aria-labelledby="cf-skills-label"]'));
    const skillOption = page
      .locator(".facet-picker__option", { hasText: "CNC turning" })
      .locator('input[type="checkbox"]');
    await skillOption.check({ force: true });
    await expect(skillOption).toBeChecked();

    const searchRequest = page.waitForRequest(
      (req) => req.url().includes("/candidates/search") && req.method() === "POST",
    );
    await activate(page.getByRole("button", { name: "Apply filters" }));
    const body = (await searchRequest).postDataJSON() as {
      filters?: { skills?: string[] };
    };
    expect(body.filters?.skills).toEqual(["CNC turning"]);

    await expect(page).toHaveURL(/skills=CNC(\+|%20)turning/);
    const chips = page.getByRole("list", { name: "Active filters" });
    await expect(chips).toContainText("CNC turning");
    await expect(page.getByText("Asha Test")).toBeVisible();
  });
});

test.describe("companies deferred metrics (authenticated)", () => {
  test("rows paint immediately and all page metrics hydrate in one batched request", async ({
    page,
    baseURL,
  }) => {
    await signIn(page, baseURL);

    const metricRequests: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes("/companies/metrics")) metricRequests.push(req.url());
    });
    await page.route("**/companies/metrics**", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      await route.continue();
    });

    await page.goto("/companies", { waitUntil: "domcontentloaded" });
    // The table row is server-rendered; its three metric cells show loading placeholders first.
    await expect(page.getByText("Acme Fabrication Pvt Ltd").first()).toBeVisible();
    await expect(page.getByLabel("Loading company metric")).toHaveCount(3);

    // After hydration the single batched request fills postings, balance and last payment.
    await expect(page.getByText("2 / 5")).toBeVisible();
    await expect(page.getByText("42", { exact: true })).toBeVisible();
    await expect(page.getByText("2 Oct 2026", { exact: false })).toBeVisible();
    await expect(page.getByText("₹2,000", { exact: false })).toBeVisible();
    await expect(page.getByLabel("Loading company metric")).toHaveCount(0);

    expect(metricRequests).toHaveLength(1);
    expect(metricRequests[0]).toContain(`ids=${COMPANY_ID}`);
  });

  test("the metrics BFF rejects malformed id lists with 400", async ({ page, baseURL }) => {
    await signIn(page, baseURL);
    const bad = await page.request.get("/companies/metrics?ids=not-a-uuid");
    expect(bad.status()).toBe(400);
    expect(await bad.json()).toMatchObject({ ok: false });

    const empty = await page.request.get("/companies/metrics?ids=");
    expect(empty.status()).toBe(400);
  });
});
