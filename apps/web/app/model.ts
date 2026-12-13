import { create } from "zustand";

export type Config = {
  Name: string;
  Method: string;
  Policy: string;
  Pattern: string;
  Fault: string;
  Group: string;
  Variant: string;
  Stock: number;
  Total: number;
  Users: number;
  Rate: number;
  Seconds: number;
  RampUp: number;
  RampDown: number;
  Timeout: number;
  Reads: number;
  Instances: number;
  Target: number;
  Delay: number;
  FaultAt: number;
  FaultFor: number;
  Probability: number;
  Repeat: number;
  Warmup: number;
  Seed: number;
  Weights: number[];
  Cache: boolean;
  Duplicate: boolean;
  Barrier: boolean;
  Demo: boolean;
};
export type Dist = { Mean: number; P50: number; P95: number; P99: number };
export type Usage = { CPUPercent: number; RSSBytes: number; Shared: boolean };
export type NodeInfo = Dist & {
  Usage?: Usage;
  Name: string;
  Active: number;
  Total: number;
  Success: number;
  Failed: number;
  Weight: number;
  Healthy: boolean;
};
export type Entry = {
  Key: string;
  SQL?: string[];
  AppStart?: string;
  DBStart?: string;
  CacheStart?: string;
  WorkerStart?: string;
  WorkerMS?: number;
  Sampled?: boolean;
  RetryAt?: number[];
  At: string;
  Kind: string;
  Message: string;
  Node: string;
  RequestID: string;
  TraceID: string;
  Method: string;
  Code: number;
  Duration: number;
  DB: number;
  App: number;
  Cache: number;
  Queries: number;
  Retries: number;
  Conflicts: number;
};
export type Frame = Dist & {
  Gateway?: Usage;
  Workers?: { Connected: number; Target: number; Limit: number; Usage?: Usage };
  WorkerQueries: number;
  FaultTarget: number;
  FaultCleared?: string;
  RecoveryMS?: number | null;
  ID: string;
  Config: Config;
  State: string;
  Fault: string;
  Error: string;
  Events: Entry[];
  Nodes: NodeInfo[];
  Meta: Record<string, string | number>;
  Started: string;
  Remaining: number;
  Confirmed: number;
  Rejected: number;
  Repeated: number;
  Oversold: number;
  Duplicates: number;
  Pending: number;
  Processed: number;
  Accepted: number;
  QueueMS: number;
  Hits: number;
  Lookups: number;
  Queries: number;
  RPS: number;
  Current: number;
  Completed: number;
  Errors: number;
  Conflicts: number;
  Retries: number;
  Elapsed: number;
  Seq: number;
  Recovery: number;
};
export type HistoryRow = {
  ID: string;
  Config: Config;
  State: string;
  Created: string;
  Result: Frame | null;
};
export type Health = {
  Apps: boolean[];
  Redis: boolean;
  Queue: boolean;
  Limit: number;
  Defaults: Config;
};
export const running = (f: Frame) => ["running", "draining"].includes(f.State);
export const validMeasurement = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n) && n >= 0;
export const num = (n: number | null | undefined, d = 0) =>
  typeof n === "number" && Number.isFinite(n)
    ? n.toLocaleString("en-US", { maximumFractionDigits: d })
    : "N/A";
export function resourceSample(f: Frame, name: string) {
  if (name === "Gateway") return f.Gateway;
  if (name === "Workers") return f.Workers?.Usage;
  return f.Nodes.find((n) => n.Name === name)?.Usage;
}
export function usageText(u?: Usage) {
  if (!u || !validMeasurement(u.CPUPercent) || !validMeasurement(u.RSSBytes))
    return "N/A";
  return (
    num(u.CPUPercent, 1) +
    "% / " +
    num(u.RSSBytes / (1024 * 1024), 1) +
    " MiB" +
    (u.Shared ? " (shared)" : "")
  );
}
export const pct = (a: number, b: number) =>
  validMeasurement(a) && validMeasurement(b) && b > 0
    ? num((100 * a) / b, 1) + "%"
    : "N/A";
