// Lesson updates through the real classroom socket: sign-in, room admission,
// event rules and delivery. Only the database is a stand-in. The measured
// times have no network in them: they show the server's own share.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { WebSocket } from "ws";

process.env.WS_AUTH_ENABLED = "true";

const SESSION_ID = 42;
const TEACHER = 20;
const LEARNERS = [10, 11];

async function startClassroom() {
  const [{ setupWebRtcSignaling }, { createWsAuthToken }, { prisma }] = await Promise.all([
    import("../../src/webrtcSignaling/setup.js"),
    import("../../src/webrtcSignaling/token.js"),
    import("../../src/lib/prisma.js"),
  ]);
  const messages = new Map();
  const replaced = [];
  const replace = (target, name, value) => {
    replaced.push([target, name, target[name]]);
    target[name] = value;
  };
  replace(prisma, "$transaction", (queries) => Promise.all(queries));
  replace(prisma.user, "findUnique", async ({ where }) => ({
    id: where.id, name: `User ${where.id}`, role: where.id === TEACHER ? "teacher" : "learner", isDisabled: false,
  }));
  replace(prisma.session, "findUnique", async () => ({
    id: SESSION_ID, userId: null, teacherId: TEACHER, status: "scheduled", endAt: null, classroomState: {},
    participants: LEARNERS.map((userId) => ({ userId, status: "booked" })),
  }));
  replace(prisma.classroomLobbyEntry, "findUnique", async () => ({ status: "ADMITTED" }));
  replace(prisma.classroomMessage, "findUnique", async ({ where }) => messages.get(where.id) || null);

  const server = http.createServer();
  const signaling = setupWebRtcSignaling(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const sockets = [];

  async function join(userId) {
    const token = createWsAuthToken({ userId });
    const value = typeof token === "string" ? token : token.token;
    const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws/classroom?token=${encodeURIComponent(value)}`);
    sockets.push(ws);
    const events = [];
    const waiters = new Set();
    ws.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      const incoming = message.type !== "signal" ? [message]
        : message.data?.type === "BATCH" ? message.data.events : [message.data];
      for (const event of incoming) events.push({ event, at: performance.now() });
      for (const check of waiters) check();
    });
    await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const waitFor = (count, matches, ms = 5000) => new Promise((resolve, reject) => {
      const found = () => events.filter(({ event }) => matches(event));
      const timer = setTimeout(() => { waiters.delete(check); reject(new Error(`got ${found().length} of ${count}`)); }, ms);
      const check = () => {
        if (found().length < count) return;
        clearTimeout(timer);
        waiters.delete(check);
        resolve(found());
      };
      waiters.add(check);
      check();
    });
    ws.send(JSON.stringify({ type: "join", roomId: String(SESSION_ID) }));
    await waitFor(1, (event) => event.type === "joined");
    return { ws, events, waitFor, send: (data) => ws.send(JSON.stringify({ type: "signal", signalType: "classroom-event", data })) };
  }

  return {
    join,
    messages,
    async stop() {
      for (const ws of sockets) ws.terminate();
      signaling?.shutdown?.();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      for (const [target, name, value] of replaced.reverse()) target[name] = value;
    },
  };
}

test("unmute invitations reach the classroom with the real teacher identity and learners cannot forge them", async () => {
  const classroom = await startClassroom();
  try {
    const teacher = await classroom.join(TEACHER);
    const sara = await classroom.join(LEARNERS[0]);
    const omar = await classroom.join(LEARNERS[1]);
    sara.send({ type: "BATCH", events: [
      { type: "MODERATION_UNMUTE_REQUEST", targetUserId: "all", _from: { userId: TEACHER, role: "teacher" } },
      { type: "RAISE_HAND", isRaised: true },
    ] });
    await teacher.waitFor(1, event => event.type === "RAISE_HAND");
    assert.equal(omar.events.filter(({ event }) => event.type === "MODERATION_UNMUTE_REQUEST").length, 0);
    teacher.send({ type: "MODERATION_UNMUTE_REQUEST", targetUserId: String(LEARNERS[0]) });
    teacher.send({ type: "MODERATION_UNMUTE_REQUEST", targetUserId: "all" });
    for (const person of [sara, omar]) {
      const received = await person.waitFor(2, event => event.type === "MODERATION_UNMUTE_REQUEST");
      assert.deepEqual(received.map(({ event }) => event.targetUserId), [LEARNERS[0], "all"]);
      assert.ok(received.every(({ event }) => event._from.userId === TEACHER && event._from.role === "teacher"));
    }
  } finally {
    await classroom.stop();
  }
});

const percentile = (values, p) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))];

test("100 messages and 100 page changes all arrive, in order, for everyone", async (t) => {
  const classroom = await startClassroom();
  try {
    const teacher = await classroom.join(TEACHER);
    const learners = [await classroom.join(LEARNERS[0]), await classroom.join(LEARNERS[1])];
    const sentAt = new Map();

    for (let index = 0; index < 100; index += 1) {
      const id = `m${index}`;
      classroom.messages.set(id, {
        id, sessionId: SESSION_ID, senderId: TEACHER, senderRole: "teacher", senderName: "Teacher",
        body: `Saved text ${index}`, visibility: "public", deletedAt: null, createdAt: new Date(),
      });
      sentAt.set(id, performance.now());
      teacher.send({ type: "CHAT_MESSAGE", message: { id, text: "not the saved text" } });
      sentAt.set(`page${index}`, performance.now());
      teacher.send({ type: "SET_RESOURCE", resourceId: `page${index}` });
      // A fast teacher, still below the server's rate limit.
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    const delays = [];
    for (const learner of learners) {
      const chat = await learner.waitFor(100, (event) => event.type === "CHAT_MESSAGE");
      const pages = await learner.waitFor(100, (event) => event.type === "SET_RESOURCE");
      assert.deepEqual(chat.map(({ event }) => event.text), Array.from({ length: 100 }, (_, i) => `Saved text ${i}`));
      assert.deepEqual(pages.map(({ event }) => event.resourceId), Array.from({ length: 100 }, (_, i) => `page${i}`));
      for (const { event, at } of chat) delays.push(at - sentAt.get(event.message.id));
      for (const { event, at } of pages) delays.push(at - sentAt.get(event.resourceId));
    }
    const p95 = percentile(delays, 0.95);
    t.diagnostic(`server delivery without a network: median ${percentile(delays, 0.5).toFixed(1)} ms, 95th percentile ${p95.toFixed(1)} ms, ${delays.length} deliveries`);
    assert.ok(p95 < 250, `95th percentile was ${p95.toFixed(1)} ms`);
  } finally {
    await classroom.stop();
  }
});

test("someone who reconnects receives updates again, exactly once", async () => {
  const classroom = await startClassroom();
  try {
    const teacher = await classroom.join(TEACHER);
    const first = await classroom.join(LEARNERS[0]);
    const closed = new Promise((resolve) => first.ws.once("close", resolve));
    first.ws.terminate();
    await closed;
    const second = await classroom.join(LEARNERS[0]);
    for (let index = 0; index < 20; index += 1) teacher.send({ type: "SET_RESOURCE", resourceId: `after${index}` });
    await second.waitFor(20, (event) => event.type === "SET_RESOURCE");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(second.events.filter(({ event }) => event.type === "SET_RESOURCE").length, 20);
  } finally {
    await classroom.stop();
  }
});

test("the new call messages carry their real sender, and the server enforces who may lower a hand", async () => {
  const classroom = await startClassroom();
  try {
    const teacher = await classroom.join(TEACHER);
    const [sara, omar] = [await classroom.join(LEARNERS[0]), await classroom.join(LEARNERS[1])];

    // Anyone can say these, but never as someone else.
    for (const type of ["VIDEO_LEAVING", "CALL_CHECK", "CALL_CHECK_REPLY", "SCREEN_RTC_MOVED"]) {
      sara.send({ type, participantId: "tile", shareId: "s", peer: "p", _from: { userId: TEACHER, role: "teacher" } });
      const [{ event }] = await teacher.waitFor(1, (item) => item.type === type);
      assert.deepEqual(event._from, { userId: LEARNERS[0], role: "learner" }, type);
    }
    // The presenter's id in the screen room reaches viewers unchanged.
    teacher.send({ type: "SCREEN_RTC_START", shareId: "s1", peer: "p", bridgeId: "abcd1234" });
    const [{ event: start }] = await omar.waitFor(1, (item) => item.type === "SCREEN_RTC_START");
    assert.equal(start.bridgeId, "abcd1234");

    // Omar cannot lower Sara's hand or change the page; the teacher can.
    omar.send({ type: "RAISE_HAND", isRaised: false, userName: "Sara", targetUserId: LEARNERS[0] });
    omar.send({ type: "SET_RESOURCE", resourceId: "not-allowed" });
    teacher.send({ type: "RAISE_HAND", isRaised: false, userName: "Sara", targetUserId: LEARNERS[0] });
    teacher.send({ type: "SET_RESOURCE", resourceId: "allowed" });
    await sara.waitFor(1, (item) => item.type === "SET_RESOURCE");
    const seen = sara.events.map(({ event }) => event);
    assert.deepEqual(seen.filter((item) => item.type === "SET_RESOURCE").map((item) => item.resourceId), ["allowed"]);
    assert.deepEqual(seen.filter((item) => item.type === "RAISE_HAND").map((item) => item._from.userId), [TEACHER]);
  } finally {
    await classroom.stop();
  }
});
