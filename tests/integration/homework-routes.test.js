import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import router, { homeworkNotifier } from "../../src/routes/homework.js";
import { prisma } from "../../src/lib/prisma.js";
import { listHomeworkTemplates } from "../../src/services/homeworkService.js";

// Users: 10 learner, 11 other learner, 20 teacher, 21 other teacher, 30 admin
const USERS = {
  10: { id: 10, role: "learner", name: "Nour", email: "nour@example.test" },
  11: { id: 11, role: "learner", name: "Ali", email: "ali@example.test" },
  20: { id: 20, role: "teacher", name: "Sara", email: "sara@example.test" },
  21: { id: 21, role: "teacher", name: "Omar", email: "omar@example.test" },
  30: { id: 30, role: "admin", name: "Admin", email: "admin@example.test" },
};

function makeSession(overrides = {}) {
  return {
    id: 42,
    title: "Trial session",
    type: "ONE_ON_ONE",
    status: "completed",
    startAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    userId: 10,
    teacherId: 20,
    resourcesUsed: [{ id: "resource-speexify-trial-b1-first-impressions-lesson" }],
    participants: [],
    user: USERS[10],
    ...overrides,
  };
}

function setup({ session = makeSession(), reports = [] } = {}) {
  const rows = new Map();
  let seq = 0;
  const sent = { assigned: [], submitted: [], reviewed: [] };
  const withRelations = (row) =>
    row && {
      ...row,
      session: row.sessionId ? { id: row.sessionId, title: session.title, startAt: session.startAt } : null,
      learner: USERS[row.learnerId],
      teacher: row.teacherId ? USERS[row.teacherId] : null,
    };
  const matches = (row, where = {}) =>
    Object.entries(where).every(([key, cond]) => {
      if (cond && typeof cond === "object" && "in" in cond) return cond.in.includes(row[key]);
      return row[key] === cond;
    });

  const originals = {
    userFindUnique: prisma.user.findUnique,
    sessionFindUnique: prisma.session.findUnique,
    sessionFindFirst: prisma.session.findFirst,
    hw: { ...prisma.homeworkAssignment },
    reportFindMany: prisma.placementReport.findMany,
    notifier: { ...homeworkNotifier },
  };

  prisma.user.findUnique = async ({ where }) => ({ ...USERS[where.id], isDisabled: false, passwordChangedAt: null });
  prisma.session.findUnique = async () => session;
  prisma.session.findFirst = async () => ({ startAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000) });
  prisma.homeworkAssignment.create = async ({ data }) => {
    for (const r of rows.values()) {
      if (r.sessionId === data.sessionId && r.learnerId === data.learnerId && r.templateId === data.templateId) {
        throw Object.assign(new Error("unique"), { code: "P2002" });
      }
    }
    const row = {
      id: `hw${++seq}`,
      status: "ASSIGNED",
      answers: {},
      answersVersion: 0,
      completedTasks: 0,
      teacherComments: {},
      autoScore: null,
      lastActivityAt: null,
      submittedAt: null,
      reviewedAt: null,
      createdAt: new Date(),
      ...data,
    };
    rows.set(row.id, row);
    return withRelations(row);
  };
  prisma.homeworkAssignment.findUnique = async ({ where }) => withRelations(rows.get(where.id) || null);
  prisma.homeworkAssignment.findMany = async ({ where }) => [...rows.values()].filter((r) => matches(r, where)).map(withRelations);
  prisma.homeworkAssignment.updateMany = async ({ where, data }) => {
    const row = rows.get(where.id);
    if (!row || !matches(row, where)) return { count: 0 };
    const next = { ...row, ...data };
    if (data.answersVersion?.increment) next.answersVersion = row.answersVersion + data.answersVersion.increment;
    rows.set(row.id, next);
    return { count: 1 };
  };
  prisma.homeworkAssignment.update = async ({ where, data }) => {
    rows.set(where.id, { ...rows.get(where.id), ...data });
    return withRelations(rows.get(where.id));
  };
  prisma.homeworkAssignment.delete = async ({ where }) => rows.delete(where.id);
  prisma.placementReport.findMany = async ({ where }) =>
    reports.filter((r) => where.learnerId.in.includes(r.learnerId) && r.status === where.status);
  homeworkNotifier.assigned = async (args) => sent.assigned.push(args);
  homeworkNotifier.submitted = async (args) => sent.submitted.push(args);
  homeworkNotifier.reviewed = async (args) => sent.reviewed.push(args);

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
    prisma.session.findUnique = originals.sessionFindUnique;
    prisma.session.findFirst = originals.sessionFindFirst;
    Object.assign(prisma.homeworkAssignment, originals.hw);
    prisma.placementReport.findMany = originals.reportFindMany;
    Object.assign(homeworkNotifier, originals.notifier);
  };
  const as = (userId, extra = {}) => ({ "x-test-user": String(userId), ...extra });
  return { app, rows, sent, restore, as };
}

