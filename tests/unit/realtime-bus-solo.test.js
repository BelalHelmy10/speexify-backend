import test from "node:test";
import assert from "node:assert/strict";
import {
  SOLO_RECHECK_MS,
  recordPublishReceivers,
  shouldPublishRealtime,
} from "../../src/services/realtimeBus.js";

test("stops publishing while this server is the only subscriber, then probes again", () => {
  recordPublishReceivers(1, 1_000);
  assert.equal(shouldPublishRealtime(1_000 + SOLO_RECHECK_MS - 1), false);
  assert.equal(shouldPublishRealtime(1_000 + SOLO_RECHECK_MS), true);
});

test("keeps publishing when another server is listening", () => {
  recordPublishReceivers(2, 5_000);
  assert.equal(shouldPublishRealtime(5_001), true);
});

test("keeps publishing if Redis gives no usable count", () => {
  recordPublishReceivers(undefined, 9_000);
  assert.equal(shouldPublishRealtime(9_001), true);
});

test("keeps publishing when nobody, not even this server, heard the message", () => {
  recordPublishReceivers(0, 12_000);
  assert.equal(shouldPublishRealtime(12_001), true);
});
