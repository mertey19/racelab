import type { Frame } from "../model";
export const colors = ["var(--ice)", "var(--hot)", "var(--sage)"];
export const fixed = (value: number, decimals = 2) =>
  value.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
export const time = (value: number) => fixed(value).padStart(5, "0");
export function rates(frames: Frame[]) {
  return frames.map((frame, i) => {
    const previous = frames[i - 1];
    const elapsedSeconds = frame.Elapsed - (previous?.Elapsed ?? 0);
    return frame.Nodes.map((node, nodeIndex) => {
      if (elapsedSeconds <= 0 || (!previous && frame.Seq > 1)) return 0;
      return Math.max(
        0,
        (node.Total - (previous?.Nodes[nodeIndex]?.Total ?? 0)) /
          elapsedSeconds,
      );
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
  for (const [i, frame] of frames.entries()) {
    const failedNode = frame.Nodes.find((node) => !node.Healthy);
    const reason = failedNode ? "offline" : frame.Fault;
    const node =
      failedNode?.Name ??
      (reason === "redis"
        ? "Redis"
        : reason === "pause"
          ? "Workers"
          : reason === "database"
            ? "PostgreSQL"
            : (frame.Nodes[frame.FaultTarget]?.Name ?? "Fault"));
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
