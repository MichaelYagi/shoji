import { test, expect } from '@playwright/test';

/**
 * DESIGN.md §2.9 (`container`) and §4.3 ("Embed fallback"), on the "Inside a
 * dialog" demo page: a gallery opened from inside the host's own modal
 * `<dialog>` is visible and usable (a modal dialog makes everything outside
 * it inert, and sits above every z-index), Escape closes only the lightbox,
 * and a YouTube video that can't play embedded shows a link to it instead
 * of an endless spinner.
 */

test.beforeEach(async ({ page }) => {
  await page.goto('/pages/dialog.html');
  await page.locator('#open-dialog').click();
  await expect(page.locator('#host-dialog')).toBeVisible();
});

test('opens inside the host dialog, on top of it, and its controls work (not inert)', async ({
  page,
}) => {
  await page.locator('#host-dialog [data-shoji-id="one"]').click();
  const lightbox = page.locator('#host-dialog .shoji-outer.shoji-open');
  await expect(lightbox).toBeVisible();
  await expect(page.locator('.shoji-counter')).toContainText('1');

  await page.locator('.shoji-nav-next').click();
  await expect(page.locator('.shoji-counter')).toContainText('2');

  // what's actually under the middle of the screen is the lightbox, not the host dialog
  const onTop = await page.evaluate(() => {
    const el = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
    return !!el?.closest('.shoji-outer');
  });
  expect(onTop).toBe(true);
});

test('Escape closes the lightbox only; the host dialog stays open', async ({ page }) => {
  await page.locator('#host-dialog [data-shoji-id="two"]').click();
  await expect(page.locator('#host-dialog .shoji-outer.shoji-open')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.shoji-outer.shoji-open')).toHaveCount(0);
  await expect(page.locator('#host-dialog')).toBeVisible();
});

test("the host dialog's own scrollbar is put away while the lightbox is open, and back after", async ({
  page,
}) => {
  const dialog = page.locator('#host-dialog');
  const before = await dialog.evaluate((el) => getComputedStyle(el).overflowY);
  await page.locator('#host-dialog [data-shoji-id="one"]').click();
  await expect(page.locator('#host-dialog .shoji-outer.shoji-open')).toBeVisible();
  await expect(dialog).toHaveCSS('overflow-y', 'hidden');
  await page.keyboard.press('Escape');
  await expect(page.locator('.shoji-outer.shoji-open')).toHaveCount(0);
  await expect(dialog).toHaveCSS('overflow-y', before);
});

test('a YouTube video that cannot play embedded shows a link to it, not an endless spinner', async ({
  page,
}) => {
  await page.locator('#host-dialog [data-shoji-id="yt-unavailable"]').click();
  const fallback = page.locator('.shoji-video-fallback');
  // Real network (YouTube's own player reporting the error), same as
  // video.spec.ts: soft in CI, hard locally.
  const shown = await fallback
    .waitFor({ state: 'visible', timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  if (process.env.CI) test.skip(!shown, "YouTube's player never reported back on this CI runner");
  expect(shown).toBe(true);
  const link = fallback.locator('a');
  await expect(link).toHaveText('Watch on YouTube');
  await expect(link).toHaveAttribute('href', 'https://www.youtube.com/watch?v=xxxxxxxxxxx');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(page.locator('.shoji-slide-spinner')).toHaveCount(0);
});
