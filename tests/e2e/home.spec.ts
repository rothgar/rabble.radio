import { test, expect } from '@playwright/test';

test('home renders title and home sections', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/Rabble/);
  await expect(
    page.locator('[data-testid^="home-"]:not([data-testid="home-skeleton"])').first()
  ).toBeVisible();
});
