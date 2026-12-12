import { writeFile } from "node:fs/promises";
const base = "http://127.0.0.1:8080/api/v1/";
async function call(path, data) {
  const res = await fetch(
    base + path,
    data
      ? {
          method: "POST",
          body: JSON.stringify(data),
          headers: { "content-type": "application/json" },
        }
      : {},
  );
  const response = await res.json();
  if (!res.ok) throw Error(response.error || res.statusText);
  return response;
}
const { Defaults, Limit } = await call("health");
const concert = process.argv.includes("--concert");
const demo = process.argv.includes("--demo");
const queue = process.argv.includes("--queue");
const config = {
  ...Defaults,
  Total: concert ? 100000 : 1000,
  Rate: concert ? 3000 : 1000,
  Users: Math.min(Limit, 32),
  Seconds: concert ? 900 : 30,
  Repeat: concert ? 1 : 3,
  Warmup: concert ? 0 : 1,
};
const methods = concert
  ? process.argv.includes("--pair")
    ? ["naive", "atomic"]
    : ["atomic"]
  : queue
    ? ["atomic", "queue"]
    : ["naive", "atomic"];
const variants = demo
  ? [
      {
        ...Defaults,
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
        ? "Concert ticket disaster"
        : queue
          ? "Queue comparison"
          : "Ten tickets",
      Method,
      Variant: i ? "B" : "A",
    }));
const { Group, IDs } = await call("benchmarks", variants);
const rows = [];
for (const id of IDs) {
  let f;
  do {
    await new Promise((r) => setTimeout(r, 600));
    f = await call("experiments/" + id);
  } while (["ready", "running", "draining"].includes(f.State));
  const { Events, ...result } = f;
  rows.push(result);
  console.log(
    f.ID,
    f.Config.Method,
    f.Config.Variant,
    f.State,
    f.Completed,
    f.Confirmed,
    f.Oversold,
    f.Errors,
    f.RPS,
    f.P95,
  );
  if (["failed", "stopped"].includes(f.State)) break;
}
const file = new URL(Group + ".json", import.meta.url);
await writeFile(file, JSON.stringify(rows, null, 2) + "\n");
console.log(file.pathname);