test("picker suggests the learner's next unit and lists what they already had", async () => {
  const t = setup({
    session: makeSession({ resourcesUsed: [] }),
    reports: [{ learnerId: 10, band: "A1.2", status: "published", publishedAt: new Date() }],
  });
  try {
    // Placement only: the first unit of the learner's band.
    let res = await request(t.app).get("/sessions/42/homework").set(t.as(20));
    assert.equal(res.body.learners[0].band, "A1.2");
    assert.equal(res.body.suggestedTemplateId, "general-a1-2-01");
    assert.equal(res.body.suggestedReason, "next");
    const unit = res.body.templates.find((tpl) => tpl.id === "general-a1-2-01");
    assert.deepEqual([unit.course, unit.band, unit.unit], ["general", "A1.2", 1]);
    assert.equal(res.body.templates[0].id, "general-a0-01");

    // After Unit 01 (assigned in an earlier session), Unit 02 is next.
    t.rows.set("old", { id: "old", sessionId: 7, learnerId: 10, templateId: "general-a1-2-01", createdAt: new Date() });
    res = await request(t.app).get("/sessions/42/homework").set(t.as(20));
    assert.deepEqual(res.body.learners[0].doneTemplateIds, ["general-a1-2-01"]);
    assert.equal(res.body.suggestedTemplateId, "general-a1-2-02");
  } finally {
    t.restore();
  }
});

test("teacher sees assign defaults: suggested homework, learners and a due date", async () => {
  const t = setup();
  try {
    const res = await request(t.app).get("/sessions/42/homework").set(t.as(20));
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.canAssign, true);
    assert.equal(res.body.suggestedTemplateId, "first-impressions-b1");
    assert.equal(res.body.suggestedReason, "class");
    assert.deepEqual(res.body.learners, [{ id: 10, name: "Nour", band: null, doneTemplateIds: [], nextTemplateId: null }]);
    assert.ok(new Date(res.body.defaultDueAt) > new Date());
    assert.equal(res.body.templates.length, listHomeworkTemplates().length);

    const outsider = await request(t.app).get("/sessions/42/homework").set(t.as(21));
    assert.equal(outsider.statusCode, 403);
  } finally {
    t.restore();
  }
});

test("only the session's teacher can assign; duplicates are skipped; learner is notified", async () => {
  const t = setup();
  try {
    const body = { templateId: "first-impressions-b1", note: "Focus on task 4" };
    assert.equal((await request(t.app).post("/sessions/42/homework").set(t.as(21)).send(body)).statusCode, 403);
    assert.equal((await request(t.app).post("/sessions/42/homework").set(t.as(10)).send(body)).statusCode, 403);

    const first = await request(t.app).post("/sessions/42/homework").set(t.as(20)).send(body);
    assert.equal(first.statusCode, 201);
    assert.equal(first.body.created.length, 1);
    assert.equal(first.body.created[0].learner.id, 10);
    assert.equal(t.sent.assigned.length, 1);

    const again = await request(t.app).post("/sessions/42/homework").set(t.as(20)).send(body);
    assert.equal(again.statusCode, 200);
    assert.equal(again.body.skipped, 1);
    assert.equal(t.sent.assigned.length, 1, "no second notification");

    const wrongLearner = await request(t.app)
      .post("/sessions/42/homework")
      .set(t.as(20))
      .send({ ...body, learnerIds: [11] });
    assert.equal(wrongLearner.statusCode, 400);
  } finally {
    t.restore();
  }
});

