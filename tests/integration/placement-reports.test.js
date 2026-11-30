import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import router, { placementReportNotifier } from "../../src/routes/placementReports.js";
import { prisma } from "../../src/lib/prisma.js";
import { defaultReportContent } from "../../src/services/placementReportService.js";

const USERS = {
  10: { id: 10, role: "learner", name: "Mariam Hassan", email: "mariam@example.test", language: "ar" },
  11: { id: 11, role: "learner", name: "Ali", email: "ali@example.test", language: "en" },
  30: { id: 30, role: "admin", name: "Nour Adel", email: "admin@example.test", language: "en" },
};

function setup() {
  const rows = new Map();
  let seq = 147;
  const sent = [];
  const originals = {
    userFindUnique: prisma.user.findUnique,
    assessmentFindFirst: prisma.assessmentSubmission.findFirst,
    pr: { ...prisma.placementReport },
    notifier: { ...placementReportNotifier },
  };
  const withLearner = (row) => row && { ...row, learner: USERS[row.learnerId] };
  prisma.user.findUnique = async ({ where }) =>
    USERS[where.id] ? { ...USERS[where.id], isDisabled: false, passwordChangedAt: null } : null;
  prisma.assessmentSubmission.findFirst = async () => ({ id: 5, cefr: "B1.1", score: 64, status: "reviewed", createdAt: new Date() });
  prisma.placementReport.create = async ({ data }) => {
    const row = { id: ++seq, publishedAt: null, createdAt: new Date(), updatedAt: new Date(), ...data };
    rows.set(row.id, row);
    return row;
  };
  prisma.placementReport.findUnique = async ({ where }) => rows.get(where.id) || null;
  prisma.placementReport.findMany = async ({ where }) => [...rows.values()].filter((r) => r.learnerId === where.learnerId).reverse();
  prisma.placementReport.findFirst = async ({ where }) =>
    [...rows.values()]
      .filter((r) => r.learnerId === where.learnerId && r.status === where.status)
      .sort((a, b) => b.publishedAt - a.publishedAt)[0] || null;
  prisma.placementReport.update = async ({ where, data }) => {
    rows.set(where.id, { ...rows.get(where.id), ...data, updatedAt: new Date() });
    return withLearner(rows.get(where.id));
  };
  prisma.placementReport.delete = async ({ where }) => rows.delete(where.id);
  placementReportNotifier.published = async (args) => sent.push(args);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { user: { id: Number(req.headers["x-test-user"]) } };
    if (req.headers["x-test-as"]) req.session.asUserId = Number(req.headers["x-test-as"]);
    next();
  });
  app.use(router);
  const restore = () => {
    prisma.user.findUnique = originals.userFindUnique;
    prisma.assessmentSubmission.findFirst = originals.assessmentFindFirst;
    Object.assign(prisma.placementReport, originals.pr);
    Object.assign(placementReportNotifier, originals.notifier);
  };
  const as = (userId, extra = {}) => ({ "x-test-user": String(userId), ...extra });
  return { app, rows, sent, restore, as };
}

test("admin gets default wording for a band; learners can't", async () => {
  const t = setup();
  try {
    const res = await request(t.app).get("/admin/placement-reports/defaults?band=B1.1").set(t.as(30));
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.content.band, "B1.1");
    assert.equal(res.body.content.coachName, "Nour Adel");
    assert.equal(res.body.content.en.levelName, "Intermediate");
    assert.equal(res.body.content.ar.levelName, "متوسط");
    assert.ok(res.body.phrases.strengths.length > 0);

    assert.equal((await request(t.app).get("/admin/placement-reports/defaults?band=B3").set(t.as(30))).statusCode, 400);
    assert.equal((await request(t.app).get("/admin/placement-reports/defaults?band=B1.1").set(t.as(10))).statusCode, 403);
  } finally {
    t.restore();
  }
});

