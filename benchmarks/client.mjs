import { setTimeout as delay } from "node:timers/promises";

const base = "http://127.0.0.1:8080/api/v1/";
const clock = () => performance.now();
const drainMs = 35000;
const startupAndSaveMs = 15000;

export function budget(config) {
  return (
    config.Seconds * 1000 +
    config.Timeout +
    startupAndSaveMs +
    (config.Method === "queue" ? drainMs : 0)
  );
}
function remaining({ deadline = Infinity, now = clock, signal }) {
  signal?.throwIfAborted();
  const ms = deadline - now();
  if (ms <= 0) throw Error("Polling deadline exceeded");
  return ms;
}
async function pause(ms, options) {
  const wait = Math.min(ms, remaining(options));
  await (options.sleep ?? delay)(wait, undefined, { signal: options.signal });
  remaining(options);
}
export async function request(path, options = {}, body) {
  const {
    fetch = globalThis.fetch,
    signal,
    requestMs = 10000,
    retries = 2,
  } = options;
  // Repeating a POST after losing its response could create a second workload.
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(
      Math.ceil(Math.min(requestMs, remaining(options))),
    );
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let retryable = true;
    try {
      const res = await fetch(base + path, {
        redirect: "error",
        signal: combined,
        ...(body === undefined
          ? {}
          : {
              method: "POST",
              body: JSON.stringify(body),
              headers: { "content-type": "application/json" },
            }),
      });
      if (!res.ok) {
        retryable = [502, 503, 504].includes(res.status);
        const detail = await res.text();
        throw Error("HTTP " + res.status + " " + detail.slice(0, 250));
      }
      const text = await res.text();
      retryable = false;
      try {
        return JSON.parse(text);
      } catch {
        throw Error("Invalid JSON response");
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (!retryable || body !== undefined || attempt >= retries) {
        throw Error(path + ": " + error.message, { cause: error });
      }
      await pause(250 * 2 ** attempt, options);
    }
  }
}
export async function poll(id, config, options = {}) {
  const now = options.now ?? clock;
  const bounds = { ...options, deadline: now() + budget(config) };
  const path = "experiments/" + encodeURIComponent(id);
  for (;;) {
    const frame = await request(path, bounds);
    remaining(bounds);
    if (!frame || frame.ID !== id || typeof frame.State !== "string")
      throw Error("Invalid response for " + id);
    switch (frame.State) {
      case "running":
      case "ready":
      case "draining":
        await pause(600, bounds);
        break;
      case "finished":
      case "partial":
        for (const key of [
          "Completed",
          "Errors",
          "Confirmed",
          "Oversold",
          "RPS",
          "Elapsed",
          "Mean",
          "P50",
          "P95",
          "P99",
          ...(frame.Config?.Method === "queue"
            ? ["QueueMS", "Pending", "Processed", "Accepted"]
            : []),
        ]) {
          if (!Number.isFinite(frame[key]) || frame[key] < 0)
            throw Error("Invalid " + key + " for " + id);
        }
        if (
          frame.Config?.Method !== config.Method ||
          frame.Config?.Variant !== config.Variant ||
          !Number.isInteger(frame.Completed) ||
          !Number.isInteger(frame.Errors) ||
          (frame.State === "finished" &&
            config.Variant !== "warmup" &&
            !config.Demo &&
            frame.Completed !== config.Total) ||
          frame.Errors > frame.Completed ||
          (frame.State === "finished" &&
            frame.Config.Method === "queue" &&
            (frame.Pending !== 0 || frame.Processed !== frame.Accepted))
        ) {
          throw Error("Invalid final report for " + id);
        }
        return frame;
      case "interrupted":
      case "failed":
      case "stopped":
        return frame;
      default:
        throw Error("Unknown experiment state " + frame.State + " for " + id);
    }
  }
}
