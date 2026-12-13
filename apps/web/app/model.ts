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
export const running = (frame: Frame) =>
  ["running", "draining"].includes(frame.State);
export const validMeasurement = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
export const num = (value: number | null | undefined, decimals = 0) =>
  typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString("en-US", { maximumFractionDigits: decimals })
    : "N/A";
export function resourceSample(frame: Frame, name: string) {
  if (name === "Gateway") return frame.Gateway;
  if (name === "Workers") return frame.Workers?.Usage;
  return frame.Nodes.find((node) => node.Name === name)?.Usage;
}
export function usageText(usage?: Usage) {
  if (
    !usage ||
    !validMeasurement(usage.CPUPercent) ||
    !validMeasurement(usage.RSSBytes)
  )
    return "N/A";
  return (
    num(usage.CPUPercent, 1) +
    "% / " +
    num(usage.RSSBytes / (1024 * 1024), 1) +
    " MiB" +
    (usage.Shared ? " (shared)" : "")
  );
}
export const pct = (part: number, total: number) =>
  validMeasurement(part) && validMeasurement(total) && total > 0
    ? num((100 * part) / total, 1) + "%"
    : "N/A";
export async function api<T>(
  path: string,
  data?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const timeout = AbortSignal.timeout(15000);
  const response = await fetch("/api/v1/" + path, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    ...(data === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Error(body?.error || "HTTP " + response.status);
  }
  return response.json();
}
type View = {
  selected: string;
  pick: (name: string) => void;
  flat: boolean;
  toggle: () => void;
  fps: number;
  measure: (fps: number) => void;
};
export const useView = create<View>((set) => ({
  selected: "app-01",
  pick: (selected) => set({ selected }),
  flat: false,
  toggle: () => set((state) => ({ flat: !state.flat })),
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
export function variants(config: Config, pair?: string): Config[] {
  return (pair ? pairs[pair] : [{}]).map((overrides, i) => {
    const next = {
      ...config,
      ...overrides,
      Variant: pair ? (i ? "B" : "A") : "single",
    };
    next.Target = Math.min(next.Target, next.Instances - 1);
    return next;
  });
}
export const stats = (values: number[]) => {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return {
    mean,
    sd: Math.sqrt(
      values.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
        values.length,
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
export function metric(frame: Frame, key: MetricKey) {
  const value = frame[key];
  if (!validMeasurement(value)) return null;
  if (
    key === "Recovery" &&
    !frame.FaultCleared &&
    !validMeasurement(frame.RecoveryMS)
  )
    return null;
  if (
    key === "QueueMS" &&
    (frame.Config.Method !== "queue" ||
      !validMeasurement(frame.Processed) ||
      !frame.Processed)
  )
    return null;
  if (["P50", "P95", "P99", "Mean"].includes(key) && !frame.Completed)
    return null;
  return value;
}
export function serializeReport(rows: Frame[], format: string) {
  if (format === "json") return JSON.stringify(rows, null, 2);
  const columns = [...fields, "RecoveryMS"] as const;
  const keys = ["ID", "Variant", ...columns];
  const table = rows.map((row) => [
    row.ID,
    row.Config.Variant,
    ...columns.map((key) => metric(row, key) ?? "N/A"),
  ]);
  return format === "md"
    ? [
        "# RaceLab measurements",
        "",
        keys.join(" | "),
        keys.map(() => "---").join(" | "),
        ...table.map((row) => row.join(" | ")),
      ].join("\n")
    : [keys, ...table]
        .map((row) => row.map((cell) => JSON.stringify(cell)).join(","))
        .join("\r\n");
}

export function exportReport(rows: Frame[], format: string) {
  const text = serializeReport(rows, format);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  link.download = "racelab-" + rows[0].ID.slice(0, 8) + "." + format;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 500);
}
