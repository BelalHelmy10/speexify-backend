import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import router, { placementReportNotifier } from "../../src/routes/placementReports.js";
import { prisma } from "../../src/lib/prisma.js";
import { defaultReportContent, SKILLS } from "../../src/services/placementReportService.js";

const USERS = {
  10: { id: 10, role: "learner", name: "Mariam Hassan", email: "mariam@example.test", language: "ar" },
  11: { id: 11, role: "learner", name: "Ali", email: "ali@example.test", language: "en" },
  12: { id: 12, role: "learner", name: "Trial Learner", email: "trial@example.test", language: "en" },
  20: { id: 20, role: "teacher", name: "Coach One", email: "one@example.test", language: "en" },
  21: { id: 21, role: "teacher", name: "Coach Two", email: "two@example.test", language: "en" },
  30: { id: 30, role: "admin", name: "Nour Adel", email: "admin@example.test", language: "en" },
};
const HOUR = 3600000;
const ago = (hours) => new Date(Date.now() - hours * HOUR);

function setup({ sessions = [], trials = [], assessment = null } = {}) {
  const rows = new Map();
  const audits = [];
  let seq = 147;
  let clock = Date.now();
  const sent = [];
  // Every write gets its own timestamp, like a real updatedAt.
  const tick = () => new Date((clock += 5));
  const opts = { assessment, failAudit: false };

  const originals = {
    transaction: prisma.$transaction,
    user: { ...prisma.user }, pr: { ...prisma.placementReport }, audit: { ...prisma.audit },
    session: { ...prisma.session }, trial: { ...prisma.trialBooking },
    assessment: { ...prisma.assessmentSubmission }, notifier: { ...placementReportNotifier },
  };
  const person = (id) => (USERS[id] ? { ...USERS[id], isDisabled: false, passwordChangedAt: null } : null);
  const withPeople = (row) => row && { ...row, learner: person(row.learnerId), author: person(row.authorId) };
  const inOrder = (list) => list.sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0) || b.id - a.id);
  const matches = (row, where) =>
    (where.id === undefined || row.id === where.id) &&
    (where.status === undefined || row.status === where.status) &&
    (where.updatedAt === undefined || +row.updatedAt === +where.updatedAt) &&
    (where.learnerId === undefined ||
      (typeof where.learnerId === "object" ? where.learnerId.in.includes(row.learnerId) : row.learnerId === where.learnerId)) &&
    (!where.OR || where.OR.some((w) => Object.entries(w).every(([k, v]) => row[k] === v)));

  // A failed step undoes everything before it, as in a real transaction.
  prisma.$transaction = async (work) => {
    const savedRows = new Map([...rows].map(([k, v]) => [k, { ...v }]));
    const savedAudits = audits.length;
    try {
      return await work(prisma);
    } catch (e) {
      rows.clear();
      for (const [k, v] of savedRows) rows.set(k, v);
      audits.length = savedAudits;
      throw e;
    }
  };
  prisma.user.findUnique = async ({ where }) => person(where.id);
  prisma.user.findMany = async ({ where }) => where.id.in.map(person).filter((u) => u && u.role === where.role);
  prisma.assessmentSubmission.findFirst = async () => opts.assessment;
  prisma.session.findMany = async ({ where }) =>
    sessions.filter(
      (s) =>
        s.teacherId === where.teacherId &&
        s.type !== where.type.not &&
        s.status !== where.status.not &&
        s.startAt <= where.startAt.lte &&
        (!where.OR || s.userId === where.OR[0].userId || s.participants.some((p) => p.userId === where.OR[0].userId))
    );
  prisma.trialBooking.findMany = async ({ where }) =>
    trials.filter((b) => {
      if (b.trainerId !== where.trainerId) return false;
      if (where.learnerId === null) return b.learnerId === null && where.status.in.includes(b.status) && b.slot.startAt <= where.slot.startAt.lte;
      const learnerOk = typeof where.learnerId === "number" ? b.learnerId === where.learnerId : b.learnerId !== null;
      return learnerOk && where.OR.some((w) => b.status === w.status && (!w.slot || b.slot.startAt <= w.slot.startAt.lte));
    });
  prisma.audit.create = async ({ data }) => {
    if (opts.failAudit) throw new Error("made-up audit failure");
    audits.push({ ...data, createdAt: new Date(), actor: person(data.actorId) });
  };
  prisma.audit.findMany = async ({ where }) => audits.filter((a) => where.entityId.in.includes(a.entityId)).reverse();
  Object.assign(prisma.placementReport, {
    create: async ({ data }) => {
      const at = tick();
      const row = { id: ++seq, publishedAt: null, createdAt: at, updatedAt: at, ...data };
      rows.set(row.id, row);
      return { ...row };
    },
    findUnique: async ({ where }) => withPeople(rows.get(where.id)) || null,
    findMany: async ({ where }) => inOrder([...rows.values()].filter((r) => matches(r, where)).map(withPeople)),
    findFirst: async ({ where }) => inOrder([...rows.values()].filter((r) => matches(r, where)))[0] || null,
    updateMany: async ({ where, data }) => {
      const row = [...rows.values()].find((r) => matches(r, where));
      if (!row) return { count: 0 };
      rows.set(row.id, { ...row, ...data, updatedAt: tick() });
      return { count: 1 };
    },
    deleteMany: async ({ where }) => {
      const row = [...rows.values()].find((r) => matches(r, where));
      return { count: row && rows.delete(row.id) ? 1 : 0 };
    },
  });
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
    prisma.$transaction = originals.transaction;
    Object.assign(prisma.user, originals.user);
    Object.assign(prisma.placementReport, originals.pr);
    Object.assign(prisma.audit, originals.audit);
    Object.assign(prisma.session, originals.session);
    Object.assign(prisma.trialBooking, originals.trial);
    Object.assign(prisma.assessmentSubmission, originals.assessment);
    Object.assign(placementReportNotifier, originals.notifier);
  };
  const call = (method, path, userId, body, headers = {}) => {
    const req = request(app)[method](path).set({ "x-test-user": String(userId), ...headers });
    return body === undefined ? req : req.send(body);
  };
  const create = async (userId, learnerId, band = "B1.1", changes = {}) =>
    (await call("post", `/learners/${learnerId}/placement-reports`, userId, { content: { ...complete(band), ...changes } })).body.report;
  return { rows, audits, sent, opts, restore, call, create };
}

