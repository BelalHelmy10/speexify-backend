import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import router from "../../src/routes/sessions/learner.js";
import { prisma } from "../../src/lib/prisma.js";

test("a learner can tell the coach they'll be late, once, near the start only", async () => {
  const originals = {
    user: prisma.user.findUnique,
    session: prisma.session.findUnique,
    create: prisma.notification.create,
  };
  const startAt = new Date(Date.now() + 20 * 60_000);
  let session = { id: 42, title: "Travel English", status: "scheduled", startAt, userId: null, teacherId: 20, participants: [{ userId: 10, status: "booked" }] };
  const created = [];

  prisma.user.findUnique = async ({ where }) => ({
    id: where.id,
    name: where.id === 10 ? "Mariam" : "Coach",
    email: "x@example.test",
    role: where.id === 20 ? "teacher" : "learner",
    isDisabled: false,
    passwordChangedAt: null,
  });
  prisma.session.findUnique = async () => session;
  prisma.notification.create = async ({ data }) => {
    if (created.some((n) => n.deliveryKey === data.deliveryKey)) {
      const error = new Error("dup");
      error.code = "P2002";
      throw error;
    }
    const row = { id: created.length + 1, ...data };
    created.push(row);
    return row;
  };

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { user: { id: Number(req.headers["x-test-user"] || 10) } };
    next();
  });
  app.use(router);

  try {
    const ok = await request(app).post("/sessions/42/running-late").set("x-test-user", "10").send({ minutes: 10 });
    assert.equal(ok.statusCode, 200);
    assert.equal(created.length, 1);
    assert.equal(created[0].userId, 20);
    assert.equal(created[0].type, "learner_running_late");
    assert.match(created[0].body, /Mariam will be about 10 minutes late for "Travel English"/);

    const bad = await request(app).post("/sessions/42/running-late").set("x-test-user", "10").send({ minutes: 7 });
    assert.equal(bad.statusCode, 400);

    const stranger = await request(app).post("/sessions/42/running-late").set("x-test-user", "11").send({ minutes: 5 });
    assert.equal(stranger.statusCode, 403);

    session = { ...session, startAt: new Date(Date.now() + 5 * 60 * 60_000) };
    const tooEarly = await request(app).post("/sessions/42/running-late").set("x-test-user", "10").send({ minutes: 5 });
    assert.equal(tooEarly.statusCode, 409);
  } finally {
    prisma.user.findUnique = originals.user;
    prisma.session.findUnique = originals.session;
    prisma.notification.create = originals.create;
  }
});
