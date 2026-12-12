import { expect, test } from "@playwright/test";
import type { Frame } from "../app/model";

test("queue pressure scales real consumers and records process usage", async ({
  page,
  request,
}) => {
  const metrics = async () => await (await request.get("/metrics")).text();
  const connected = async () =>
    Number((await metrics()).match(/racelab_consumers_connected (\d+)/)?.[1]);
  await expect.poll(connected).toBeGreaterThan(0);
  const created = await request.post("/api/v1/experiments", {
    data: {
      Name: "Worker scaling",
      Method: "queue",
      Stock: 40,
      Users: 8,
      Rate: 100,
      Total: 350,
      Seconds: 20,
      Fault: "pause",
      FaultAt: 0,
      FaultFor: 5,
    },
  });
  expect(created.ok()).toBeTruthy();
  const { ID } = await created.json();
  const path = "/api/v1/experiments/" + ID;
  expect((await request.post(path + "/start")).ok()).toBeTruthy();
  await page.goto("/");
  const data = async (): Promise<Frame> => (await request.get(path)).json();
  try {
    await expect
      .poll(async () => (await data()).Workers?.Connected ?? 0)
      .toBeGreaterThan(3);
    await expect
      .poll(async () => (await data()).State, { timeout: 45000 })
      .toBe("finished");
    const f = await data();
    expect(f.Accepted).toBe(350);
    expect(f.Pending).toBe(0);
    expect(f.Processed).toBe(350);
    expect(f.Confirmed).toBe(40);
    expect(f.Oversold).toBe(0);
    for (const usage of [
      f.Gateway,
      f.Workers?.Usage,
      ...f.Nodes.map((n) => n.Usage),
    ]) {
      expect(usage?.CPUPercent).toBeGreaterThanOrEqual(0);
      expect(usage?.RSSBytes).toBeGreaterThan(0);
    }
    const frames: Frame[] = await (await request.get(path + "/replay")).json();
    expect(
      frames.some((r) => r.Pending > 0 && (r.Workers?.Connected ?? 0) > 3),
    ).toBeTruthy();
    await page.locator('.machine[aria-label="Workers"]').click();
    await expect(page.locator(".inspect .counting")).toContainText("Connected");
    await expect(page.locator(".inspect .resources")).toContainText("MiB");
    await page.locator('.machine[aria-label="app-01"]').click();
    await expect(page.locator(".inspect .resources")).toContainText("MiB");
    await expect.poll(connected, { timeout: 20000 }).toBe(3);
  } finally {
    if (["running", "draining"].includes((await data()).State)) {
      await request.post(path + "/stop");
    }
  }
});
