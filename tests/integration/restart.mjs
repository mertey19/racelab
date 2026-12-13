// The CI job owns the disposable Compose stack and restarts the gateway
// between the two invocations. This script only uses the public loopback API.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

async function api(path, body) {
  const response = await fetch("http://127.0.0.1:8080/api/v1/" + path, {
    redirect: "error",
    signal: AbortSignal.timeout(body === undefined ? 3000 : 10000),
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "Content-Type": "application/json" },
        }),
  });
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  return result;
}

const [mode, ids] = process.argv.slice(2);
const [id, other] = ids?.split(",") ?? [];
const path = "experiments/" + id;
async function until(read, match, description) {
  const end = Date.now() + 60000;
  do {
    const value = await read();
    if (match(value)) return value;
    await delay(250);
  } while (Date.now() < end);
  throw Error("Timed out waiting for " + description);
}
async function consistent(report) {
  assert.deepEqual((await api(path + "/replay")).at(-1), report);
  const { Events, ...result } = report;
  const row = (await api("experiments")).find((r) => r.ID === id);
  assert.equal(row.State, report.State);
  assert.deepEqual(row.Result, result);
}
const health = await until(
  () => api("health").catch(() => null),
  (r) => r?.Apps?.every(Boolean),
  "healthy gateway and apps",
);

if (mode === "prepare") {
  const config = {
    ...health.Defaults,
    Name: "Controller recovery",
    External: true,
    Stock: 4,
    Total: 10,
    Seconds: 120,
  };
  const { IDs } = await api(
    "benchmarks",
    ["A", "B"].map((Variant) => ({ ...config, Variant })),
  );
  assert.equal(IDs.length, 2);
  for (const Key of ["a", "b", "c"])
    await api("reservations", { ID: IDs[0], Key });
  await until(
    () => api("experiments/" + IDs[0] + "/replay"),
    (r) => r.at(-1)?.Completed === 3,
    "checkpoint",
  );
  console.log(IDs.join(","));
} else if (mode === "verify" && other) {
  const report = await api(path);
  assert.equal(report.State, "interrupted");
  assert.equal(report.Completed, 3);
  assert.equal(report.Confirmed, 3);
  assert.equal(report.Remaining, 1);
  assert.equal(report.Duplicates, 0);
  assert.equal((await api("experiments/" + other)).State, "ready");
  await consistent(report);
  console.log("Verified interrupted comparison", ids);
} else if (mode === "queue") {
  const { ID } = await api("experiments", {
    Name: "Delayed settlement",
    External: true,
    Method: "queue",
    Stock: 4,
    Total: 16,
    Seconds: 180,
    Fault: "pause",
    FaultAt: 0,
    FaultFor: 120,
  });
  const run = "experiments/" + ID;
  await api(run + "/start", {});
  await until(
    () => api(run),
    (f) => f.Fault === "pause",
    "paused delivery",
  );
  for (let i = 0; i < 8; i++) await api("reservations", { ID, Key: String(i) });
  await until(
    () => api(run + "/replay"),
    (frames) => frames.at(-1)?.Pending === 8,
    "durable pending orders",
  );
  console.log(ID);
} else if (mode === "stop" && id) {
  // Worker is down. The remaining requests trigger the draining state.
  for (let i = 8; i < 16; i++)
    await api("reservations", { ID: id, Key: String(i) });
  await until(
    () => api(path),
    (f) => f.State === "draining" && f.Pending === 16,
    "queue drain",
  );
  await api(path + "/stop", {});
  await until(
    () => api(path),
    (f) => f.State === "stopped" && f.Pending === 16,
    "stop before settlement",
  );
} else if (["stopped", "interrupted"].includes(mode) && id) {
  const count = mode === "stopped" ? 16 : 8;
  const report = await until(
    () => api(path),
    (f) => f.State === mode && f.Pending === 0,
    "late settlement",
  );
  assert.equal(report.Accepted, count);
  assert.equal(report.Processed, count);
  assert.equal(report.Confirmed, 4);
  assert.equal(report.Remaining, 0);
  assert.equal(report.Rejected, count - 4);
  assert.equal(report.Duplicates, 0);
  assert.equal(report.Oversold, 0);
  await consistent(report);
  if (mode === "stopped") assert.deepEqual(await api("metrics"), report);
  console.log("Verified queue settlement", mode, id, count);
} else throw Error("Unknown restart test or missing ID");