function complete(band) {
  const content = defaultReportContent(band);
  for (const skill of SKILLS) content.skills[skill] = band;
  return content;
}
const lesson = (over = {}) => ({
  teacherId: 20, type: "ONE_ON_ONE", status: "completed", startAt: ago(24), userId: 10, participants: [], ...over,
});
const trial = (over = {}) => ({ id: "t1", name: "Trial Learner", trainerId: 20, learnerId: 12, status: "COMPLETED", slot: { startAt: ago(24) }, ...over });

async function withApp(options, fn) {
  const t = setup(options);
  try {
    await fn(t);
  } finally {
    t.restore();
  }
}

test("defaults: staff get them with no skill levels filled in; learners don't", () =>
  withApp({}, async (t) => {
    for (const path of ["/placement-reports/defaults?band=B1.1", "/admin/placement-reports/defaults?band=B1.1"]) {
      const res = await t.call("get", path, 30);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.content.coachName, "Nour Adel");
      assert.equal(res.body.content.ar.levelName, "متوسط");
      assert.ok(Object.values(res.body.content.skills).every((v) => v === null), "the coach has to choose each skill");
    }
    assert.equal((await t.call("get", "/placement-reports/defaults?band=A1.1", 20)).statusCode, 200);
    assert.equal((await t.call("get", "/placement-reports/defaults?band=B3", 30)).statusCode, 400);
    assert.equal((await t.call("get", "/placement-reports/defaults?band=B1.1", 10)).statusCode, 403);
    assert.equal((await t.call("get", "/admin/placement-reports/defaults?band=B1.1", 20)).statusCode, 403, "old addresses stay admin-only");
  }));

