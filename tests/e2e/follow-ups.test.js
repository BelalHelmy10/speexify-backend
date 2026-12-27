// Runs the Follow-ups page's server side against a real PostgreSQL database.
// It only runs on a local database named speexify_test (the one CI creates),
// so it can never touch real data.
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import express from "express";
import request from "supertest";

function disposableDatabase() {
  try {
    const url = new URL(process.env.DATABASE_URL || "");
    return ["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname === "/speexify_test";
  } catch {
    return false;
  }
}

test("follow-ups: list, history, free session suggestions and privacy on real PostgreSQL", { skip: !disposableDatabase() }, async (t) => {
  const { prisma } = await import("../../src/lib/prisma.js");
  const { default: router } = await import("../../src/routes/admin/followUpsRoutes.js");
  const { anonymizeUserForPrivacyDeletion } = await import("../../src/services/privacyService.js");
  const userIds = [], slotIds = [], packageIds = [];
  const before = new Set((await prisma.followUp.findMany({ select: { id: true } })).map((r) => r.id));
  t.after(async () => {
    await prisma.followUp.deleteMany({ where: { id: { notIn: [...before] } } });
    await prisma.audit.deleteMany({ where: { actorId: { in: userIds } } });
    await prisma.trialBooking.deleteMany({ where: { slotId: { in: slotIds } } });
    await prisma.trialSlot.deleteMany({ where: { id: { in: slotIds } } });
    await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.userPackage.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.package.deleteMany({ where: { id: { in: packageIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
  });
  const hours = (n) => new Date(Date.now() + n * 3600000);
  const stamp = String(Date.now()).slice(-6);
  const mobile = (n) => `010${stamp}${String(n).padStart(2, "0")}`;
  const makeUser = async (role, over = {}) => {
    const user = await prisma.user.create({ data: { role, name: `QA ${role}`, email: `${randomBytes(8).toString("hex")}@example.test`, hashedPassword: "test-only", ...over } });
    userIds.push(user.id);
    return user;
  };
  const makeTrial = async (name, phone, startAt, over = {}) => {
    const slot = await prisma.trialSlot.create({ data: { startAt, endAt: new Date(+startAt + 1800000) } });
    slotIds.push(slot.id);
    return prisma.trialBooking.create({ data: { tokenHash: randomBytes(16).toString("hex"), slotId: slot.id, name, phone, status: "COMPLETED", ...over } });
  };
  const admin = await makeUser("admin");
  const coach = await makeUser("teacher");

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { id: Number(req.headers["x-test-user"]) }, destroy: (cb) => cb?.() }; next(); });
  app.use(router);
  const send = (method, url, body, user = admin.id) => request(app)[method](url).set("x-test-user", String(user)).send(body);

  // Only admins, and that is checked before anything else.
  assert.equal((await send("get", "/admin/follow-ups", undefined, coach.id)).status, 403);
  assert.equal((await send("post", "/admin/follow-ups", {}, coach.id)).status, 403);

  // A name is enough; a local Egyptian mobile gets its country code.
  assert.equal((await send("post", "/admin/follow-ups", { name: "  " })).status, 400);
  const plain = await send("post", "/admin/follow-ups", { name: "Only a name" });
  assert.equal(plain.status, 201);
  assert.equal(plain.body.item.state, "open");
  assert.deepEqual(plain.body.item.entries.map((e) => e.kind), ["added"]);
  const unclear = await send("post", "/admin/follow-ups", { name: "Gulf", phone: "0501234567" });
  assert.equal(unclear.status, 400);
  assert.equal(unclear.body.code, "PHONE_COUNTRY_CODE");
  assert.equal((await send("post", "/admin/follow-ups", { name: "Bad day", nextContactOn: "2026-02-31" })).status, 400);
  const sara = (await send("post", "/admin/follow-ups", { name: "Sara", phone: mobile(1), reason: "price", note: "Asked for less", interest: 2, nextContactOn: "2027-01-05" })).body.item;
  assert.equal(sara.phone, `+2${mobile(1)}`);
  assert.equal(sara.nextContactOn, "2027-01-05");

  // Updates keep the history and move people between the tabs.
  const talked = await send("post", `/admin/follow-ups/${sara.id}/updates`, { kind: "talked", note: "Will ask", nextContactOn: "2027-01-12" });
  assert.equal(talked.body.item.nextContactOn, "2027-01-12");
  assert.equal(talked.body.item.entries[0].note, "Will ask");
  const started = await send("post", `/admin/follow-ups/${sara.id}/updates`, { kind: "started", nextContactOn: "2027-01-20" });
  assert.equal(started.body.item.state, "started");
  assert.equal(started.body.item.nextContactOn, null);
  const reopened = await send("post", `/admin/follow-ups/${sara.id}/reopen`);
  assert.equal(reopened.body.item.state, "open");
  assert.equal((await send("post", `/admin/follow-ups/${sara.id}/reopen`)).status, 404);
  assert.deepEqual(reopened.body.item.entries.map((e) => e.kind), ["reopened", "started", "talked", "added"]);
  const edited = await send("patch", `/admin/follow-ups/${sara.id}`, { note: "New note", phone: null });
  assert.equal(edited.body.item.note, "New note");
  assert.equal(edited.body.item.phone, null);
  assert.equal(edited.body.item.reason, "price");
  assert.equal((await send("patch", `/admin/follow-ups/${sara.id}`, { state: "started" })).status, 400);

  // Free sessions: who is suggested, and who isn't.
  const pack = await prisma.package.create({ data: { title: "QA pack" } });
  packageIds.push(pack.id);
  const buyer = await makeUser("learner", { phone: mobile(12) });
  await prisma.userPackage.create({ data: { userId: buyer.id, packageId: pack.id, title: "QA pack", sessionsTotal: 4 } });
  const missed = await makeUser("learner"), direct = await makeUser("learner", { name: "Direct", phone: `+2${mobile(16)}` });
  await prisma.session.create({ data: { title: "Trial", isTrial: true, userId: missed.id, startAt: hours(-30), endAt: hours(-29), participants: { create: { userId: missed.id, status: "no_show" } } } });
  await prisma.session.create({ data: { title: "Trial", isTrial: true, userId: direct.id, startAt: hours(-40), endAt: hours(-39), participants: { create: { userId: direct.id } } } });
  const reem = await makeTrial("Reem", `+2${mobile(10)}`, hours(-48));
  await makeTrial("Reem again", `+2${mobile(10)}`, hours(-96));
  await makeTrial("Bought by phone", `+2${mobile(12)}`, hours(-48));
  await makeTrial("Did not come", `+2${mobile(13)}`, hours(-48), { status: "NO_SHOW" });
  await makeTrial("Not yet", `+2${mobile(14)}`, hours(48), { status: "CONFIRMED" });
  await makeTrial("Long ago", `+2${mobile(15)}`, hours(-24 * 90));
  const tamer = await makeTrial("Tamer", `+2${mobile(17)}`, hours(-60));
  const suggested = async () => (await send("get", "/admin/follow-ups")).body.suggestions.filter((s) => s.phone?.includes(stamp)).map((s) => s.name);
  assert.deepEqual(await suggested(), ["Direct", "Reem", "Tamer"]);

  const key = `trial:${reem.id}`;
  const added = await Promise.all([1, 2].map(() => send("post", "/admin/follow-ups", { name: "Reem", phone: reem.phone, suggestionKey: key })));
  assert.deepEqual(added.map((r) => r.status).sort(), [201, 409]);
  const reemItem = added.find((r) => r.status === 201).body.item;
  assert.deepEqual(reemItem.entries.map((e) => e.kind), ["added", "free_session"]);
  assert.equal((await send("post", "/admin/follow-ups/skip", { suggestionKey: `trial:${tamer.id}` })).status, 200);
  assert.deepEqual(await suggested(), ["Direct"]);
  assert.equal((await send("delete", `/admin/follow-ups/${reemItem.id}`)).status, 200);
  assert.equal((await send("delete", `/admin/follow-ups/${reemItem.id}`)).status, 404);
  assert.equal((await prisma.followUp.findUnique({ where: { sourceKey: key } })).phone, null);
  const names = (await send("get", "/admin/follow-ups")).body.items.map((i) => i.name);
  assert.ok(names.includes("Sara") && !names.includes("Tamer") && !names.includes("Deleted"));

  // Deleting an account deletes the team's notes about that person.
  await send("post", "/admin/follow-ups", { name: "Direct", phone: mobile(16) });
  await anonymizeUserForPrivacyDeletion({ userId: direct.id });
  assert.equal(await prisma.followUp.count({ where: { phone: `+2${mobile(16)}` } }), 0);
});
