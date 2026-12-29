// Who may use the lesson maker's addresses: teachers and admins, never learners.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { prisma } from "../../src/lib/prisma.js";
import { lessonMakerRouter } from "../../src/routes/lessonMaker.js";

const USERS = { 1: { id: 1, role: "admin" }, 7: { id: 7, role: "teacher" }, 9: { id: 9, role: "learner" } };

test("lesson maker addresses", async (t) => {
  const real = prisma.user.findUnique;
  prisma.user.findUnique = async ({ where }) => USERS[where.id] || null;
  t.after(() => { prisma.user.findUnique = real; });
  const asked = [];
  const maker = { overview: async (who) => { asked.push(who); return { ok: true }; }, library: async (who) => { asked.push(who); return []; }, decide: async (id, body, who) => ({ id, ...body, who }) };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { id: Number(req.headers["x-user"]) }, asUserId: Number(req.headers["x-as"]) || undefined, destroy: (cb) => cb?.() }; next(); });
  app.use(lessonMakerRouter(maker));
  const get = (path, user, as) => request(app).get(path).set("x-user", String(user)).set("x-as", String(as || ""));

  assert.equal((await get("/lesson-maker", 9)).status, 403);
  assert.equal((await get("/lesson-maker/library", 9)).status, 403);
  assert.equal((await get("/lesson-maker", 7)).status, 200);
  assert.equal((await get("/admin/lesson-maker", 7)).status, 403);
  assert.equal((await get("/admin/lesson-maker", 1)).status, 200);
  assert.deepEqual((await get("/lesson-maker/library", 1)).body, { lessons: [] });
  assert.equal((await get("/lesson-maker", 1, 7)).status, 200, "an admin viewing as a teacher");
  assert.equal((await get("/lesson-maker", 1, 9)).status, 403, "an admin viewing as a learner");
  assert.deepEqual(asked, [{ id: 7, admin: false }, { id: 1, admin: true }, { id: 1, admin: true }, { id: 7, admin: false }]);
  assert.equal((await request(app).post("/lesson-maker/abcdefghij12/decide").set("x-user", "7").send({ share: "yes" })).status, 400);
});