test("draft → edit → publish: the learner sees it only once it's published, and is told once", () =>
  withApp({}, async (t) => {
    const content = complete("B1.1");
    content.en.description = "My own description.";
    const created = await t.call("post", "/admin/learners/10/placement-reports", 30, { content });
    assert.equal(created.statusCode, 201);
    const { id } = created.body.report;
    assert.equal(created.body.report.number.endsWith("-0148"), true);
    assert.equal((await t.call("get", "/me/placement-report", 10)).body.report, null);

    content.skills.speaking = "A2.2";
    const edited = await t.call("put", `/placement-reports/${id}`, 30, { content });
    assert.equal(edited.body.report.content.skills.speaking, "A2.2");

    const published = await t.call("post", `/placement-reports/${id}/publish`, 30);
    assert.equal(published.body.report.status, "published");
    assert.equal(published.body.notified, true);
    const again = await t.call("post", `/placement-reports/${id}/publish`, 30);
    assert.equal(again.statusCode, 200);
    assert.equal(again.body.notified, false);
    assert.equal(t.sent.length, 1);

    const mine = (await t.call("get", "/me/placement-report", 10)).body;
    assert.equal(mine.state, "published");
    assert.equal(mine.report.content.en.description, "My own description.");
    for (const key of ["author", "permissions", "history"]) assert.equal(key in mine.report, false, `learners don't get ${key}`);
    assert.equal((await t.call("get", "/me/placement-report", 11)).body.report, null, "another learner can't see it");
    const asLearner = await t.call("get", "/me/placement-report", 30, undefined, { "x-test-as": "10" });
    assert.equal(asLearner.body.report.id, id, "an admin viewing as the learner sees it");
  }));

test("a report can't reach the learner until every skill has a level", () =>
  withApp({}, async (t) => {
    const draft = await t.call("post", "/learners/10/placement-reports", 30, { content: defaultReportContent("A2.1") });
    assert.equal(draft.statusCode, 201, "a draft can be incomplete");
    const { id } = draft.body.report;
    const blocked = await t.call("post", `/placement-reports/${id}/publish`, 30);
    assert.equal(blocked.statusCode, 400);
    assert.equal(blocked.body.code, "REPORT_INCOMPLETE");
    assert.equal(blocked.body.details.length, 5);
    assert.equal(t.rows.get(id).status, "draft");
    assert.equal(t.sent.length, 0);

    await t.call("put", `/placement-reports/${id}`, 30, { content: complete("A2.1") });
    assert.equal((await t.call("post", `/placement-reports/${id}/publish`, 30)).statusCode, 200);
    const emptied = complete("A2.1");
    emptied.skills.writing = null;
    assert.equal((await t.call("put", `/placement-reports/${id}`, 30, { content: emptied })).statusCode, 400, "nor be emptied afterwards");
    assert.equal(t.rows.get(id).content.skills.writing, "A2.1");
  }));

test("the suggested level is never a guess, and works when there's already a report", () =>
  withApp({ assessment: { id: 5, cefr: "A2", score: 48, status: "reviewed", createdAt: ago(5), reviewMeta: { text: "private", placementResult: { sectionScores: { language: 50, reading: 40, listening: 60 } } } } }, async (t) => {
    await t.create(30, 10, "B1.1");
    let body = (await t.call("get", "/learners/10/placement-reports", 30)).body;
    assert.deepEqual(body.suggestion, { level: "A2", band: null, options: ["A2.1", "A2.2"] });
    assert.deepEqual(body.latestAssessment.sectionScores, { grammar: 50, reading: 40, listening: 60 });
    assert.equal(JSON.stringify(body.latestAssessment).includes("private"), false, "only scores, never the answers");

    t.opts.assessment = { ...t.opts.assessment, cefr: "A0" };
    body = (await t.call("get", "/learners/10/placement-reports", 30)).body;
    assert.equal(body.suggestion.band, "A0");
    t.opts.assessment = { ...t.opts.assessment, cefr: "A2", status: "awaiting_review" };
    body = (await t.call("get", "/learners/10/placement-reports", 30)).body;
    assert.equal(body.suggestion.level, null, "an unreviewed test suggests nothing");
  }));

