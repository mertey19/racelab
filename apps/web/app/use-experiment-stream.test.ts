import { expect, it } from "vitest";
import type { Frame } from "./model";
import {
  appendSample,
  mergeHistory,
  shouldAcceptFrame,
} from "./use-experiment-stream";
const sample = (Seq: number, ID = "A", Completed = 0) =>
  ({ Seq, ID, Completed, Events: Array(64).fill({}) }) as Frame;
it("retains live changes within a tick and ignores older sequences", () => {
  const live = appendSample([sample(5)], sample(5, "A", 7));
  expect(live).toHaveLength(1);
  expect(appendSample(live, sample(4))).toBe(live);
  expect(
    mergeHistory([sample(5), sample(2), sample(4, "B")], live).map((f) => [
      f.Seq,
      f.Completed,
    ]),
  ).toEqual([
    [2, 0],
    [5, 7],
  ]);
  expect(appendSample(live, sample(1, "B")).map((f) => f.ID)).toEqual(["B"]);
  expect(appendSample(live, sample(0, ""))).toEqual([]);
});
it("bounds both restored frames and their events", () => {
  const list = mergeHistory(
    Array.from({ length: 700 }, (_, i) => sample(i)),
    [sample(700)],
  );
  expect(list).toHaveLength(600);
  expect(list[0].Events).toHaveLength(12);
  expect(appendSample(list, sample(701))).toHaveLength(600);
});
it("skips duplicate terminal frames but renders late settlements and new runs", () => {
  const last = { ...sample(3), State: "stopped" };
  expect(shouldAcceptFrame(last, { ...last })).toBe(false);
  expect(shouldAcceptFrame(last, { ...last, Seq: 4, Confirmed: 1 })).toBe(true);
  expect(shouldAcceptFrame(last, sample(0, "B"))).toBe(true);
  expect(shouldAcceptFrame(last, sample(2))).toBe(false);
  const live = { ...last, State: "running" };
  expect(shouldAcceptFrame(live, { ...live, Completed: 2 })).toBe(true);
  expect(shouldAcceptFrame(live, last)).toBe(true);
});
