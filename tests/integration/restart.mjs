// The CI job owns the disposable Compose stack and restarts the gateway
// between the two invocations. This script only uses the public loopback API.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

async function api(path, body) {
  const response = await fetch(
    "http://127.0.0.1:8080/api/v1/" + path,
    body === undefined
      ? { signal: AbortSignal.timeout(3000) }
      : {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(10000),
        },
  );
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  return result;
}

const [mode, id] = process.argv.slice(2);

if (mode === "prepare") {
  const { ID } = await api("experiments", {
    Name: "Controller recovery",
    External: true,
    Stock: 4,
    Total: 10,
    Seconds: 120,
  });
  const path = "experiments/" + ID;
  await api(path + "/start", {});
  for (const Key of ["a", "b", "c"]) {
    await api("reservations", { ID, Key });
  }
  const deadline = Date.now() + 20000;
  while ((await api(path + "/replay")).at(-1)?.Completed !== 3) {
    assert.ok(Date.now() < deadline, "checkpoint was not saved");
    await delay(250);
  }
  console.log(ID);
} else if (mode === "verify" && id) {
  const deadline = Date.now() + 60000;
  while (!(await api("health").catch(() => null))) {
    assert.ok(Date.now() < deadline, "gateway did not recover");
    await delay(500);
  }
  const path = "experiments/" + id;
  const report = await api(path);
  assert.equal(report.State, "interrupted");
  assert.equal(report.Completed, 3);
  assert.equal(report.Confirmed, 3);
  assert.equal(report.Remaining, 1);
  assert.equal(report.Duplicates, 0);
  assert.deepEqual((await api(path + "/replay")).at(-1), report);
  console.log("Verified interrupted experiment", id);
} else {
  throw new Error("Expected prepare or verify <id>");
}
