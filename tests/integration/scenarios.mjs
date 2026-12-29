import { assertRecovery, nonnegative } from "./metrics.mjs";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
async function call(path, body) {
  const response = await fetch("http://127.0.0.1:8080/api/v1/" + path, {
    signal: AbortSignal.timeout(10000),
    redirect: "error",
    ...(body
      ? {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "Content-Type": "application/json" },
        }
      : {}),
  });
  const data = await response.json();
  assert.ok(response.ok, JSON.stringify(data));
  return data;
}
async function finish(id) {
  const path = "experiments/" + id;
  for (let n = 0; n < 240; n++) {
    await delay(250);
    const f = await call(path);
    if (["ready", "running", "draining"].includes(f.State)) continue;
    assert.equal(f.State, "finished");
    for (const key of [
      "Completed",
      "Errors",
      "Confirmed",
      "Oversold",
      "Remaining",
      "Pending",
      "Hits",
      "Queries",
      "Processed",
    ])
      assert.ok(nonnegative(f[key]), "invalid " + key);
    assert.equal(f.Completed, f.Config.Total);
    if (f.Config.Method !== "naive") {
      assert.equal(f.Remaining + f.Confirmed, f.Config.Stock);
      assert.equal(f.Oversold, 0);
      assert.equal(f.Duplicates, 0);
    }
    const frames = await call(path + "/replay");
    assert.deepEqual(frames.at(-1), f);
    return { f, frames };
  }
  throw Error("run timeout " + id);
}
const { Defaults } = await call("health");
const cases = [
  ["offline", {}],
  ["latency", { Delay: 200 }],
  ["database", { Delay: 50 }],
  ["redis", { Reads: 100, Cache: true }],
  ["pause", { Method: "queue" }],
  ["capacity", { Method: "queue", FaultFor: 4, Total: 600 }],
  ["network", {}],
  ["failure", { Probability: 100 }],
  ["downstream", { Delay: 500, Timeout: 150 }],
];
for (const [Fault, overrides] of cases) {
  const c = {
    Name: "Integration · " + Fault,
    Rate: 75,
    Total: 300,
    Fault,
    FaultFor: 2,
    FaultAt: 0,
    ...overrides,
  };
  const { ID } = await call("experiments", c);
  await call("experiments/" + ID + "/start", {});
  const { f, frames } = await finish(ID);
  const during = frames.filter((r) => r.Fault === Fault);
  assert.ok(during.length > 0);
  assert.equal(f.Fault, "");
  if (Fault === "offline") {
    assert.ok(during.every((r) => r.Nodes[1]?.Healthy === false));
  }
  if (
    ["offline", "latency", "network", "failure", "downstream"].includes(Fault)
  )
    assertRecovery(f, 1);
  if (Fault === "redis") {
    assert.ok(f.Queries > 0 && f.Hits > 0);
  }
  if (c.Method === "queue") {
    if (Fault === "pause") assert.ok(during.some((r) => r.Pending > 0));
    if (Fault === "capacity") {
      assert.ok(during.some((r) => r.Workers?.Connected === 1));
      assert.ok(
        Number.isInteger(f.Workers?.Connected) && f.Workers.Connected >= 3,
      );
    }
    assert.equal(f.Pending, 0);
  }
  if (["network", "failure", "downstream"].includes(Fault))
    assert.ok(f.Errors > 0);
  console.log(
    Fault,
    ID,
    f.Completed,
    f.Errors,
    f.Confirmed,
    nonnegative(f.RecoveryMS) ? f.RecoveryMS : "N/A",
  );
}
const shared = {
  ...Defaults,
  Name: "Basic vs resilient",
  Rate: 150,
  Total: 350,
  Reads: 60,
};
const { IDs } = await call("benchmarks", [
  { ...shared, Variant: "A", Instances: 1, Target: 0, Method: "naive" },
  { ...shared, Variant: "B", Method: "queue", Cache: true },
]);
const a = (await finish(IDs[0])).f,
  b = (await finish(IDs[1])).f;
assert.equal(a.Config.Seed, b.Config.Seed);
assert.equal(a.Config.Group, b.Config.Group);
assert.equal(a.Nodes.length, 1);
assert.equal(b.Nodes.length, 3);
assert.ok(
  nonnegative(b.Hits) &&
    b.Hits > 0 &&
    nonnegative(b.Processed) &&
    b.Processed > 0,
);
assert.equal(b.Pending, 0);
console.log(
  "Basic vs resilient",
  IDs,
  a.Confirmed,
  b.Confirmed,
  b.Hits,
  b.Processed,
);
