import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("scrubbing preserves run totals and exported frames", async ({
  page,
  request,
}) => {
  const created = await request.post("/api/v1/experiments", {
    data: {
      Name: "Concert ticket rush",
      Stock: 200,
      Total: 500,
      Rate: 100,
      Users: 8,
      Seconds: 10,
      Cache: true,
      Reads: 70,
      Fault: "offline",
      FaultAt: 1,
      FaultFor: 2,
    },
  });
  expect(created.ok()).toBeTruthy();
  const { ID } = await created.json();
  const url = "/api/v1/experiments/" + ID;
  expect((await request.post(url + "/start")).ok()).toBeTruthy();
  await expect
    .poll(async () => (await (await request.get(url)).json()).State)
    .toBe("finished");
  await page.goto("/");
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await btn("History").click();
  const item = page
    .locator("article > details")
    .filter({ hasText: ID })
    .first();
  await item.locator(":scope > summary").click();
  await item.getByRole("button", { name: "Replay", exact: true }).click();
  const slider = page.getByLabel("Timeline", { exact: true });
  await slider.fill("1");
  await slider.fill("0");
  await expect(page.locator(".run-strip")).not.toContainText("500 requests");
  await page.getByTitle("Switch canvas theme").click();
  await expect(page.locator(".desk")).toHaveClass(/paper/);
  await btn("Performance").click();
  await expect(page.locator(".run-strip")).toContainText("500 requests");
  const download = page.waitForEvent("download");
  await btn("Export").click();
  const file = await download;
  const result = JSON.parse(await readFile(await file.path(), "utf8"));
  expect(result.ID).toBe(ID);
  expect(result.Completed).toBe(500);
  expect(result.frames.length).toBeGreaterThan(2);
  expect(result.frames.at(-1).Completed).toBe(500);
  await btn("Request log").click();
  await expect(slider).toHaveValue("0");
  await btn("Topology").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".machine[aria-label=app-02]").click();
  await btn("Inspect app-02").click();
  await expect(page.locator(".nodeName")).toContainText("app-02");
  expect(
    await page.evaluate(() => document.body.scrollWidth),
  ).toBeLessThanOrEqual(390);
});
