import test from "node:test";
import assert from "node:assert/strict";
import { weeklyCounts } from "../../src/routes/sessions/learner.js";

test("weekly counts cover the last 12 weeks and skip missed sessions", () => {
  const now = new Date("2026-12-12T12:00:00Z");
  const weeks = weeklyCounts(
    [
      { startAt: "2026-12-10T17:00:00Z", participants: [{ status: "attended" }] },
      { startAt: "2026-12-08T17:00:00Z" },
      { startAt: "2026-12-03T17:00:00Z", participants: [{ status: "no_show" }] },
      { startAt: "2026-11-26T17:00:00Z", participants: [{ status: "excused" }] },
      { startAt: "2026-06-01T17:00:00Z" },
    ],
    now
  );
  assert.equal(weeks.length, 12);
  assert.deepEqual(weeks.map((w) => w.count), [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 2]);
  assert.ok(Date.parse(weeks[0].weekStart) < Date.parse(weeks[11].weekStart));
});