test("the teacher can mark a session as no homework, with a reason, and undo it", async () => {
  const ctx = setup();
  const updates = [];
  const originalUpdate = prisma.session.update;
  prisma.session.update = async ({ where, data }) => {
    updates.push({ where, data });
    return { homeworkSkippedAt: data.homeworkSkippedAt, homeworkSkipReason: data.homeworkSkipReason };
  };
  try {
    const noReason = await request(ctx.app).put("/sessions/42/homework/skip").set(ctx.as(20)).send({ reason: "" });
    assert.equal(noReason.statusCode, 400);

    const other = await request(ctx.app).put("/sessions/42/homework/skip").set(ctx.as(21)).send({ reason: "Last session" });
    assert.equal(other.statusCode, 403);
    const learner = await request(ctx.app).put("/sessions/42/homework/skip").set(ctx.as(10)).send({ reason: "Last session" });
    assert.equal(learner.statusCode, 403);
    assert.equal(updates.length, 0);

    const ok = await request(ctx.app).put("/sessions/42/homework/skip").set(ctx.as(20)).send({ reason: "Last session" });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.body.skipped.reason, "Last session");
    assert.deepEqual(updates[0].where, { id: 42 });
    assert.ok(updates[0].data.homeworkSkippedAt instanceof Date);

    const undo = await request(ctx.app).delete("/sessions/42/homework/skip").set(ctx.as(30));
    assert.equal(undo.statusCode, 200);
    assert.deepEqual(updates[1].data, { homeworkSkippedAt: null, homeworkSkipReason: null });
  } finally {
    prisma.session.update = originalUpdate;
    ctx.restore();
  }
});

test("no-homework can't be set before the session starts", async () => {
  const ctx = setup({ session: makeSession({ startAt: new Date(Date.now() + 60 * 60 * 1000) }) });
  try {
    const res = await request(ctx.app).put("/sessions/42/homework/skip").set(ctx.as(20)).send({ reason: "Holiday" });
    assert.equal(res.statusCode, 400);
  } finally {
    ctx.restore();
  }
});

test("the teacher view says when a session was marked as no homework", async () => {
  const ctx = setup({ session: makeSession({ homeworkSkippedAt: new Date("2026-12-07T10:00:00Z"), homeworkSkipReason: "Holiday" }) });
  try {
    const res = await request(ctx.app).get("/sessions/42/homework").set(ctx.as(20));
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.skipped.reason, "Holiday");
  } finally {
    ctx.restore();
  }
});

test("homework can't be assigned before the session or on training sessions", async () => {
  const future = setup({ session: makeSession({ startAt: new Date(Date.now() + 60 * 60 * 1000) }) });
  try {
    const res = await request(future.app).post("/sessions/42/homework").set(future.as(20)).send({ templateId: "first-impressions-a1" });
    assert.equal(res.statusCode, 400);
  } finally {
    future.restore();
  }
  const training = setup({ session: makeSession({ type: "TRAINING" }) });
  try {
    const res = await request(training.app).post("/sessions/42/homework").set(training.as(20)).send({ templateId: "first-impressions-a1" });
    assert.equal(res.statusCode, 400);
  } finally {
    training.restore();
  }
});

