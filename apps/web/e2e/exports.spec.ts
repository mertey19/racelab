import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
test("history exports and the report agree", async ({ page, request }) => {
  let rows = await (await request.get("/api/v1/experiments")).json();
  if (!rows.some((r: { Result: unknown }) => r.Result)) {
    const created = await request.post("/api/v1/experiments", {
      data: { Total: 10, Rate: 100 },
    });
    const { ID } = await created.json();
    await request.post("/api/v1/experiments/" + ID + "/start");
    await expect
      .poll(
        async () =>
          (await (await request.get("/api/v1/experiments/" + ID)).json()).State,
      )
      .toBe("finished");
    rows = await (await request.get("/api/v1/experiments")).json();
  }
  const row = rows.find((r: { Result: unknown }) => r.Result);
  await page.goto("/");
  await page.getByRole("button", { name: "History", exact: true }).click();
  const item = page
    .locator("article > details")
    .filter({ has: page.locator("summary").filter({ hasText: row.ID }) })
    .first();
  await item.locator(":scope > summary").click();
  for (const ext of ["json", "csv", "md"]) {
    const event = page.waitForEvent("download");
    await item
      .getByRole("button", { name: ext.toUpperCase(), exact: true })
      .click();
    const file = await event;
    expect(file.suggestedFilename()).toMatch(new RegExp("[.]" + ext + "$"));
    const body = await readFile(await file.path(), "utf8");
    expect(body).toContain(row.ID);
    expect(body).toContain("Confirmed");
    if (ext === "json")
      expect(JSON.parse(body)[0].Confirmed).toEqual(row.Result.Confirmed);
    if (ext === "csv")
      expect(body.split("\n")[1].split(",")[3]).toEqual(
        String(row.Result.Confirmed),
      );
    if (ext === "md")
      expect(body).toContain(
        row.ID +
          " | " +
          row.Config.Variant +
          " | " +
          row.Result.Completed +
          " | " +
          row.Result.Confirmed,
      );
  }
});
