import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotEntitlements, fulfillmentTerms } from '../../src/services/packageEntitlements.js';
test('payment fulfillment preserves purchased terms after package edits', () => {
  const pkg = {title:'Original', sessionsPerPack:12, durationMin:60};
  const entitlements = snapshotEntitlements(pkg);
  pkg.sessionsPerPack = 4; pkg.durationMin = 30; pkg.title = 'Changed';
  assert.deepEqual(fulfillmentTerms({pricingSnapshot:{entitlements}}, pkg),
    {version:1,lessonType:null,title:'Original',sessionsTotal:12,minutesPerSession:60,validityDays:365});
});
test('invalid snapshots fail rather than falling back to modified terms', () => {
  assert.throws(() => fulfillmentTerms({pricingSnapshot:{entitlements:{version:1}}}, {}));
});

test("one-on-one packs offer 60 or 30 minutes; groups keep their length", async () => {
  const { sessionLengthOptions } = await import("../../src/services/packageEntitlements.js");
  assert.deepEqual(sessionLengthOptions({ lessonType: "ONE_ON_ONE", durationMin: 60 }), [60, 30]);
  assert.deepEqual(sessionLengthOptions({ lessonType: null, catalogKey: "1on1-12", durationMin: 60 }), [60, 30]);
  assert.deepEqual(sessionLengthOptions({ lessonType: "GROUP", catalogKey: "group-12", durationMin: 90 }), [90]);
  assert.deepEqual(sessionLengthOptions({ lessonType: "ONE_ON_ONE", durationMin: null }), []);
});

test("choosing 30 minutes doubles the sessions in the snapshot", async () => {
  const { snapshotEntitlements } = await import("../../src/services/packageEntitlements.js");
  const pkg = { title: "Professional", lessonType: "ONE_ON_ONE", catalogKey: "1on1-12", sessionsPerPack: 12, durationMin: 60 };
  assert.equal(snapshotEntitlements(pkg).sessionsTotal, 12);
  assert.equal(snapshotEntitlements(pkg, 60).sessionsTotal, 12);
  const short = snapshotEntitlements(pkg, 30);
  assert.equal(short.sessionsTotal, 24);
  assert.equal(short.minutesPerSession, 30);
});

test("lengths a pack does not offer are refused", async () => {
  const { snapshotEntitlements } = await import("../../src/services/packageEntitlements.js");
  const oneOnOne = { title: "Starter", lessonType: "ONE_ON_ONE", sessionsPerPack: 4, durationMin: 60 };
  const group = { title: "Group Starter", lessonType: "GROUP", sessionsPerPack: 4, durationMin: 90 };
  assert.throws(() => snapshotEntitlements(oneOnOne, 45), { code: "SESSION_LENGTH_UNAVAILABLE" });
  assert.throws(() => snapshotEntitlements(group, 45), { code: "SESSION_LENGTH_UNAVAILABLE" });
});
