import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import router from "../../src/routes/sessions/admin/listRoutes.js";
import { prisma } from "../../src/lib/prisma.js";
import { findTrialJoin } from "../../src/services/trialJoinLinks.js";

test("admins get each free session's no-sign-in learner link; other sessions get none", async () => {
  const originals = {
    userFindUnique: prisma.user.findUnique,
    sessionFindMany: prisma.session.findMany,
    sessionCount: prisma.session.count,
  };
  const learner = { id: 7, name: "Omar", email: "o@example.test", phone: null, role: "learner", language: "en" };
  const base = { type: "ONE_ON_ONE", userId: 7, user: learner, teacher: null, trainingAdmin: null, participants: [] };
  const queries = [];
  prisma.user.findUnique = async ({ where }) => ({ id: where.id, role: "admin", email: "a@example.test", isDisabled: false, passwordChangedAt: null });
  prisma.session.findMany = async (query) => {
    queries.push(query);
    return [
      { ...base, id: 41, isTrial: true, status: "scheduled", trialBooking: { locale: "ar" } },
      { ...base, id: 42, isTrial: true, status: "scheduled", trialBooking: null },
      { ...base, id: 43, isTrial: true, status: "completed", trialBooking: { locale: "ar" } },
      { ...base, id: 44, isTrial: false, status: "scheduled", trialBooking: null },
      { ...base, id: 45, isTrial: true, status: "scheduled", user: { ...learner, role: "teacher" }, trialBooking: null },
    ];
  };
  prisma.session.count = async () => 5;
  try {
    const app = express();
    app.use((req, _res, next) => { req.session = { user: { id: 99 } }; next(); });
    app.use(router);
    const res = await request(app).get("/admin/sessions");
    assert.equal(res.statusCode, 200);
    const links = Object.fromEntries(res.body.items.map((item) => [item.id, item.learnerJoinLink]));

    // Arabic booking → Arabic page; otherwise the learner's own language.
    assert.match(links[41], /\/ar\/join#token=41-7-[A-Za-z0-9_-]{43}&s=shared$/);
    assert.match(links[42], /[^r]\/join#token=42-7-[A-Za-z0-9_-]{43}&s=shared$/);
    // Finished, paid, or not a learner's: no link.
    assert.equal(links[43], null);
    assert.equal(links[44], null);
    assert.equal(links[45], null);
    // Every coming session has each person's own link; a finished one has none.
    const own = Object.fromEntries(res.body.items.map((item) => [item.id, item.personLinks]));
    assert.match(own[44][0].url, /\/go\/44-7-[\w-]{16}\?s=shared$/);
    assert.deepEqual([own[44][0].name, own[44][0].role, own[43].length], ["Omar", "learner", 0]);
    // The booking itself is only read for its language, not sent back.
    assert.equal("trialBooking" in res.body.items[0], false);
    assert.deepEqual(queries[0].include.trialBooking, { select: { locale: true } });

    // The link is the real one: it opens session 41 for learner 7.
    const token = new URLSearchParams(links[41].split("#")[1]).get("token");
    const db = {
      session: { findUnique: async () => ({ id: 41, isTrial: true, status: "scheduled", userId: 7, startAt: new Date(Date.now() + 3600_000), endAt: null, participants: [] }) },
      user: { findUnique: async () => ({ ...learner, isDisabled: false, deletedAt: null }) },
    };
    const join = await findTrialJoin(token, { db });
    assert.equal(join.session?.id, 41);
    assert.equal(join.user?.id, 7);
  } finally {
    prisma.user.findUnique = originals.userFindUnique;
    prisma.session.findMany = originals.sessionFindMany;
    prisma.session.count = originals.sessionCount;
  }
});
