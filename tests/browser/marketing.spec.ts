import { expect, test } from "@playwright/test";

/**
 * Public marketing landing page — real browser checks for the refreshed design: content,
 * licensed photography, responsive layout, mobile menu keyboard behaviour, reduced motion, and
 * the absence of console/page errors.
 */
test.describe("marketing landing", () => {
  test("renders the refreshed hero, sections and original artwork with no console errors", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(String(err)));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    const failed: string[] = [];
    page.on("response", (res) => {
      if (res.status() >= 400) failed.push(`${res.status()} ${res.url()}`);
    });

    await page.goto("/", { waitUntil: "networkidle" });

    await expect(page.locator("h1")).toHaveText(
      "Skilled workers. Verified employers. Matched by AI.",
    );
    await expect(page.getByRole("heading", { name: "What BadaBhai does" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Bharosa by design" })).toBeVisible();
    await expect(page.getByText("Sahi kaam. Sahi banda.").first()).toBeAttached();

    // Hero artwork: original inline SVG, above the fold, with an accessible name.
    const heroArt = page.locator(".mkt-theatre__portrait svg");
    await expect(heroArt).toBeVisible();
    await expect(heroArt).toHaveAttribute("aria-label", /Original illustration/i);
    const heroBox = await heroArt.boundingBox();
    expect(heroBox?.width ?? 0).toBeGreaterThan(40);
    expect(heroBox?.height ?? 0).toBeGreaterThan(40);

    // Workshop band: original inline SVG illustrations, lazy-safe and visible on scroll.
    const storyArt = page.locator(".mkt-art-band svg");
    await expect(storyArt).toHaveCount(2);
    for (const art of await storyArt.all()) {
      await art.scrollIntoViewIfNeeded();
      await expect(art).toBeVisible();
      await expect(art).toHaveAttribute("aria-label", /Original illustration:.{20,}/);
    }
    await expect(page.locator("main img")).toHaveCount(0);
    await expect(page.locator('link[rel="preload"][as="image"]')).toHaveCount(0);
    await expect(page.locator('link[rel="icon"]')).toHaveCount(1);

    // No third-party photo credits remain on the page.
    const bodyText = await page.locator("main").innerText();
    expect(bodyText).not.toContain("Photography credits");
    expect(bodyText).not.toContain("CC BY");
    expect(bodyText).toContain("Original illustration: welding and metal fabrication.");

    // Typography never overflows horizontally at this viewport.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);

    expect(failed).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("respects prefers-reduced-motion: below-fold content is visible immediately", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/", { waitUntil: "networkidle" });
    const trustOpacity = await page
      .locator(".mkt-trust-card")
      .first()
      .evaluate((el) => getComputedStyle(el).opacity);
    expect(trustOpacity).toBe("1");
    // Scroll-driven reveals must not hide content under reduced motion.
    const storyOpacity = await page
      .locator(".mkt-story")
      .first()
      .evaluate((el) => getComputedStyle(el).opacity);
    expect(storyOpacity).toBe("1");
  });

  test("mobile menu opens, lists every primary link, closes on Escape and restores focus", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "marketing-mobile", "mobile-only interaction");
    await page.goto("/", { waitUntil: "networkidle" });

    const toggle = page.getByRole("button", { name: "Open menu" });
    await expect(toggle).toBeVisible();
    await expect(page.locator("#mkt-mobile-menu")).toBeHidden();

    await toggle.click();
    const closeButton = page.getByRole("button", { name: "Close menu" });
    await expect(closeButton).toBeVisible();
    const sheet = page.locator("#mkt-mobile-menu");
    await expect(sheet).toBeVisible();
    await expect(sheet.locator("a")).toHaveCount(5);
    await expect(sheet).toContainText("Company login");

    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(page.getByRole("button", { name: "Open menu" })).toBeFocused();
  });

  test("desktop header shows inline primary nav and the hero copy is not clipped", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "marketing-desktop", "desktop-only layout");
    await page.goto("/", { waitUntil: "networkidle" });
    const nav = page.locator(".mkt-nav");
    await expect(nav).toBeVisible();
    for (const label of ["For workers", "For employers", "Pricing", "Contact", "Company login"]) {
      await expect(nav.getByRole("link", { name: label })).toBeVisible();
    }
    // The desktop hero is split into copy + product theatre side-by-side.
    const copy = await page.locator(".mkt-hero__copy").boundingBox();
    const stage = await page.locator(".mkt-hero__stage").boundingBox();
    expect(copy).not.toBeNull();
    expect(stage).not.toBeNull();
    expect(stage!.x).toBeGreaterThan(copy!.x + 200);
  });
});
