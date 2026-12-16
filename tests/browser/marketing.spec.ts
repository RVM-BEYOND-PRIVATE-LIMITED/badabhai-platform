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

  test("keyboard focus draws a ring on the light-section buttons, not only the press edge", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    for (const name of ["Get the BadaBhai app", "Start hiring", "See full pricing"]) {
      const button = page.getByRole("link", { name, exact: true }).first();
      await button.scrollIntoViewIfNeeded();
      // Keyboard focus: focus the link before it, then Tab onto the button.
      await button.evaluate((el) => {
        const links = [...document.querySelectorAll<HTMLElement>("a[href], button")];
        links[links.indexOf(el) - 1]?.focus();
      });
      await page.keyboard.press("Tab");
      await expect(button).toBeFocused();
      // The ring is a 2px surface band and a 4px ring ahead of the press edge. box-shadow
      // transitions, so poll until it settles instead of reading a mid-transition value.
      await expect
        .poll(() => button.evaluate((el) => getComputedStyle(el).boxShadow), { message: name })
        .toMatch(/0px 0px 0px 2px, .*0px 0px 0px 4px/);
    }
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

  // UI revamp P5 — the hero's calls to action are the large button (40px for a mouse, 52px on a
  // touch screen: the --control-lg token), and a card that is not a link does not move on hover.
  test("the hero buttons are the large control height, and the trust cards hold still on hover", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    const lg = await page.evaluate(() =>
      Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--control-lg"),
      ),
    );
    expect([40, 52]).toContain(lg);
    for (const name of ["Post a job", "Get hired"]) {
      const box = await page
        .locator(".mkt-hero")
        .getByRole("link", { name, exact: true })
        .boundingBox();
      expect(Math.round(box!.height), name).toBe(lg);
    }
    // Centre the card so its scroll-driven reveal has finished: it then rests untransformed
    // (`none`, or the identity matrix the finished reveal holds).
    const card = page.locator(".mkt-trust-card").first();
    const resting = () =>
      card.evaluate((el) =>
        ["none", "matrix(1, 0, 0, 1, 0, 0)"].includes(getComputedStyle(el).transform),
      );
    await card.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect.poll(resting).toBe(true);
    const before = await card.boundingBox();
    await card.hover();
    // The old hover lift moved the card 2px up over 200ms: wait past it, then nothing moved.
    await page.waitForTimeout(300);
    expect(await resting()).toBe(true);
    expect((await card.boundingBox())!.y).toBe(before!.y);
  });

  // UI revamp P5b — /employers, /workers and /pricing on the home page's section shell: the
  // copy with its card beside it on a desktop (below it on a phone), and a price table whose
  // prices hold one line on a desktop and whose rows are small cards on a phone.
  test("the product pages put their card beside the copy on a desktop and below it on a phone", async ({
    page,
  }, testInfo) => {
    const desktop = testInfo.project.name === "marketing-desktop";
    for (const path of ["/employers", "/workers"]) {
      await page.goto(path, { waitUntil: "networkidle" });
      const head = (await page.locator(".mkt-page__head").boundingBox())!;
      const card = (await page.locator(".mkt-page__grid > .mkt-page-card").boundingBox())!;
      if (desktop) {
        expect(card.x, path).toBeGreaterThan(head.x + head.width);
        expect(Math.abs(card.y - head.y), path).toBeLessThan(8);
      } else {
        expect(card.y, path).toBeGreaterThanOrEqual(head.y + head.height);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `${path} scrolls sideways`,
      ).toBe(true);
    }
    await page.goto("/employers", { waitUntil: "networkidle" });
    const lg = await page.evaluate(() =>
      Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--control-lg"),
      ),
    );
    const login = (await page
      .getByRole("link", { name: "Company login — open the live hiring portal" })
      .boundingBox())!;
    // One line on a desktop; on a phone the label may wrap inside the button, never below lg.
    if (desktop) expect(Math.round(login.height)).toBe(lg);
    else expect(Math.round(login.height)).toBeGreaterThanOrEqual(lg);
  });

  test("the price table keeps each price on one line on a desktop and makes each row a card on a phone", async ({
    page,
  }, testInfo) => {
    const desktop = testInfo.project.name === "marketing-desktop";
    await page.goto("/pricing", { waitUntil: "networkidle" });
    const rows = page.locator(".mkt-price-table tbody tr");
    await expect(rows).toHaveCount(7);
    for (let i = 0; i < 7; i += 1) {
      const cells = rows.nth(i).locator("td");
      const item = (await cells.nth(0).boundingBox())!;
      const price = (await cells.nth(1).boundingBox())!;
      const details = (await cells.nth(2).boundingBox())!;
      // The item and its price start on the same line either way.
      expect(Math.abs(price.y - item.y), `row ${i}`).toBeLessThan(2);
      if (desktop) {
        expect(details.x, `row ${i}`).toBeGreaterThan(price.x);
        // Tabular figures that never wrap: the price text is one 24px line however tall the row
        // (a cell stretches to its row, so measure the text, not the cell).
        const priceText = await cells.nth(1).evaluate((td) => {
          const range = document.createRange();
          range.selectNodeContents(td);
          return range.getBoundingClientRect().height;
        });
        expect(priceText, `row ${i}`).toBeLessThan(30);
      } else {
        expect(details.y, `row ${i}`).toBeGreaterThanOrEqual(item.y + item.height - 1);
        expect(details.x, `row ${i}`).toBeLessThanOrEqual(item.x + 1);
      }
    }
    expect(
      await page.locator(".mkt-table-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth),
      "the price table scrolls sideways",
    ).toBe(true);
  });
});