test("learner gets the homework without answer keys and can autosave with a version check", async () => {
  const t = setup();
  try {
    const created = await request(t.app).post("/sessions/42/homework").set(t.as(20)).send({ templateId: "first-impressions-a1" });
    const id = created.body.created[0].id;

    const view = await request(t.app).get(`/homework/${id}`).set(t.as(10));
    assert.equal(view.statusCode, 200);
    assert.equal(view.body.homework.viewer, "learner");
    const json = JSON.stringify(view.body.homework.content);
    assert.ok(!json.includes('"answer"') && !json.includes('"answers"'), "no answer keys for learners");

    assert.equal((await request(t.app).get(`/homework/${id}`).set(t.as(11))).statusCode, 403);

    const save1 = await request(t.app)
      .patch(`/homework/${id}/answers`)
      .set(t.as(10))
      .send({ baseVersion: 0, answers: { t1: { i1: "c", i2: "d", i3: "a", i4: "f", i5: "b", i6: "e" }, junk: { x: 1 } } });
    assert.equal(save1.statusCode, 200);
    assert.equal(save1.body.answersVersion, 1);
    assert.equal(save1.body.completedTasks, 1);
    assert.equal(t.rows.get(id).status, "IN_PROGRESS");
    assert.equal(t.rows.get(id).answers.junk, undefined, "unknown tasks dropped");

    // A second tab still on version 0 must not overwrite newer work.
    const stale = await request(t.app).patch(`/homework/${id}/answers`).set(t.as(10)).send({ baseVersion: 0, answers: { t1: { i1: "a" } } });
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.body.conflict, true);
    assert.equal(stale.body.answersVersion, 1);
    assert.equal(stale.body.answers.t1.i1, "c");

    const teacherWrite = await request(t.app).patch(`/homework/${id}/answers`).set(t.as(20)).send({ baseVersion: 1, answers: {} });
    assert.equal(teacherWrite.statusCode, 403);

    const impersonated = await request(t.app)
      .patch(`/homework/${id}/answers`)
      .set(t.as(30, { "x-test-as": "10" }))
      .send({ baseVersion: 1, answers: {} });
    assert.equal(impersonated.statusCode, 403, "view-as is read-only");
  } finally {
    t.restore();
  }
});