test("learners get one clear state: not started, under review, preparing, published", () =>
  withApp({}, async (t) => {
    const state = async () => (await t.call("get", "/me/placement-report", 10)).body.state;
    assert.equal(await state(), "not_started");
    for (const status of ["submitted", "auto_scored", "awaiting_review"]) {
      t.opts.assessment = { status, createdAt: ago(1) };
      assert.equal(await state(), "under_review", status);
    }
    t.opts.assessment = { status: "reviewed", createdAt: ago(1) };
    assert.equal(await state(), "preparing");
    const report = await t.create(30, 10);
    assert.equal(await state(), "preparing", "a draft changes nothing for the learner");
    await t.call("post", `/placement-reports/${report.id}/publish`, 30);
    assert.equal(await state(), "published");
  }));

test("hiding an old report and showing it again doesn't replace a newer one or notify twice", () =>
  withApp({}, async (t) => {
    const old = await t.create(30, 10, "A1.1");
    await t.call("post", `/placement-reports/${old.id}/publish`, 30);
    t.rows.get(old.id).publishedAt = ago(48);
    const newer = await t.create(30, 10, "A2.1");
    await t.call("post", `/placement-reports/${newer.id}/publish`, 30);
    assert.equal(t.sent.length, 2);

    assert.equal((await t.call("post", `/placement-reports/${old.id}/unpublish`, 30)).body.report.status, "draft");
    assert.equal((await t.call("post", `/placement-reports/${old.id}/unpublish`, 30)).statusCode, 200, "hiding twice is fine");
    const shown = await t.call("post", `/placement-reports/${old.id}/publish`, 30);
    assert.equal(shown.body.notified, false);
    assert.equal(shown.body.report.isCurrent, false);
    assert.equal(t.sent.length, 2);
    assert.equal((await t.call("get", "/me/placement-report", 10)).body.report.band, "A2.1");
    const list = (await t.call("get", "/learners/10/placement-reports", 30)).body.reports;
    assert.deepEqual(list.filter((r) => r.isCurrent).map((r) => r.band), ["A2.1"]);
  }));

test("a coach can write and publish for a learner they taught, signed with their own name", () =>
  withApp({ sessions: [lesson()] }, async (t) => {
    const report = await t.create(20, 10, "A2.1", { coachName: "Someone Else" });
    assert.equal(report.content.coachName, "Coach One");
    assert.deepEqual(report.permissions, { view: true, edit: true, publish: true, hide: false, delete: true });
    const edited = await t.call("put", `/placement-reports/${report.id}`, 20, { content: { ...complete("A2.2"), coachName: "Someone Else" } });
    assert.equal(edited.body.report.content.coachName, "Coach One");
    assert.equal((await t.call("post", `/placement-reports/${report.id}/publish`, 20)).statusCode, 200);
    assert.equal((await t.call("get", "/me/placement-report", 10)).body.report.band, "A2.2");
    assert.equal(t.sent.length, 1);

    await t.call("post", `/placement-reports/${report.id}/unpublish`, 20);
    const del = await t.call("delete", `/placement-reports/${report.id}`, 20);
    assert.equal(del.statusCode, 403, "a coach can't delete a report the learner has seen");
    assert.equal((await t.call("delete", `/placement-reports/${report.id}`, 30)).statusCode, 200, "an admin can");
  }));

