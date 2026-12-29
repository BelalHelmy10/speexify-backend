import test from "node:test";
import assert from "node:assert/strict";
import { learnerNames, readTeacherWeek } from "../../src/services/teacherCalendar.js";

const learner = (id, name) => ({ id, name, email: `learner${id}@example.test`, role: "learner" });
const coach = { id: 1, name: "Coach One", avatarUrl: null };
const second = { id: 2, name: "Coach Two", role: "teacher", email: "two@example.test" };

test("a lesson lists each learner once and leaves coaches out", () => {
  const omar = learner(5, "Omar");
  const session = {
    user: omar,
    participants: [{ user: omar }, { user: learner(6, "  ") }, { user: second }],
  };
  assert.equal(learnerNames(session), "Omar, learner6@example.test");
  assert.equal(learnerNames({ user: null, participants: [] }), null);
});

test("the week names the learner and links the session for lessons and trials", async () => {
  const session = (extra) => ({
    title: "English session",
    isTrial: false,
    status: "scheduled",
    startAt: new Date("2026-12-28T08:00:00Z"),
    endAt: new Date("2026-12-28T09:00:00Z"),
    teacherId: 1,
    teacher: coach,
    user: learner(5, "Omar"),
    trialBooking: null,
    participants: [],
    ...extra,
  });
  const results = [
    [coach, second],
    [],
    [
      session({ id: 10, participants: [{ userId: 2, user: second }] }),
      session({ id: 11, isTrial: true, user: learner(7, "Mona") }),
    ],
    [],
  ];
  const model = { findMany: () => null };
  const db = {
    user: model,
    availability: model,
    session: model,
    trialBooking: model,
    $transaction: async () => results,
  };
  const { events } = await readTeacherWeek("2026-12-27", db);
  assert.deepEqual(
    events.map((e) => [e.id, e.teacherId, e.kind, e.name, e.sessionId, e.title, e.start]),
    [
      ["s10", 1, "class", "Omar", 10, "English session", "2026-12-28 10:00"],
      ["p10-2", 2, "class", "Omar", 10, "English session", "2026-12-28 10:00"],
      ["s11", 1, "trial", "Mona", 11, "English session", "2026-12-28 10:00"],
    ],
  );
});