test("check marks one task without saving or submitting", async () => {
  const t = setup();
  try {
    const created = await request(t.app).post("/sessions/42/homework").set(t.as(20)).send({ templateId: "first-impressions-a1" });
    const id = created.body.created[0].id;
    const res = await request(t.app)
      .post(`/homework/${id}/check`)
      .set(t.as(10))
      .send({ taskId: "t3", answers: { t3: { i1: "I am from Cairo", i2: "I'm engineer" } } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.fields.i1, true);
    assert.equal(res.body.fields.i2, false);
    assert.equal(t.rows.get(id).answersVersion, 0, "check does not save");

    const open = await request(t.app).post(`/homework/${id}/check`).set(t.as(10)).send({ taskId: "t4" });
    assert.equal(open.statusCode, 400, "writing tasks are teacher-marked");
  } finally {
    t.restore();
  }
});

test("submit locks the homework, scores it and tells the teacher; review notifies the learner", async () => {
  const t = setup();
  try {
    const created = await request(t.app).post("/sessions/42/homework").set(t.as(20)).send({ templateId: "first-impressions-a1" });
    const id = created.body.created[0].id;

    const early = await request(t.app).patch(`/homework/${id}/review`).set(t.as(20)).send({ markReviewed: true });
    assert.equal(early.statusCode, 409, "can't mark reviewed before submission");

    const submit = await request(t.app)
      .post(`/homework/${id}/submit`)
      .set(t.as(10))
      .send({ baseVersion: 0, answers: { t1: { i1: "c", i2: "a" } } });
    assert.equal(submit.statusCode, 200);
    assert.equal(submit.body.homework.status, "SUBMITTED");
    assert.equal(submit.body.homework.marks.fields.t1.i1, true, "learner sees marks after submitting");
    assert.equal(t.rows.get(id).autoScore.byTask.t1.correct, 1);
    assert.equal(t.sent.submitted.length, 1);

    const locked = await request(t.app).patch(`/homework/${id}/answers`).set(t.as(10)).send({ baseVersion: 1, answers: {} });
    assert.equal(locked.statusCode, 409);

    const teacherView = await request(t.app).get(`/homework/${id}`).set(t.as(20));
    assert.equal(teacherView.body.homework.viewer, "teacher");
    assert.ok(JSON.stringify(teacherView.body.homework.content).includes('"answer"'), "teacher sees keys");

    const comment = await request(t.app)
      .patch(`/homework/${id}/review`)
      .set(t.as(20))
      .send({ comments: { t1: "Check number 2 again", nope: "ignored" }, overall: "Great effort!" });
    assert.equal(comment.statusCode, 200);
    assert.equal(t.sent.reviewed.length, 0, "saving comments alone doesn't notify");

    const learnerBefore = await request(t.app).get(`/homework/${id}`).set(t.as(10));
    assert.deepEqual(learnerBefore.body.homework.teacherComments, {}, "comments hidden until reviewed");

    const done = await request(t.app).patch(`/homework/${id}/review`).set(t.as(20)).send({ markReviewed: true });
    assert.equal(done.body.homework.status, "REVIEWED");
    assert.equal(t.sent.reviewed.length, 1);

    const learnerAfter = await request(t.app).get(`/homework/${id}`).set(t.as(10));
    assert.deepEqual(learnerAfter.body.homework.teacherComments, { t1: "Check number 2 again", overall: "Great effort!" });

    assert.equal((await request(t.app).delete(`/homework/${id}`).set(t.as(20))).statusCode, 409, "teachers can't delete submitted work");
  } finally {
    t.restore();
  }
});

test("lists show learners their own homework and teachers what they assigned", async () => {
  const t = setup();
  try {
    await request(t.app).post("/sessions/42/homework").set(t.as(20)).send({ templateId: "first-impressions-a1" });
    const learner = await request(t.app).get("/homework").set(t.as(10));
    assert.equal(learner.body.viewer, "learner");
    assert.equal(learner.body.assignments.length, 1);
    const other = await request(t.app).get("/homework").set(t.as(11));
    assert.equal(other.body.assignments.length, 0);
    const teacher = await request(t.app).get("/homework").set(t.as(20));
    assert.equal(teacher.body.viewer, "teacher");
    assert.equal(teacher.body.assignments[0].learner.name, "Nour");
  } finally {
    t.restore();
  }
});

test("Journey voice drafts, removal, submission, feedback and access stay scoped to one assignment", async () => {
  const t = setup({ session: makeSession({ resourcesUsed: ["resource-speexify-journey-a0-01-lesson"] }) });
  const original = { transaction: prisma.$transaction, findUnique: prisma.homeworkRecording.findUnique };
  let take = null;
  prisma.$transaction = async (work) => work({
    homeworkAssignment: prisma.homeworkAssignment,
    homeworkRecording: {
      upsert: async ({ create }) => { take = create; },
      deleteMany: async () => { take = null; },
    },
  });
  prisma.homeworkRecording.findUnique = async () => take;
  try {
    const plan = await request(t.app).get("/sessions/42/homework").set(t.as(20)).expect(200);
    assert.equal(plan.body.suggestedTemplateId, "journey-a0-01-1");
    assert.deepEqual(plan.body.templates.filter(x => x.course === "journey").map(x=>x.taskCount),[24,18,14]);
    const result = await request(t.app).post("/sessions/42/homework").set(t.as(20)).send({templateId:"journey-a0-01-1"}).expect(201);
    const id = result.body.created[0].id;
    const url = "/homework/" + id;
    const voice = url + "/voice/t19";
    const detail = async (user) => (await request(t.app).get(url).set(t.as(user)).expect(200)).body.homework;
    const task = (await detail(10)).content.tasks[0];
    assert.equal(task.solution,undefined);
    const answers = Object.fromEntries(t.rows.get(id).content.tasks.map(q=>[q.id,{reply:q.solution || "aloud"}]));
    answers.t19 = { help:true, question:"My name?",recording:"bogus",reply:"recorded" };
    const audio = "data:audio/webm;codecs=opus;base64," + Buffer.concat([Buffer.from("1a45dfa3","hex"),Buffer.from("webm A_OPUS"),Buffer.alloc(38)]).toString("base64");
    const write = (baseVersion, data=audio, user=10, target=voice) =>
      request(t.app).put(target).set(t.as(user)).send({baseVersion,answers,audio:data});
    await write(0,audio,11).expect(403);
    await write(0,audio,20).expect(403);
    await write(0,"not audio").expect(400);
    await write(0,audio,10,url+"/voice/t1").expect(400);
    await request(t.app).post(url+"/submit").set(t.as(10)).send({baseVersion:0,answers}).expect(400);
    await write(0).expect(200);
    const first = take.token;
    await write(0).expect(409);
    await write(1,null).expect(200);
    await request(t.app).get(voice).set(t.as(10)).expect(404);
    await write(2).expect(200);
    await write(3).expect(200);
    assert.notEqual(take.token,first);
    assert.deepEqual((await detail(20)).answers,{});
    await request(t.app).get(voice).set(t.as(20)).expect(403);
    await request(t.app).get(voice).set(t.as(10)).expect(200);
    // Safari and iPhones play only what they can ask for in pieces.
    const piece = await request(t.app).get(voice).set(t.as(10)).set("Range", "bytes=0-1").expect(206);
    assert.match(piece.headers["content-range"], /^bytes 0-1\/\d+$/);
    assert.equal(piece.headers["content-length"], "2");
    await request(t.app).get(voice).set(t.as(10)).set("Range", "bytes=99999999-").expect(416);
    await request(t.app).patch(url+"/answers").set(t.as(10)).send({baseVersion:4,answers}).expect(200);
    const submitted = await request(t.app).post(url+"/submit").set(t.as(10)).send({baseVersion:5,answers}).expect(200);
    assert.equal(submitted.body.homework.autoScore.correct,18);
    assert.equal((await detail(20)).answers.t19.recording,take.token);
    assert.equal(t.sent.submitted.length,1);
    await write(6,null).expect(409);
    await request(t.app).get(voice).set(t.as(11)).expect(403);
    await request(t.app).get(voice).set(t.as(21)).expect(403);
    await request(t.app).get(voice).set(t.as(30,{"x-test-as":"10"})).expect(403);
    await request(t.app).get(voice).set(t.as(20)).expect("Cache-Control",/no-store/).expect(200);
    const review = (user,markReviewed)=>request(t.app).patch(url+"/review").set(t.as(user)).send({comments:{t19:"Clear name!"},overall:"Keep going",markReviewed});
    await review(21,true).expect(403);
    await review(20,false).expect(200);
    assert.deepEqual((await detail(10)).teacherComments,{});
    await review(20,true).expect(200);
    assert.equal((await detail(10)).teacherComments.t19,"Clear name!");
    assert.equal(t.sent.reviewed.length,1);
  } finally {
    prisma.$transaction = original.transaction;
    prisma.homeworkRecording.findUnique = original.findUnique;
    t.restore();
  }
});

test("a lesson's three sets go out together, as one notice", async (t) => {
  const { lessonMaker } = await import("../../src/services/lessonMaker/shared.js");
  const real = lessonMaker.homeworkTemplate;
  const asked = [];
  lessonMaker.homeworkTemplate = async (id, who) => {
    asked.push(who);
    return id.startsWith("lesson-mine") ? { id, version: 1, title: id, topic: "x", level: "B1", tasks: [{ id: "t1", type: "journey", mode: "say", title: "Say it", instructions: "Now", example: "Hi" }] } : null;
  };
  const { app, sent, restore } = setup();
  t.after(() => { lessonMaker.homeworkTemplate = real; restore(); });
  const send = (body, user = 20) => request(app).post("/sessions/42/homework").set("x-user", String(user)).set("x-test-user", String(user)).send(body);
  const ok = await send({ templateIds: ["lesson-mine-1", "lesson-mine-2", "lesson-mine-3"] });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.created.length, 3);
  assert.equal(sent.assigned.length, 1);
  assert.equal(sent.assigned[0].assignments.length, 3);
  assert.deepEqual(asked[0], { id: 20, admin: false });
  assert.equal((await send({ templateIds: ["lesson-mine-1"] })).body.skipped, 1);
  assert.equal((await send({ templateIds: ["lesson-other-1"] })).status, 400);
  assert.equal((await send({})).status, 400);
  assert.equal((await send({ templateId: "a", templateIds: ["b"] })).status, 400);
});