test("no session with the learner means no access, whatever the reason", async () => {
  const cases = {
    "never taught them": [],
    "another coach's session": [lesson({ teacherId: 21 })],
    "cancelled session": [lesson({ status: "canceled" })],
    "session that hasn't started": [lesson({ status: "scheduled", startAt: ago(-2) })],
    "staff training": [lesson({ type: "TRAINING", userId: null, participants: [{ userId: 10, status: "attended" }] })],
    "learner left the group": [lesson({ userId: null, participants: [{ userId: 10, status: "canceled" }] })],
    "learner missed it": [lesson({ userId: null, participants: [{ userId: 10, status: "no_show" }] })],
    "session owner missed it": [lesson({ participants: [{ userId: 10, status: "no_show" }] })],
    "only a classmate was there": [lesson({ userId: null, participants: [{ userId: 11, status: "attended" }, { userId: 10, status: "excused" }] })],
  };
  for (const [name, sessions] of Object.entries(cases)) {
    await withApp({ sessions }, async (t) => {
      const report = await t.create(30, 10);
      await t.call("post", `/placement-reports/${report.id}/publish`, 30);
      const before = JSON.stringify(t.rows.get(report.id));
      const tries = [
        ["get", "/learners/10/placement-reports"],
        ["post", "/learners/10/placement-reports", { content: complete("A1.1") }],
        ["put", `/placement-reports/${report.id}`, { content: complete("A1.1") }],
        ["post", `/placement-reports/${report.id}/publish`, {}],
        ["post", `/placement-reports/${report.id}/unpublish`, {}],
        ["delete", `/placement-reports/${report.id}`],
      ];
      for (const [method, path, body] of tries) {
        assert.equal((await t.call(method, path, 20, body)).statusCode, 403, `${name}: ${method} ${path}`);
      }
      assert.equal(JSON.stringify(t.rows.get(report.id)), before, name);
      assert.equal(t.rows.size, 1, name);
      const listed = (await t.call("get", "/placement-reports/learners", 20)).body.learners.map((l) => l.id);
      assert.equal(listed.includes(10), false, `${name}: not listed either`);
    });
  }
});

test("coaches can't tell whether a learner or report they can't open exists", () =>
  withApp({}, async (t) => {
    const report = await t.create(30, 10);
    const real = await t.call("get", "/learners/10/placement-reports", 20);
    const missing = await t.call("get", "/learners/999/placement-reports", 20);
    assert.deepEqual([real.statusCode, real.body], [missing.statusCode, missing.body]);
    const realReport = await t.call("put", `/placement-reports/${report.id}`, 20, {});
    const missingReport = await t.call("put", "/placement-reports/9999", 20, {});
    assert.deepEqual([realReport.statusCode, realReport.body], [missingReport.statusCode, missingReport.body]);
    assert.equal((await t.call("get", "/learners/999/placement-reports", 30)).statusCode, 404);
    assert.equal((await t.call("get", "/learners/20/placement-reports", 30)).statusCode, 404, "reports are for learners only");
  }));

test("group lessons count for the learners who were there", () =>
  withApp({ sessions: [lesson({ type: "GROUP", userId: null, participants: [{ userId: 10, status: "attended" }, { userId: 11, status: "booked" }, { userId: 12, status: "no_show" }] })] }, async (t) => {
    const ids = (await t.call("get", "/placement-reports/learners", 20)).body.learners.map((l) => l.id).sort();
    assert.deepEqual(ids, [10, 11]);
    for (const [learner, status] of [[10, 200], [11, 200], [12, 403]]) {
      assert.equal((await t.call("get", `/learners/${learner}/placement-reports`, 20)).statusCode, status, `learner ${learner}`);
    }
  }));

test("a trial gives access only to its coach, after it starts, and once an admin has linked it", async () => {
  const cases = [
    ["linked and completed", {}, 200],
    ["linked, confirmed and started", { status: "CONFIRMED", slot: { startAt: ago(0.1) } }, 200],
    ["linked but not started", { status: "CONFIRMED", slot: { startAt: ago(-5) } }, 403],
    ["linked but never confirmed", { status: "RESERVED" }, 403],
    ["learner didn't come", { status: "NO_SHOW" }, 403],
    ["cancelled", { status: "CANCELLED" }, 403],
    ["another coach's trial", { trainerId: 21 }, 403],
    ["not linked to an account", { learnerId: null }, 403],
  ];
  for (const [name, over, expected] of cases) {
    await withApp({ trials: [trial(over)] }, async (t) => {
      assert.equal((await t.call("get", "/learners/12/placement-reports", 20)).statusCode, expected, name);
      const write = await t.call("post", "/learners/12/placement-reports", 20, { content: complete("A1.1") });
      assert.equal(write.statusCode, expected === 200 ? 201 : 403, name);
      const list = (await t.call("get", "/placement-reports/learners", 20)).body;
      assert.equal(list.learners.some((l) => l.id === 12 && l.via === "trial"), expected === 200, name);
      if (over.learnerId === null) {
        assert.deepEqual(list.unlinkedTrials.map((u) => Object.keys(u)), [["id", "name", "startAt"]], "no phone number");
      }
    });
  }
});

