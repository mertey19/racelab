import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { request, poll } from "./client.mjs";

const here = dirname(fileURLToPath(import.meta.url));
function option(args, name, fallback, min, max) {
  const flag = args.find((s) => s.startsWith("--" + name + "="));
  if (!flag) return fallback;
  const raw = flag.slice(name.length + 3);
  const value = Number(raw);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    throw Error("Invalid --" + name + " (expected " + min + " to " + max + ")");
  return value;
}
export function configurations({ Defaults, Limit }, args) {
  if (
    !Defaults ||
    !Number.isInteger(Limit) ||
    Limit <= 0 ||
    !Number.isInteger(Defaults.Timeout) ||
    Defaults.Timeout < 50 ||
    Defaults.Timeout > 30000
  )
    throw Error("Invalid gateway configuration");
  const concert = args.includes("--concert");
  const demo = args.includes("--demo");
  const queue = args.includes("--queue");
  const config = {
    ...Defaults,
    Total: concert ? 100000 : 1000,
    Rate: concert ? 3000 : 1000,
    Users: Math.min(Limit, 32),
    Seconds: concert ? 900 : 30,
    Repeat: option(args, "repeat", concert ? 1 : 3, 1, 10),
    Warmup: option(args, "warmup", concert ? 0 : 1, 0, 60),
    Seed: option(args, "seed", Defaults.Seed, 0, 2147483647),
  };
  const methods = concert
    ? args.includes("--pair")
      ? ["naive", "atomic"]
      : ["atomic"]
    : queue
      ? ["atomic", "queue"]
      : ["naive", "atomic"];
  return demo
    ? [
        {
          ...Defaults,
          Repeat: 1,
          Warmup: 0,
          Variant: "A",
          Name: "Server failover",
          Demo: true,
          Fault: "offline",
          FaultAt: 20,
          FaultFor: 20,
          Rate: 220,
          Total: 15000,
          Seconds: 50,
          Reads: 65,
          Cache: true,
          Stock: 3000,
        },
      ]
    : methods.map((Method, i) => ({
        ...config,
        Name: concert
          ? "Concert ticket sale"
          : queue
            ? "Queue comparison"
            : "Ten tickets",
        Method,
        Variant: i ? "B" : "A",
      }));
}
function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const mean = sorted.reduce((sum, value) => sum + value, 0) / n;
  const quantile = (percentile) => sorted[Math.ceil(percentile * n) - 1];
  return {
    n,
    mean,
    sd: Math.sqrt(
      sorted.reduce((sum, value) => sum + (value - mean) ** 2, 0) / n,
    ),
    median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    p95: quantile(0.95),
    p99: quantile(0.99),
  };
}
export function summarize(rows) {
  const groups = Object.create(null);
  for (const row of rows) {
    if (row.State !== "finished" || row.Config.Variant === "warmup") continue;
    const group = (groups[row.Config.Variant] ??= {});
    const metrics = {
      ...row,
      ErrorRate: row.Completed ? row.Errors / row.Completed : null,
    };
    for (const key of [
      "Completed",
      "Errors",
      "ErrorRate",
      "RPS",
      "Mean",
      "P50",
      "P95",
      "P99",
      "Elapsed",
      "Confirmed",
      "Oversold",
      "Rejected",
      "QueueMS",
    ]) {
      if (
        key === "QueueMS" &&
        (row.Config.Method !== "queue" || !row.Processed)
      )
        continue;
      if (Number.isFinite(metrics[key]) && metrics[key] >= 0)
        (group[key] ??= []).push(metrics[key]);
    }
  }
  for (const group of Object.values(groups)) {
    for (const [key, values] of Object.entries(group))
      group[key] = stats(values);
  }
  return groups;
}
function revision() {
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: here,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  try {
    return {
      commit: git("rev-parse", "HEAD"),
      dirty: !!git("status", "--porcelain"),
    };
  } catch {
    return { commit: null, dirty: null };
  }
}
function schedule(variants) {
  const configs = variants
    .filter((config) => config.Warmup > 0)
    .map((config) => ({
      ...config,
      Seconds: config.Warmup,
      Total: 100000,
      Variant: "warmup",
    }));
  for (let i = 0; i < variants[0].Repeat; i++)
    configs.push(...(i % 2 ? [...variants].reverse() : variants));
  return configs;
}
export async function runBenchmark(args, options = {}) {
  const variants = configurations(await request("health", options), args);
  const plan = schedule(variants);
  const source = revision();
  const batch = await request("benchmarks?order=balanced", options, variants);
  if (
    !/^[a-zA-Z0-9-]{1,80}$/.test(batch?.Group ?? "") ||
    !Array.isArray(batch.IDs) ||
    !batch.IDs.length ||
    batch.IDs.some((id) => typeof id !== "string" || !id) ||
    new Set(batch.IDs).size !== batch.IDs.length
  )
    throw Error("Invalid batch response");
  const { Group, IDs } = batch;
  const rows = [];
  let error;
  let current;
  try {
    for (const [i, id] of IDs.entries()) {
      current = id;
      if (!plan[i]) throw Error("Incorrect number of experiments");
      const { Events, ...resultFrame } = await poll(id, plan[i], options);
      rows.push(resultFrame);
      options.log?.(
        resultFrame.ID,
        resultFrame.Config?.Method,
        resultFrame.Config?.Variant,
        resultFrame.State,
        resultFrame.Completed,
        resultFrame.Confirmed,
        resultFrame.Oversold,
        resultFrame.Errors,
        resultFrame.RPS,
        resultFrame.P95,
      );
      if (["failed", "interrupted", "stopped"].includes(resultFrame.State))
        throw Error(
          id + " " + resultFrame.State + " " + (resultFrame.Error || ""),
        );
      if (resultFrame.State === "partial")
        error = "Partial measurement in " + id;
    }
    if (IDs.length !== plan.length) throw Error("Missing experiments in batch");
  } catch (runError) {
    error = runError.message;
    if (options.signal?.aborted && current) {
      try {
        await request(
          "experiments/" + encodeURIComponent(current) + "/stop",
          { fetch: options.fetch, requestMs: 2500 },
          {},
        );
      } catch (stopError) {
        error += ". Stop request failed: " + stopError.message;
      }
    }
  }
  const complete = !error && rows.length === plan.length;
  const result = {
    Group,
    IDs,
    complete,
    error,
    source,
    client: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    variants,
    summary: summarize(rows),
  };
  const base = join(
    options.dir ?? here,
    Group + (complete ? "" : ".incomplete"),
  );
  const save = (name, value) =>
    writeFile(name, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
  await save(base + ".json", rows);
  await save(base + ".summary.json", result);
  options.log?.(base + ".json");
  return result;
}
if (import.meta.main) {
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error("Interrupted by user"));
  process.once("SIGINT", interrupt);
  try {
    const result = await runBenchmark(process.argv.slice(2), {
      signal: controller.signal,
      log: console.log,
    });
    if (!result.complete) throw Error(result.error || "Incomplete benchmark");
  } catch (error) {
    console.error(error.message);
    process.exitCode = controller.signal.aborted ? 130 : 1;
  } finally {
    process.off("SIGINT", interrupt);
  }
}
