import { test, expect } from '@playwright/test';

/**
 * DESIGN.md §2.3 (a changed item list showed the previous list's media): on the "Inside a
 * dialog" demo page, one gallery reused for another set (`updateSlides()`, its "Next set"
 * button, while closed) opens at the same position on the new set's item, never on one kept
 * ready from the old set.
 */

const activeSrc = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const slide = [
      ...document.querySelectorAll<HTMLElement>('.shoji-outer.shoji-open .shoji-slide'),
    ].find((s) => /translateX\(calc\(0%/.test(s.style.transform));
    return slide?.querySelector('img.shoji-slide-img')?.getAttribute('src') ?? null;
  });

test('after the list changes, a slide opens on the item now at that position', async ({ page }) => {
  await page.goto('/pages/dialog.html');
  await page.locator('#open-dialog').click();

  for (let round = 0; round < 3; round++) {
    const thumb = page.locator('#host-dialog [data-index="1"]');
    const want = await thumb.locator('img').getAttribute('src');
    await thumb.click();
    await expect(page.locator('.shoji-outer.shoji-open')).toBeVisible();
    await expect.poll(() => activeSrc(page)).toBe(want);
    await page.keyboard.press('Escape');
    await expect(page.locator('.shoji-outer.shoji-open')).toHaveCount(0);
    await page.locator('#next-set').click(); // updateSlides() while closed
  }
});