export async function api<T>(
  path: string,
  data?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const timeout = AbortSignal.timeout(15000);
  const r = await fetch("/api/v1/" + path, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    ...(data === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }),
  });
  if (!r.ok) {
    const body = await r.json().catch(() => null);
    throw Error(body?.error || "HTTP " + r.status);
  }
  return r.json();
}
type View = {
  selected: string;
  pick: (n: string) => void;
  flat: boolean;
  toggle: () => void;
  fps: number;
  measure: (n: number) => void;
};
export const useView = create<View>((set) => ({
  selected: "app-01",
  pick: (selected) => set({ selected }),
  flat: false,
  toggle: () => set((s) => ({ flat: !s.flat })),
  fps: 0,
  measure: (fps) => set({ fps }),
}));
export const policies = {
  round: "Round robin",
  weighted: "Weighted round robin",
  least: "Least connections",
  random: "Random selection",
  hash: "Consistent hashing",
};
export const methods = {
  atomic: "Atomic update",
  naive: "Naive read / write",
  optimistic: "Optimistic locking",
  pessimistic: "Pessimistic locking",
  queue: "RabbitMQ + atomic",
};
export const faults = {
  offline: "Instance unavailable",
  latency: "Response latency",
  database: "Database delay",
  redis: "Redis bypass",
  pause: "Pause consumers",
  capacity: "Reduce worker capacity",
  network: "Network interruption",
  failure: "Failure probability",
  downstream: "Slow dependency",
};
export const pairs: Record<string, Partial<Config>[]> = {
  "Basic vs resilient": [
    { Method: "naive", Instances: 1, Cache: false, Reads: 60 },
    { Method: "queue", Instances: 3, Cache: true, Reads: 60 },
  ],
  "Cache off vs on": [
    { Cache: false, Reads: 90 },
    { Cache: true, Reads: 90 },
  ],
  "One vs three instances": [{ Instances: 1 }, { Instances: 3 }],
  "Round robin vs least connections": [
    { Policy: "round" },
    { Policy: "least" },
  ],
  "Optimistic vs pessimistic": [
    { Method: "optimistic" },
    { Method: "pessimistic" },
  ],
  "Sync vs async": [{ Method: "atomic" }, { Method: "queue" }],
  "Naive vs atomic": [{ Method: "naive" }, { Method: "atomic" }],
};
export const presets: [string, string, Partial<Config>, string?][] = [
  [
    "The last seat",
    "Can two buyers book the same seat?",
    { Stock: 1, Total: 100, Rate: 3000 },
    "Naive vs atomic",
  ],
  [
    "Catalog reads",
    "Compare SQL queries with Redis off and on as traffic grows.",
    { Total: 10000, Pattern: "ramp", Rate: 500, Seconds: 60 },
    "Cache off vs on",
  ],
  [
    "Concert ticket sale",
    "Ten seats, 100,000 requests. How many sales go through?",
    { Total: 100000, Rate: 2500, Seconds: 900 },
    "Naive vs atomic",
  ],
  [
    "Server outage",
    "Take app-02 offline for six seconds and follow the traffic.",
    { Fault: "offline", Total: 2400 },
  ],
  [
    "Redis bypass",
    "Send catalog reads straight to PostgreSQL for six seconds.",
    { Cache: true, Reads: 95, Fault: "redis", Total: 2000 },
  ],
  [
    "Queue backlog",
    "Pause workers for four seconds, then let them catch up.",
    {
      Method: "queue",
      Fault: "pause",
      FaultAt: 0,
      Total: 1200,
      Rate: 200,
      FaultFor: 4,
    },
  ],
  [
    "Slow server",
    "Add 400 ms to app-02 and compare P95 across routing policies.",
    { Fault: "latency", Total: 1800, Delay: 400 },
    "Round robin vs least connections",
  ],
  [
    "Repeated booking",
    "Send the same booking key 100 times and count the sales.",
    { Duplicate: true, Total: 100 },
  ],
  [
    "Row contention",
    "Compare version checks with a row lock on the same inventory.",
    { Rate: 2000, Stock: 400 },
    "Optimistic vs pessimistic",
  ],
  [
    "Dependency timeout",
    "Give a 1.5 s dependency call a 400 ms deadline.",
    { Fault: "downstream", Delay: 1500, Timeout: 400, Total: 2000 },
  ],
];
export function variants(c: Config, pair?: string): Config[] {
  return (pair ? pairs[pair] : [{}]).map((props, i) => {
    const next = { ...c, ...props, Variant: pair ? (i ? "B" : "A") : "single" };
    next.Target = Math.min(next.Target, next.Instances - 1);
    return next;
  });
}
export const stats = (values: number[]) => {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return {
    mean,
    sd: Math.sqrt(
      values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length,
    ),
  };
};
export const fields = [
  "Completed",
  "Confirmed",
  "Remaining",
  "Oversold",
  "Rejected",
  "Repeated",
  "Duplicates",
  "Accepted",
  "Pending",
  "RPS",
  "Mean",
  "P50",
  "P95",
  "P99",
  "Errors",
  "Queries",
  "WorkerQueries",
  "Hits",
  "Lookups",
  "QueueMS",
  "Recovery",
  "Conflicts",
  "Retries",
  "Elapsed",
] as const;
type MetricKey = (typeof fields)[number] | "RecoveryMS";
export function metric(r: Frame, key: MetricKey) {
  const value = r[key];
  if (!validMeasurement(value)) return null;
  if (key === "Recovery" && !r.FaultCleared && !validMeasurement(r.RecoveryMS))
    return null;
  if (
    key === "QueueMS" &&
    (r.Config.Method !== "queue" ||
      !validMeasurement(r.Processed) ||
      !r.Processed)
  )
    return null;
  if (["P50", "P95", "P99", "Mean"].includes(key) && !r.Completed) return null;
  return value;
}
export function serializeReport(rows: Frame[], format: string) {
  if (format === "json") return JSON.stringify(rows, null, 2);
  const columns = [...fields, "RecoveryMS"] as const;
  const keys = ["ID", "Variant", ...columns];
  const table = rows.map((r) => [
    r.ID,
    r.Config.Variant,
    ...columns.map((k) => metric(r, k) ?? "N/A"),
  ]);
  return format === "md"
    ? [
        "# RaceLab measurements",
        "",
        keys.join(" | "),
        keys.map(() => "---").join(" | "),
        ...table.map((r) => r.join(" | ")),
      ].join("\n")
    : [keys, ...table]
        .map((r) => r.map((v) => JSON.stringify(v)).join(","))
        .join("\r\n");
}

export function exportReport(rows: Frame[], format: string) {
  const text = serializeReport(rows, format);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = "racelab-" + rows[0].ID.slice(0, 8) + "." + format;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 500);
}
