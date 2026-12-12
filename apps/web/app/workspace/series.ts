import type { Frame } from "../model";
export const colors = ["var(--ice)", "var(--hot)", "var(--sage)"];
export const fixed = (x: number, d = 2) =>
  x.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
export const time = (value: number) => fixed(value).padStart(5, "0");
export function rates(frames: Frame[]) {
  return frames.map((f, i) => {
    const prev = frames[i - 1];
    const dt = f.Elapsed - (prev?.Elapsed ?? 0);
    return f.Nodes.map((n, j) => {
      if (dt <= 0 || (!prev && f.Seq > 1)) return 0;
      return Math.max(0, (n.Total - (prev?.Nodes[j]?.Total ?? 0)) / dt);
    });
  });
}
export type Interval = {
  start: number;
  end: number;
  node: string;
  reason: string;
  open: boolean;
};
export function intervals(frames: Frame[]) {
  const result: Interval[] = [];
  let ongoing: Interval | undefined;
  for (const [i, f] of frames.entries()) {
    const failed = f.Nodes.find((n) => !n.Healthy);
    const reason = failed ? "offline" : f.Fault;
    const node =
      failed?.Name ??
      (reason === "redis"
        ? "Redis"
        : reason === "pause"
          ? "Workers"
          : reason === "database"
            ? "PostgreSQL"
            : (f.Nodes[f.FaultTarget]?.Name ?? "Fault"));
    if (ongoing && (reason !== ongoing.reason || node !== ongoing.node)) {
      ongoing.end = i;
      ongoing.open = false;
      ongoing = undefined;
    }
    if (reason && !ongoing) {
      ongoing = { start: i, end: frames.length - 1, node, reason, open: true };
      result.push(ongoing);
    }
  }
  return result;
}
export function duration(frames: Frame[], event: Interval) {
  return (
    fixed(frames[event.end].Elapsed - frames[event.start].Elapsed, 1).replace(
      /\.0$/,
      "",
    ) + "s"
  );
}
export type Data = {
  frames: Frame[];
  values: number[][];
  issues: Interval[];
  cursor: number;
};
export type Transport = {
  playing: boolean;
  historical: boolean;
  speed: number;
  setSpeed: (s: number) => void;
  seek: (index: number, play?: boolean) => void;
  exit: () => void;
};
