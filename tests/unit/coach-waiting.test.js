import test from "node:test";
import assert from "node:assert/strict";
import { notifyCoachWaiting } from "../../src/services/coachWaiting.js";

const now = new Date("2026-12-16T17:05:00Z");
const session = (overrides = {}) => ({ id: 7, userId: 10, teacherId: 20, participants: [{ userId: 10, status: "booked" }], ...overrides });
const fresh = new Date(now.getTime() - 20_000);

function run({ sessions = [session()], signals = [{ sessionId: 7, userId: 20, state: "joined" }], lobby = [], sent = [], learners = [{ id: 10 }] } = {}) {
  const notices = [];
  const db = {
    session: { findMany: async () => sessions },
    classroomMonitorSignal: { findMany: async ({ where }) => signals.map((s) => ({ updatedAt: fresh, ...s })).filter((s) => s.updatedAt >= where.updatedAt.gte) },
    classroomLobbyEntry: { findMany: async () => lobby },
    user: { findMany: async () => learners },
    notification: { findMany: async () => sent.map((deliveryKey) => ({ deliveryKey })) },
  };
  return notifyCoachWaiting({ db, now, notify: async (n) => notices.push(n) }).then((count) => ({ count, notices }));
}

test("the coach is in and the learner isn't: they hear once", async () => {
  const { count, notices } = await run();
  assert.equal(count, 1);
  assert.deepEqual(notices[0].deliveryKey, "coach-waiting:7:10");
  assert.equal(notices[0].title, "مدرّبك مستنيك | Your coach is waiting");
  assert.equal(notices[0].data.sessionId, 7);
  assert.equal((await run({ sent: ["coach-waiting:7:10"] })).count, 0, "once per session");
});

test("nobody is told when the coach isn't in, or the learner is in, joining or waiting", async () => {
  for (const options of [
    { signals: [] },
    { signals: [{ sessionId: 7, userId: 20, state: "left" }] },
    { signals: [{ sessionId: 7, userId: 20, state: "joined", updatedAt: new Date(now.getTime() - 5 * 60_000) }] },
    { signals: [{ sessionId: 7, userId: 20, state: "joined" }, { sessionId: 7, userId: 10, state: "joined" }] },
    { signals: [{ sessionId: 7, userId: 20, state: "joined" }, { sessionId: 7, userId: 10, state: "connecting" }] },
    { lobby: [{ sessionId: 7, userId: 10 }] },
    { sent: ["running-late:7:10"] },
    { sessions: [session({ participants: [{ userId: 10, status: "no_show" }] })] },
    { learners: [] },
  ]) {
    assert.equal((await run(options)).count, 0, JSON.stringify(options));
  }
});

test("a learner let into the classroom earlier isn't told, even with no presence report (older app versions)", async () => {
  // The admission is recorded for every join; the fake db returns what the query asks for.
  let asked;
  const notices = [];
  const db = {
    session: { findMany: async () => [session()] },
    classroomMonitorSignal: { findMany: async () => [{ sessionId: 7, userId: 20, state: "joined", updatedAt: fresh }] },
    classroomLobbyEntry: { findMany: async ({ where }) => { asked = where.status; return [{ sessionId: 7, userId: 10 }]; } },
    user: { findMany: async () => [{ id: 10 }] },
    notification: { findMany: async () => [] },
  };
  assert.equal(await notifyCoachWaiting({ db, now, notify: async (n) => notices.push(n) }), 0);
  assert.deepEqual(asked, { in: ["WAITING", "ADMITTED"] });
});

test("lessons that moved to Google Meet are never picked up", async () => {
  let where;
  await notifyCoachWaiting({ now, notify: async () => {}, db: { session: { findMany: async (query) => ((where = query.where), []) } } });
  assert.equal(where.backupMeetingUrl, null);
});