test("two coaches of one learner: read each other's published reports, never change them or see drafts", () =>
  withApp({ sessions: [lesson(), lesson({ teacherId: 21 })] }, async (t) => {
    const report = await t.create(20, 10, "A2.1");
    const seenBy = async (id) => (await t.call("get", "/learners/10/placement-reports", id)).body.reports;
    assert.equal((await seenBy(21)).length, 0, "another coach's draft is hidden");
    assert.equal((await t.call("put", `/placement-reports/${report.id}`, 21, { content: complete("C1.1") })).statusCode, 403);

    await t.call("post", `/placement-reports/${report.id}/publish`, 20);
    const [shared] = await seenBy(21);
    assert.equal(shared.author.name, "Coach One");
    assert.deepEqual(shared.permissions, { view: true, edit: false, publish: false, hide: false, delete: false });
    assert.deepEqual(shared.history, [], "the history is for people who can manage the report");
    assert.equal((await t.call("put", `/placement-reports/${report.id}`, 21, { content: complete("C1.1") })).statusCode, 403);
    assert.equal((await t.call("post", `/placement-reports/${report.id}/unpublish`, 21, {})).statusCode, 403);
    assert.equal(t.rows.get(report.id).band, "A2.1");
    assert.equal(t.rows.get(report.id).status, "published");
    assert.equal((await t.call("put", `/placement-reports/${report.id}`, 30, { content: complete("A2.2") })).statusCode, 200, "an admin can correct it");
  }));

test("a coach loses access when the record behind it changes, even to their own report", async () => {
  const sessions = [lesson()];
  await withApp({ sessions }, async (t) => {
    const report = await t.create(20, 10);
    sessions[0].status = "canceled";
    assert.equal((await t.call("post", `/placement-reports/${report.id}/publish`, 20, {})).statusCode, 403);
    assert.equal(t.rows.get(report.id).status, "draft");
    assert.equal((await t.call("post", `/placement-reports/${report.id}/publish`, 30, {})).statusCode, 200);
  });
});

test("saving or publishing an out-of-date copy is refused, so nobody's changes are lost", () =>
  withApp({ sessions: [lesson()] }, async (t) => {
    const report = await t.create(20, 10, "A2.1");
    const opened = report.updatedAt;
    const admin = await t.call("put", `/placement-reports/${report.id}`, 30, { content: complete("A2.2"), expectedUpdatedAt: opened });
    assert.equal(admin.statusCode, 200);

    const stale = await t.call("put", `/placement-reports/${report.id}`, 20, { content: complete("C1.1"), expectedUpdatedAt: opened });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.body.code, "REPORT_CHANGED");
    assert.equal((await t.call("post", `/placement-reports/${report.id}/publish`, 20, { expectedUpdatedAt: opened })).statusCode, 409);
    assert.equal(t.rows.get(report.id).band, "A2.2");
    assert.equal(t.sent.length, 0);
    assert.equal((await t.call("post", `/placement-reports/${report.id}/publish`, 20, { expectedUpdatedAt: admin.body.report.updatedAt })).statusCode, 200);
    assert.equal((await t.call("put", `/placement-reports/${report.id}`, 20, { content: complete("A2.2"), expectedUpdatedAt: "nope" })).statusCode, 400);
  }));

