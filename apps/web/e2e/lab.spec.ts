import { test, expect } from "@playwright/test";
test("live workload, failure, recovery, replay and export", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto("/");
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(page.getByText("Stream", { exact: true })).toBeVisible();
  await page.locator(".node-row").nth(1).click();
  await expect(page.locator(".nodeName")).toContainText("app-02");
  await btn("Experiments").click();
  await page.getByLabel("Total requests").fill("4000");
  await btn("Start experiment").last().click();
  await expect(btn("Emergency stop")).toBeVisible();
  await btn("Request log").click();
  await expect(page.locator(".events tbody tr").first()).toBeVisible();
  await btn("Chaos lab").click();
  await page.getByLabel("Application-level fault").selectOption("offline");
  await page.getByLabel("Duration · s").fill("3");
  await btn("Inject now").click();
  await expect(page.locator(".nodeName")).toContainText("Offline");
  await expect(page.locator(".nodeName")).toContainText("Online");
  await btn("Emergency stop").click();
  await expect(page.locator(".complete")).toContainText("stopped");
  await btn("History").click();
  await page.locator("summary").first().click();
  const download = page.waitForEvent("download");
  await btn("JSON").first().click();
  expect((await download).suggestedFilename()).toMatch(/.json$/);
  await btn("Replay").first().click();
  await expect(page.locator(".replaying")).toBeVisible();
  await page.getByTitle("Next", { exact: true }).click();
  await page.getByTitle("Play replay").click();
  await expect(page.locator(".drawing")).toBeVisible();
  expect(errors).toEqual([]);
});
test("deterministic race commits two sales for a single seat", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByTitle("Toggle sidebar").click();
  await page.getByRole("button", { name: "Race conditions" }).click();
  await page.getByText("Run deterministic race").click();
  await expect(page.locator(".run-strip")).toContainText("Oversold 1");
  await page.getByTitle("3D workspace").click();
  await expect(page.locator(".logs")).toContainText("Inconsistent result");
});
test("reconnect after a closed socket", async ({ page }) => {
  let connections = 0;
  let disconnect = async () => {};
  await page.routeWebSocket("**/ws/v1/metrics", (ws) => {
    connections++;
    const server = ws.connectToServer();
    disconnect = async () => {
      await ws.close({ code: 1012 });
      await server.close();
    };
  });
  await page.goto("/");
  await expect(page.getByText("Stream", { exact: true })).toBeVisible();
  await disconnect();
  await expect.poll(() => connections).toBeGreaterThan(1);
  await expect(page.getByText("Stream", { exact: true })).toBeVisible();
});
test("comparison report and input errors", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Experiments", exact: true }).click();
  await page.getByLabel("Total requests").fill("100001");
  await page.getByRole("button", { name: "Start experiment" }).last().click();
  await expect(page.locator(".notice[role=alert]")).toContainText("limits");
  await page.getByLabel("Total requests").fill("200");
  await page.getByRole("button", { name: "Comparison", exact: true }).click();
  await page.getByLabel("Comparison").selectOption("Naive vs atomic");
  await page.getByText("Run comparison").click();
  await expect(page.locator(".complete")).toContainText("running");
  await expect(page.locator(".complete")).toContainText("finished");
  await page.getByTitle("Toggle sidebar").click();
  await page.getByRole("button", { name: "Comparison", exact: true }).click();
  await expect(page.locator(".report")).toContainText("A · naive");
  await expect(page.locator(".report")).toContainText("B · atomic");
});
