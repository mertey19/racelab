import { describe, expect, it } from "vitest";
import type { Frame } from "../model";
import { rates, intervals, duration } from "./series";

function sample(seq: number, t: number, total: number, healthy = true) {
  return {
    Seq: seq,
    Elapsed: t,
    Nodes: [{ Name: "app-01", Healthy: healthy, Total: total }],
    Fault: "",
  } as Frame;
}

describe("timeline", () => {
  it("uses time deltas without inventing a spike at the edge of a replay window", () => {
    expect(
      rates([sample(8, 4, 40), sample(9, 4.5, 48), sample(10, 4.5, 49)]),
    ).toEqual([[0], [16], [0]]);
  });
  it("closes an outage on the first healthy frame", () => {
    const frames = [
      sample(1, 0, 0),
      sample(2, 1, 5, false),
      sample(3, 1.5, 5, false),
      sample(4, 3, 6),
    ];
    const issues = intervals(frames);
    expect(issues).toEqual([
      { start: 1, end: 3, node: "app-01", reason: "offline", open: false },
    ]);
    expect(duration(frames, issues[0])).toBe("2s");
  });
  it("keeps consecutive service faults distinct and marks an ongoing fault", () => {
    const a = { ...sample(1, 1, 0), Fault: "redis" };
    const b = { ...sample(2, 2, 0), Fault: "pause" };
    expect(intervals([a, b])).toMatchObject([
      { node: "Redis", open: false },
      { node: "Workers", open: true },
    ]);
  });
});
