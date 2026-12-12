import { chromium } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
const dir = "../../docs/demo";
await mkdir(dir, { recursive: true });
const browser = await chromium.launch({
  args: ["--enable-unsafe-swiftshader"],
});
const ctx = await browser.newContext({
  viewport: { width: 1440, height: 810 },
  recordVideo: {
    dir: "../../.tools/video",
    size: { width: 1440, height: 810 },
  },
});
const p = await ctx.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
p.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
try {
  await p.goto("http://127.0.0.1:8080");
  await p.getByTitle("3D workspace").click();
  await p.getByTitle("Presentation mode").click();
  await p.locator(".scene .label").first().waitFor();
  await p.getByText("Run demo", { exact: true }).click();
  await p.getByText("Emergency stop").waitFor();
  const start = Date.now();
  const samples = [];
  for (let i = 1; i <= 60; i++) {
    await p.waitForTimeout(Math.max(0, start + i * 1000 - Date.now()));
    const data = await (
      await p.request.get("http://127.0.0.1:8080/api/v1/metrics")
    ).json();
    const sample = {
      time: i,
      elapsed: data.Elapsed,
      ID: data.ID,
      state: data.State,
      fault: data.Fault,
      completed: data.Completed,
      errors: data.Errors,
      healthy: data.Nodes.map((n) => n.Healthy),
      fps: await p.locator(".mapbar small").textContent(),
    };
    samples.push(sample);
    if ([7, 27, 46, 58].includes(i))
      await p.screenshot({ path: dir + "/" + i + ".png" });
  }
  await writeFile(
    dir + "/samples.json",
    JSON.stringify({ samples, errors }, null, 2),
  );
  console.log(samples.at(-1), errors);
} finally {
  await ctx.close();
  await p.video().saveAs(dir + "/racelab.webm");
  await browser.close();
}
