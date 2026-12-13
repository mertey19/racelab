import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runBenchmark,
  summarize,
  configurations,
} from "../../benchmarks/run.mjs";
import { budget, request } from "../../benchmarks/client.mjs";

const defaults = { Method: "atomic", Stock: 10, Seed: 42, Timeout: 2500 };
const health = { Defaults: defaults, Limit: 32 };
function sample(ID, State) {
  return {
    ID,
    State,
    Config: {
      ...defaults,
      Method: ID === "A" ? "naive" : "atomic",
      Variant: ID,
      Total: 1000,
    },
    Completed: State === "partial" ? 800 : 1000,
    Errors: 2,
    Confirmed: 10,
    Oversold: 0,
    RPS: 500,
    Elapsed: 2,
    Mean: 1.2,
    P50: 1,
    P95: 2,
    P99: 3,
    QueueMS: 0,
  };
}
async function trial(t, states, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "racelab-test-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const calls = [];
  let time = 0;
  const fetch = async (url, init) => {
    assert.ok(init.signal);
    const path = new URL(url).pathname.split("/").pop();
    if (path === "health") return Response.json(health);
    if (path === "benchmarks")
      return Response.json({ Group: "group", IDs: Object.keys(states) });
    calls.push(path);
    assert.ok(calls.length <= 30, "polling exceeded the test guard");
    if (path === "stop") {
      assert.equal(init.method, "POST");
      assert.ok(url.endsWith("experiments/A/stop"));
      return Response.json({ ID: "A" });
    }
    const result = states[path];
    return Response.json(
      typeof result === "string" ? sample(path, result) : result,
    );
  };
  const result = await runBenchmark(["--warmup=0", "--repeat=1"], {
    dir,
    fetch,
    now: () => time,
    sleep: async () => {
      time += 12000;
    },
    ...options,
  });
  return { result, dir, calls, time, files: await readdir(dir) };
}
test("finished comparison preserves raw results and separates HTTP errors", async (t) => {
  const { result, dir, files } = await trial(t, {
    A: "finished",
    B: "finished",
  });
  assert.equal(result.complete, true);
  assert.ok(files.includes("group.json"));
  assert.equal(JSON.parse(await readFile(join(dir, "group.json"))).length, 2);
  assert.equal(result.summary.A.ErrorRate.mean, 0.002);
  assert.equal(result.summary.A.Confirmed.mean, 10);
  assert.equal(result.summary.A.QueueMS, undefined);
});
for (const state of ["interrupted", "failed", "stopped", "unexpected"]) {
  test(
    state + " aborts the batch before polling a ready successor",
    async (t) => {
      const { result, calls, files } = await trial(t, { A: state, B: "ready" });
      assert.equal(result.complete, false);
      assert.match(result.error, new RegExp(state));
      assert.deepEqual(calls, ["A"]);
      assert.ok(!files.includes("group.json"));
    },
  );
}
for (const state of ["ready", "draining", "running"]) {
  test("permanent " + state + " hits the workload deadline", async (t) => {
    const { result, time } = await trial(t, { A: state, B: "ready" });
    assert.match(result.error, /deadline/i);
    assert.ok(time >= 30000 && time < 120000);
  });
}
test("large runs and queue drain receive additional time", () => {
  const c = { Timeout: 3000, Seconds: 900, Method: "atomic" };
  assert.ok(budget(c) > 900000);
  assert.ok(budget({ ...c, Method: "queue" }) >= budget(c) + 35000);
});
test("failed comparison keeps earlier measurements without reporting success", async (t) => {
  const { result, files, dir } = await trial(t, {
    A: "finished",
    B: "interrupted",
  });
  assert.ok(files.includes("group.incomplete.json"));
  const recorded = JSON.parse(
    await readFile(join(dir, "group.incomplete.json")),
  );
  assert.equal(recorded[0].State, "finished");
  assert.equal(result.summary.A.RPS.mean, 500);
  assert.equal(result.summary.B, undefined);
  assert.equal(result.complete, false);
});
test("partial results remain visible and outside completed statistics", async (t) => {
  const { result, calls } = await trial(t, { A: "partial", B: "finished" });
  assert.deepEqual(calls, ["A", "B"]);
  assert.equal(result.complete, false);
  assert.equal(result.summary.A, undefined);
  assert.equal(result.summary.B.RPS.mean, 500);
});
test("invalid frames do not masquerade as measurements", async (t) => {
  for (const bad of [
    {},
    sample("other", "finished"),
    { ...sample("A", "finished"), P95: null },
    { ...sample("A", "finished"), Completed: 999 },
    { ...sample("A", "finished"), Errors: "0" },
    null,
  ]) {
    const { result } = await trial(t, { A: bad, B: "ready" });
    assert.match(result.error, /invalid/i);
  }
});
test("HTTP timeout cancels the request body", async () => {
  const hold = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(
      request("health", {
        requestMs: 5,
        retries: 0,
        fetch: async (_, { signal }) =>
          new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason)),
          ),
      }),
      /timed out|timeout/i,
    );
  } finally {
    clearTimeout(hold);
  }
});
test("gateway unavailable retries reads only", async () => {
  let n = 0;
  const options = {
    sleep: async () => {},
    fetch: async () => {
      n++;
      throw new TypeError("offline");
    },
  };
  await assert.rejects(request("health", options), /offline/);
  assert.equal(n, 3);
  await assert.rejects(request("benchmarks", options, []), /offline/);
  assert.equal(n, 4);
});
test("bad JSON and cancelled waits fail explicitly", async () => {
  await assert.rejects(
    request("health", { fetch: async () => new Response("<html>") }),
    /invalid/i,
  );
  const c = new AbortController();
  c.abort(new Error("cancelled"));
  await assert.rejects(request("health", { signal: c.signal }), /cancelled/);
});
test("order and statistics use a fixed workload and exclude warmups", () => {
  const runs = configurations(health, ["--repeat=2", "--warmup=1"]);
  assert.deepEqual(
    runs.map((x) => x.Seed),
    [42, 42],
  );
  const s = summarize([
    sample("warmup", "finished"),
    sample("A", "finished"),
    { ...sample("A", "finished"), RPS: 300 },
  ]);
  assert.equal(s.A.RPS.median, 400);
  assert.equal(s.A.RPS.sd, 100);
  assert.equal(s.A.RPS.p99, 500);
  assert.equal(s.warmup, undefined);
});
test("cancelling a comparison stops the current experiment without submitting B", async (t) => {
  const controller = new AbortController();
  const { result, calls } = await trial(
    t,
    { A: "running", B: "ready" },
    {
      signal: controller.signal,
      sleep: async () => controller.abort(Error("cancelled")),
    },
  );
  assert.deepEqual(calls, ["A", "stop"]);
  assert.equal(result.complete, false);
  assert.match(result.error, /cancelled/);
});
test("missing runs preserve completed rows with an incomplete marker", async (t) => {
  const { result, files } = await trial(t, { A: "finished" });
  assert.equal(result.complete, false);
  assert.equal(result.summary.A.Completed.mean, 1000);
  assert.ok(files.includes("group.incomplete.summary.json"));
});
test("rejects invalid workload controls before submission", () => {
  for (const arg of [
    "--repeat=0",
    "--repeat=2=3",
    "--warmup=61",
    "--seed=-1",
  ]) {
    assert.throws(() => configurations(health, [arg]), /Invalid/);
  }
});
