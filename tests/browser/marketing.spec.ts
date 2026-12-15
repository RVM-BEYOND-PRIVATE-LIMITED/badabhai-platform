import { expect, test } from "@playwright/test";

/**
 * Public marketing landing page — real browser checks for the refreshed design: content,
 * licensed photography, responsive layout, mobile menu keyboard behaviour, reduced motion, and
 * the absence of console/page errors.
 */
test.describe("marketing landing", () => {
  test("renders the refreshed hero, sections, photography and credits with no console errors", async ({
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

    // Hero photograph: above-the-fold, eager, preloaded, AVIF/WebP/JPEG sources with alt text.
    const hero = page.locator(".mkt-theatre__portrait img");
    await expect(hero).toBeVisible();
    await expect
      .poll(() => hero.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    await expect(hero).toHaveAttribute("loading", "eager");
    await expect(hero).toHaveAttribute("alt", /CNC machine operator/i);
    const heroPicture = page.locator(".mkt-theatre__portrait picture");
    await expect(heroPicture.locator('source[type="image/avif"]')).toHaveCount(1);
    await expect(heroPicture.locator('source[type="image/webp"]')).toHaveCount(1);
    await expect(page.locator('link[rel="preload"][as="image"]')).toHaveCount(1);
    await expect(page.locator('link[rel="icon"]')).toHaveCount(1);

    // Story photography: lazy-loaded below the fold, real bytes decoded, descriptive alt text.
    const storyImages = page.locator(".mkt-photo-band img");
    await expect(storyImages).toHaveCount(2);
    for (const img of await storyImages.all()) {
      await img.scrollIntoViewIfNeeded();
      await expect
        .poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth))
        .toBeGreaterThan(0);
      await expect(img).toHaveAttribute("loading", "lazy");
      await expect(img).toHaveAttribute("alt", /.{20,}/);
    }

    // Licence attribution is visible and links to the original sources.
    const credits = page.locator(".mkt-photo-credits");
    await expect(credits).toContainText("Shixart1985");
    await expect(credits).toContainText("CC BY 4.0");
    await expect(credits.locator('a[href*="commons.wikimedia.org"]')).toHaveCount(2);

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
