import assert from "node:assert/strict";
import test from "node:test";
import { assertRecovery } from "../integration/metrics.mjs";
const frame = {
  Nodes: [{}, { Healthy: true, Name: "app-02" }],
  RecoveryNode: "app-02",
  RecoveryCode: 200,
  RecoveryStarted: "2026-01-01T00:00:01.100Z",
  FaultCleared: "2026-01-01T00:00:01.000Z",
  RecoveryMS: 15.4,
};
for (const value of [null, undefined, NaN, Infinity, -1, "15", 0, 15.4]) {
  test("recovery " + typeof value + " " + value, () => {
    const check = () => assertRecovery({ ...frame, RecoveryMS: value }, 1);
    if (value === 0 || value === 15.4) assert.doesNotThrow(check);
    else assert.throws(check);
  });
}
test("recovery requires the affected node, success and post-removal start", () => {
  for (const patch of [
    { RecoveryNode: "app-01" },
    { RecoveryCode: 500 },
    { RecoveryCode: null },
    { RecoveryStarted: frame.FaultCleared },
    { FaultCleared: null },
    { Nodes: [{}, { Name: "app-02", Healthy: 1 }] },
  ]) {
    assert.throws(() => assertRecovery({ ...frame, ...patch }, 1));
  }
});
