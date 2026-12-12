import { test, expect } from "@playwright/test";
test("switch renderer, focus, freeze and restore the live topology", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByTitle("3D workspace").click();
  await expect(page.locator(".scene .label").first()).toBeVisible();
  await page.locator(".scene .label").filter({ hasText: "Gateway" }).click();
  await expect(page.locator(".identity strong")).toHaveText("Gateway");
  await page.getByTitle("Focus selection").click();
  await page.getByTitle("Pause visualization").click();
  await expect(page.locator(".map footer")).toContainText("Paused");
  await page.getByTitle("Resume visualization").click();
  await page.getByTitle("Reset camera").click();
  await page.getByTitle("Toggle 2D / 3D").click();
  await page.locator(".plan button").filter({ hasText: "PostgreSQL" }).click();
  await expect(page.locator(".identity strong")).toHaveText("PostgreSQL");
  await page.getByTitle("Switch theme").click();
  await expect(page.locator(".shell")).toHaveClass(/light/);
  await page.getByTitle("Presentation mode").click();
  await expect(page.locator("nav")).toBeHidden();
  await page.getByTitle("Presentation mode").click();
  await expect(page.locator("nav")).toBeVisible();
});
test("mobile labels stay tappable and the service selection follows the map", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByTitle("3D workspace").click();
  await expect(page.locator("nav")).toBeHidden();
  await page.locator(".plan button").filter({ hasText: "Redis" }).click();
  await expect(page.locator(".identity strong")).toHaveText("Redis");
  await page
    .getByRole("button", { name: "Inspect Redis", exact: true })
    .click();
  await expect(page.locator(".identity strong")).toBeInViewport();
  await page.locator(".section-title .jump").click();
  await expect(page.locator(".mapbar")).toBeInViewport();
  await page.getByTitle("Toggle sidebar").click();
  await page.getByRole("button", { name: "Experiments", exact: true }).click();
  await expect(page.locator("nav")).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "Experiments", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Use Redis for reads").check();
  await expect(page.getByLabel("Use Redis for reads")).toBeChecked();
  await page.getByLabel("Load balancer").selectOption("weighted");
  await expect(page.getByLabel("App 2 weight")).toBeVisible();
  expect(
    await page
      .locator("article")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
});