test("draft → edit → publish: the learner sees it only once it's published, and is told once", async () => {
  const t = setup();
  try {
    const content = defaultReportContent("B1.1", { coachName: "Nour Adel" });
    content.en.description = "My own description.";
    content.ar.strengths = ["فهم المحادثات اليومية"];

    const created = await request(t.app).post("/admin/learners/10/placement-reports").set(t.as(30)).send({ content });
    assert.equal(created.statusCode, 201);
    const id = created.body.report.id;
    assert.equal(created.body.report.status, "draft");
    assert.equal(created.body.report.number.endsWith("-0148"), true);
    assert.equal(t.rows.get(id).authorId, 30);

    const hidden = await request(t.app).get("/me/placement-report").set(t.as(10));
    assert.equal(hidden.body.report, null);

    content.skills.speaking = "A2.2";
    const edited = await request(t.app).put(`/admin/placement-reports/${id}`).set(t.as(30)).send({ content });
    assert.equal(edited.statusCode, 200);
    assert.equal(edited.body.report.content.skills.speaking, "A2.2");

    const published = await request(t.app).post(`/admin/placement-reports/${id}/publish`).set(t.as(30));
    assert.equal(published.body.report.status, "published");
    assert.equal(t.sent.length, 1);
    assert.equal(t.sent[0].learner.id, 10);

    await request(t.app).post(`/admin/placement-reports/${id}/publish`).set(t.as(30));
    assert.equal(t.sent.length, 1, "publishing again doesn't notify again");

    const mine = await request(t.app).get("/me/placement-report").set(t.as(10));
    assert.equal(mine.statusCode, 200);
    assert.equal(mine.body.report.band, "B1.1");
    assert.equal(mine.body.report.learner.name, "Mariam Hassan");
    assert.equal(mine.body.report.content.en.description, "My own description.");

    const other = await request(t.app).get("/me/placement-report").set(t.as(11));
    assert.equal(other.body.report, null, "another learner can't see it");

    const asLearner = await request(t.app).get("/me/placement-report").set(t.as(30, { "x-test-as": "10" }));
    assert.equal(asLearner.body.report.id, id, "an admin viewing as the learner sees it");

    const list = await request(t.app).get("/admin/learners/10/placement-reports").set(t.as(30));
    assert.equal(list.body.reports.length, 1);
    assert.equal(list.body.latestAssessment.cefr, "B1.1");
  } finally {
    t.restore();
  }
});

test("bad content is rejected, published reports can't be deleted, learners can't write", async () => {
  const t = setup();
  try {
    const content = defaultReportContent("A2.1");
    const bad = await request(t.app).post("/admin/learners/10/placement-reports").set(t.as(30)).send({ content: { ...content, band: "Z9" } });
    assert.equal(bad.statusCode, 400);

    const forbidden = await request(t.app).post("/admin/learners/10/placement-reports").set(t.as(10)).send({ content });
    assert.equal(forbidden.statusCode, 403);

    const missing = await request(t.app).post("/admin/learners/99/placement-reports").set(t.as(30)).send({ content });
    assert.equal(missing.statusCode, 404);

    const created = await request(t.app).post("/admin/learners/10/placement-reports").set(t.as(30)).send({ content });
    const id = created.body.report.id;
    await request(t.app).post(`/admin/placement-reports/${id}/publish`).set(t.as(30));
    assert.equal((await request(t.app).delete(`/admin/placement-reports/${id}`).set(t.as(30))).statusCode, 409);

    const unpublished = await request(t.app).post(`/admin/placement-reports/${id}/unpublish`).set(t.as(30));
    assert.equal(unpublished.body.report.status, "draft");
    assert.equal((await request(t.app).get("/me/placement-report").set(t.as(10))).body.report, null);
    assert.equal((await request(t.app).delete(`/admin/placement-reports/${id}`).set(t.as(30))).statusCode, 200);
    assert.equal(t.rows.size, 0);
  } finally {
    t.restore();
  }
});
