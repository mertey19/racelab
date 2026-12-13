import { describe, expect, it } from "vitest";
import {
  variants,
  metric,
  serializeReport,
  stats,
  pct,
  running,
  usageText,
  resourceSample,
  presets,
  type Config,
  type Frame,
} from "./model";
describe("workloads", () => {
  it("keeps cache variants comparable", () => {
    const [a, b] = variants(
      { Target: 1, Instances: 3, Seed: 43, Total: 100 } as Config,
      "Cache off vs on",
    );
    expect({ ...a, Variant: b.Variant, Cache: b.Cache }).toEqual(b);
    expect(a.Cache).toBe(false);
    expect(b.Cache).toBe(true);
  });
  it("keeps the fault target in the single server pool", () => {
    expect(
      variants({ Target: 2 } as Config, "Basic vs resilient")[0].Target,
    ).toBe(0);
  });
  it("reports dispersion across every sample", () => {
    expect(stats([3, 5, 7, 9])).toEqual({ mean: 6, sd: Math.sqrt(5) });
  });
  it("keeps shared process readings distinct from absent data", () => {
    const f = {
      Gateway: { CPUPercent: 0, RSSBytes: 1572864, Shared: true },
      Nodes: [],
    } as unknown as Frame;
    expect(usageText(resourceSample(f, "Gateway"))).toBe(
      "0% / 1.5 MiB (shared)",
    );
    expect(usageText(resourceSample(f, "Workers"))).toBe("N/A");
    expect(usageText(resourceSample(f, "app-01"))).toBe("N/A");
  });
  it("distinguishes empty and zero metrics", () => {
    expect(pct(0, 0)).toBe("N/A");
    expect(pct(0, 3)).toBe("0%");
  });
  it("keeps cancellation available during drain", () => {
    expect(running({ State: "draining" } as Frame)).toBe(true);
    expect(running({ State: "stopped" } as Frame)).toBe(false);
  });
  it("provides ten distinct workload names", () => {
    expect(new Set(presets.map((p) => p[0])).size).toBe(10);
  });
});
describe("unavailable measurements", () => {
  const row = {
    ID: "A",
    Config: { Method: "atomic", Variant: "A" },
    Completed: 42,
    Confirmed: 3,
    QueueMS: 0,
    Recovery: 0,
  } as Frame;
  it.each([null, undefined, NaN, Infinity, -1, "15", 0, 15.4])(
    "checks recovery %s without coercion",
    (value) => {
      const frame = { ...row, RecoveryMS: value } as Frame;
      const expected = value === 0 || value === 15.4 ? value : null;
      expect(metric(frame, "RecoveryMS")).toBe(expected);
      expect(metric(frame, "Recovery")).toBe(expected === null ? null : 0);
    },
  );
  it("exports unavailable metrics without changing real counts or raw JSON", () => {
    const csv = serializeReport([row], "csv");
    expect(csv).toContain('"A","A",42,3');
    expect(csv).toMatch(/,"N\/A"$/);
    expect(serializeReport([row], "md")).toContain("A | A | 42 | 3 | N/A");
    expect(JSON.parse(serializeReport([row], "json"))).toEqual([row]);
    expect(metric(row, "QueueMS")).toBeNull();
  });
});
