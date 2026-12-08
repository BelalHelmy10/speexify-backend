import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import router from "../../src/routes/sessions/admin/listRoutes.js";
import { prisma } from "../../src/lib/prisma.js";

const sessions = [
  { id: 31, title: "Zebra", startAt: "2026-12-08T08:00:00Z", createdAt: "2026-12-01", teacher: { name: "Zoe" } },
  { id: 11, title: "Alpha", startAt: "2026-12-09T08:00:00Z", createdAt: "2026-12-05", teacher: { name: "Ada" } },
  { id: 12, title: "Alpha", startAt: "2026-12-09T08:00:00Z", createdAt: "2026-12-05", teacher: { name: "Ada" } },
  { id: 45, title: "Middle", startAt: "2026-12-07T08:00:00Z", createdAt: "2026-12-08", teacher: { name: "Zoe" } },
  { id: 50, title: "Omega", startAt: "2026-12-10T08:00:00Z", createdAt: "2026-12-06", teacher: null },
  { id: 51, title: "Beta", startAt: "2026-12-10T09:00:00Z", createdAt: "2026-11-01", teacher: null },
].map(session => ({ ...session, type: "ONE_ON_ONE", participants: [] }));

// Model the database's orderBy/take/skip contract independently of the route.
function compareBy(left, right, rule) {
  const [field, value] = Object.entries(rule)[0];
  if (typeof value === "object" && !value.sort) return compareBy(left?.[field], right?.[field], value);
  const direction = typeof value === "string" ? value : value.sort;
  const a = left?.[field] ?? null;
  const b = right?.[field] ?? null;
  if (a === b) return 0;
  if (a === null) return value.nulls === "last" ? 1 : -1;
  if (b === null) return value.nulls === "last" ? -1 : 1;
  return (a < b ? -1 : 1) * (direction === "desc" ? -1 : 1);
}

test("admin session sorting covers all results before pagination and stays stable for ties", async (t) => {
  const original = { user: prisma.user.findUnique, list: prisma.session.findMany, count: prisma.session.count };
  const calls = [];
  prisma.user.findUnique = async ({ where }) => ({ id: where.id, role: "admin", isDisabled: false, passwordChangedAt: null });
  prisma.session.findMany = async (query) => {
    calls.push(query);
    return [...sessions].sort((a, b) => {
      for (const rule of query.orderBy) {
        const comparison = compareBy(a, b, rule);
        if (comparison) return comparison;
      }
      return 0;
    }).slice(query.skip, query.skip + query.take);
  };
  prisma.session.count = async () => sessions.length;
  t.after(() => {
    prisma.user.findUnique = original.user;
    prisma.session.findMany = original.list;
    prisma.session.count = original.count;
  });

  const app = express();
  app.use((req, _res, next) => { req.session = { user: { id: 99 } }; next(); });
  app.use(router);

  const cases = [
    ["", [45, 31, 11, 12, 50, 51]],
    ["start_asc", [45, 31, 11, 12, 50, 51]],
    ["start_desc", [51, 50, 12, 11, 31, 45]],
    ["title_asc", [11, 12, 51, 45, 50, 31]],
    ["title_desc", [31, 50, 45, 51, 11, 12]],
    ["teacher_asc", [11, 12, 45, 31, 50, 51]],
    ["teacher_desc", [45, 31, 11, 12, 50, 51]],
    ["created_desc", [45, 50, 12, 11, 31, 51]],
    ["created_asc", [51, 31, 11, 12, 50, 45]],
    ["invalid_sort", [45, 31, 11, 12, 50, 51]],
  ];
  for (const [sort, expected] of cases) {
    await t.test(sort || "earliest first by default", async () => {
      const ids = [];
      for (const offset of [0, 2, 4]) {
        const res = await request(app).get("/admin/sessions").query({ sort, limit: 2, offset });
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.total, sessions.length);
        ids.push(...res.body.items.map(session => session.id));
      }
      assert.deepEqual(ids, expected);
      assert.equal(new Set(ids).size, sessions.length, "no rows skipped or repeated between pages");
    });
  }

  await request(app).get("/admin/sessions?sort=title_asc&type=GROUP&teacherId=7&from=2026-12-01&limit=25&offset=50").expect(200);
  const query = calls.at(-1);
  assert.equal(query.where.type, "GROUP");
  assert.ok(query.where.AND.some(condition => condition.startAt?.gte instanceof Date));
  assert.ok(query.where.AND.some(condition => condition.OR?.some(item => item.teacherId === 7)));
  assert.equal(query.take, 25);
  assert.equal(query.skip, 50);
});