test("every change is recorded with who and what, but never the report's wording", () =>
  withApp({ sessions: [lesson()] }, async (t) => {
    const report = await t.create(20, 10, "A2.1");
    const content = complete("A2.2");
    content.en.note = "A private remark";
    await t.call("put", `/placement-reports/${report.id}`, 30, { content: { ...content, coachName: "Coach One" } });
    await t.call("put", `/placement-reports/${report.id}`, 30, { content: { ...content, coachName: "Coach One" } });
    await t.call("post", `/placement-reports/${report.id}/publish`, 20);
    await t.call("post", `/placement-reports/${report.id}/unpublish`, 20);
    await t.call("post", `/placement-reports/${report.id}/publish`, 20);
    assert.deepEqual(
      t.audits.map((a) => [a.action.replace("placement_report_", ""), a.actorId]),
      [["create", 20], ["update", 30], ["publish", 20], ["hide", 20], ["republish", 20]],
      "saving with no changes isn't recorded"
    );
    const update = t.audits[1].meta;
    assert.equal(update.previousBand, "A2.1");
    assert.equal(update.band, "A2.2");
    assert.ok(update.changed.includes("band") && update.changed.includes("en.note"));
    assert.equal(JSON.stringify(t.audits.map((a) => a.meta)).includes("private remark"), false);

    const [seen] = (await t.call("get", "/learners/10/placement-reports", 20)).body.reports;
    assert.deepEqual(seen.history.map((h) => [h.action, h.by]).slice(-2), [["update", "Nour Adel"], ["create", "Coach One"]]);
  }));

test("if the history can't be saved, the change isn't saved and the learner isn't told", () =>
  withApp({}, async (t) => {
    const report = await t.create(30, 10);
    t.opts.failAudit = true;
    assert.equal((await t.call("post", `/placement-reports/${report.id}/publish`, 30)).statusCode, 500);
    assert.equal(t.rows.get(report.id).status, "draft");
    assert.equal(t.sent.length, 0);
    assert.equal((await t.call("delete", `/placement-reports/${report.id}`, 30)).statusCode, 500);
    assert.ok(t.rows.has(report.id));
    assert.equal((await t.call("post", "/learners/10/placement-reports", 30, { content: complete("A1.1") })).statusCode, 500);
    assert.equal(t.rows.size, 1);
  }));

test("bad content is rejected, published reports can't be deleted, learners can't write or list", () =>
  withApp({}, async (t) => {
    const content = complete("A2.1");
    assert.equal((await t.call("post", "/learners/10/placement-reports", 30, { content: { ...content, band: "Z9" } })).statusCode, 400);
    assert.equal((await t.call("post", "/learners/10/placement-reports", 10, { content })).statusCode, 403);
    assert.equal((await t.call("post", "/admin/learners/10/placement-reports", 20, { content })).statusCode, 403);
    assert.equal((await t.call("get", "/placement-reports/learners", 10)).statusCode, 403);
    assert.equal((await t.call("post", "/learners/99/placement-reports", 30, { content })).statusCode, 404);

    const { id } = await t.create(30, 10);
    await t.call("post", `/placement-reports/${id}/publish`, 30);
    assert.equal((await t.call("delete", `/placement-reports/${id}`, 30)).statusCode, 409);
    await t.call("post", `/placement-reports/${id}/unpublish`, 30);
    assert.equal((await t.call("delete", `/placement-reports/${id}`, 30)).statusCode, 200);
    assert.equal(t.rows.size, 0);
  }));

test("a coach's list shows their learners with the current level and their own draft", () =>
  withApp({ sessions: [lesson(), lesson({ userId: 11, startAt: ago(2) }), lesson({ teacherId: 21 })] }, async (t) => {
    const published = await t.create(21, 10, "A2.1");
    await t.call("post", `/placement-reports/${published.id}/publish`, 21);
    await t.create(20, 11, "B1.1");
    const { learners } = (await t.call("get", "/placement-reports/learners", 20)).body;
    assert.deepEqual(learners.map((l) => [l.id, l.current?.band || null, l.hasDraft]), [[11, null, true], [10, "A2.1", false]]);
    const viewing = await t.call("get", "/placement-reports/learners", 30, undefined, { "x-test-as": "20" });
    assert.equal(viewing.body.learners.length, 2, "an admin viewing as the coach sees the coach's list");
    assert.equal((await t.call("get", "/placement-reports/learners", 30)).statusCode, 403);
  }));
