import assert from "node:assert/strict";

export function nonnegative(value) {
  return Number.isFinite(value) && value >= 0;
}

// Preserve sub-millisecond ordering when the gateway routes immediately
// after removal. JavaScript dates alone truncate the fractional seconds.
function instant(value) {
  assert.equal(typeof value, "string");
  const match = value.match(
    /^(.*T\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/,
  );
  assert.ok(match, "invalid recovery timestamp");
  return (
    BigInt(Date.parse(match[1] + match[3])) * 1000000n +
    BigInt((match[2] ?? "").padEnd(9, "0"))
  );
}

export function assertRecovery(frame, target) {
  const node = frame.Nodes[target];
  assert.equal(node?.Healthy, true);
  assert.ok(nonnegative(frame.RecoveryMS), "missing or invalid recovery time");
  assert.ok(
    node.Name && frame.RecoveryNode === node.Name,
    "wrong recovery target",
  );
  assert.ok(
    Number.isInteger(frame.RecoveryCode) &&
      frame.RecoveryCode >= 200 &&
      frame.RecoveryCode < 300,
    "no successful response",
  );
  assert.ok(
    instant(frame.RecoveryStarted) > instant(frame.FaultCleared),
    "request began before recovery",
  );
}
