import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
test("viewport audit", async ({ page, request }) => {
  test.setTimeout(160000);
  const out = "../../.tools/views";
  mkdirSync(out, { recursive: true });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  const created = await request.post("/api/v1/experiments", {
    data: {
      Name: "Concert ticket rush",
      Total: 16000,
      Seconds: 120,
      Stock: 2500,
      Cache: true,
      Reads: 70,
      Rate: 130,
      Method: "queue",
    },
  });
  expect(created.ok()).toBeTruthy();
  const { ID } = await created.json();
  const path = "/api/v1/experiments/" + ID;
  expect((await request.post(path + "/start")).ok()).toBeTruthy();
  try {
    for (const [width, height] of [
      [1440, 900],
      [1920, 1080],
      [1366, 768],
      [1280, 720],
      [1024, 768],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto("/");
      await expect(page.locator(".drawing")).toBeVisible();
      await expect(page.locator(".drawing .machine")).toHaveCount(10);
      await page.getByTitle("3D workspace").click();
      await expect(page.locator(".map")).toBeVisible();
      await expect(page.locator(".scene button").first()).toBeVisible();
      await page.waitForTimeout(2300);
      const audit = await page.evaluate(() => {
        const labels = Array.from(
          document.querySelectorAll(".scene button"),
        ).map((n) => n.getBoundingClientRect());
        return {
          fps: document.querySelector(".mapbar small")?.textContent,
          overlap: labels.some((label, index) =>
            labels
              .slice(index + 1)
              .some(
                (b) =>
                  Math.min(label.right, b.right) - Math.max(label.left, b.left) > 1 &&
                  Math.min(label.bottom, b.bottom) - Math.max(label.top, b.top) > 1,
              ),
          ),
          overflow: document.body.scrollWidth > innerWidth,
          webgl: !!document.querySelector(".scene canvas"),
        };
      });
      console.log(width, audit);
      await page.screenshot({ path: out + "/" + width + ".png" });
      expect.soft(audit.overlap).toBeFalsy();
      expect.soft(audit.overflow).toBeFalsy();
    }
  } finally {
    await request.post(path + "/stop");
  }
  expect(errors).toEqual([]);
});
