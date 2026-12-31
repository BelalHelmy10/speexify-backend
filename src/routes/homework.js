// src/routes/homework.js
// Interactive homework: a teacher assigns it after a session, the learner
// completes it on the platform (autosaved), the teacher follows and reviews it.
//
//   GET    /homework/templates             teacher/admin: homework they can assign
//   GET    /sessions/:id/homework          homework for a session (+ assign defaults for teachers)
//   POST   /sessions/:id/homework          teacher/admin: assign to the session's learners
//   PUT    /sessions/:id/homework/skip     teacher/admin: "no homework this time", with a reason
//   DELETE /sessions/:id/homework/skip     teacher/admin: undo that
//   GET    /homework                       learner: my homework · teacher: homework I gave
//   GET    /homework/:id                   one assignment (answer keys hidden from learners)
//   PATCH  /homework/:id/answers           learner: autosave (optimistic version check)
//   POST   /homework/:id/check             learner: mark one task without submitting
//   POST   /homework/:id/submit            learner: hand it in
//   PATCH  /homework/:id/review            teacher/admin: comments, mark as reviewed
//   DELETE /homework/:id                   teacher/admin: remove an assignment

import { mergeAnswers, parseTake, saveTake } from "../services/homeworkVoice.js";
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { requireAuth } from "../middleware/auth-helpers.js";
import { lessonMaker } from "../services/lessonMaker/shared.js";
import { sendSound } from "../services/lessonMaker/exam/sounds.js";
import { validateRequest } from "../middleware/validateRequest.js";
import {
  MAX_ANSWERS_BYTES,
  buildAssignmentContent,
  contentForLearner,
  countCompletedTasks,
  getHomeworkTemplate,
  listHomeworkTemplates,
  markAll,
  markTask,
  nextTemplateFor,
  refreshHomeworkTemplates,
  sanitizeAnswers,
  suggestTemplateId,
} from "../services/homeworkService.js";
import {
  sendHomeworkAssignedNotifications,
  sendHomeworkReviewedNotification,
  sendHomeworkSubmittedNotification,
} from "../services/notificationsService.js";

const router = Router();

// Notification senders, kept on one object so tests can replace them.
export const homeworkNotifier = {
  assigned: sendHomeworkAssignedNotifications,
  submitted: sendHomeworkSubmittedNotification,
  reviewed: sendHomeworkReviewedNotification,
};

const OPEN_STATUSES = ["ASSIGNED", "IN_PROGRESS"];
const DAY_MS = 24 * 60 * 60 * 1000;

const SessionParams = z.object({ id: z.coerce.number().int().positive() });
const HomeworkParams = z.object({ id: z.string().trim().min(1).max(64) });

const TemplateId = z.string().trim().min(1).max(100);
const AssignBody = z
  .object({
    // One set, or several at once (a lesson from the lesson maker has three).
    templateId: TemplateId.optional(),
    templateIds: z.array(TemplateId).min(1).max(5).optional(),
    dueAt: z.union([z.string().datetime({ offset: true }), z.null()]).optional(),
    note: z.string().trim().max(1000).optional().default(""),
    learnerIds: z.array(z.number().int().positive()).max(50).optional(),
  })
  .strict()
  .refine((body) => Boolean(body.templateId) !== Boolean(body.templateIds), "Choose the homework");

const SkipBody = z
  .object({
    reason: z.string().trim().min(3, "Add a short reason").max(300),
  })
  .strict();

const AnswersBody = z
  .object({
    answers: z.record(z.string(), z.unknown()),
    baseVersion: z.number().int().min(0),
  })
  .strict();

const SubmitBody = z
  .object({
    answers: z.record(z.string(), z.unknown()).optional(),
    baseVersion: z.number().int().min(0).optional(),
  })
  .strict();

const CheckBody = z
  .object({
    taskId: z.string().trim().min(1).max(20),
    answers: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const ReviewBody = z
  .object({
    comments: z.record(z.string().max(20), z.string().max(3000)).optional(),
    overall: z.string().max(3000).optional(),
    markReviewed: z.boolean().optional().default(false),
  })
  .strict();

// ─── helpers ──────────────────────────────────────────────────────────────

const isAdmin = (req) => req.user?.role === "admin";
const lessonPerson = (req) => ({ id: req.user.id, admin: isAdmin(req) });

/** The homework of the lessons teachers made. The course sets still work without it. */
async function lessonTemplates(req) {
  const sets = await lessonMaker.homeworkTemplates(lessonPerson(req)).catch((err) => {
    logger.warn({ err }, "homework picker: lessons unavailable");
    return [];
  });
  return sets.map((t) => ({ id: t.id, title: t.title, topic: t.topic, level: t.level, course: "lesson", band: null, unit: null, minutes: t.minutes, taskCount: t.tasks.length, resourceIds: [] }));
}
const isImpersonating = (req) => Boolean(req.session?.asUserId);
const canTeach = (req, assignment) =>
  isAdmin(req) || (assignment.teacherId != null && assignment.teacherId === req.user.id);
const isOwner = (req, assignment) => assignment.learnerId === req.viewUserId;

function activeLearnerIds(session) {
  const active = (session.participants || [])
    .filter((p) => p.status !== "canceled")
    .map((p) => p.userId);
  const ids = session.userId ? [session.userId, ...active] : active;
  return [...new Set(ids)];
}

const summarySelect = {
  id: true,
  title: true,
  level: true,
  templateId: true,
  status: true,
  dueAt: true,
  note: true,
  completedTasks: true,
  taskCount: true,
  lastActivityAt: true,
  submittedAt: true,
  reviewedAt: true,
  createdAt: true,
  sessionId: true,
  learnerId: true,
  teacherId: true,
  autoScore: true,
  session: { select: { id: true, title: true, startAt: true } },
  learner: { select: { id: true, name: true, email: true } },
  teacher: { select: { id: true, name: true } },
};

function toSummary(a) {
  return {
    id: a.id,
    title: a.title,
    level: a.level,
    templateId: a.templateId,
    status: a.status,
    dueAt: a.dueAt,
    note: a.note || "",
    completedTasks: a.completedTasks,
    taskCount: a.taskCount,
    lastActivityAt: a.lastActivityAt,
    submittedAt: a.submittedAt,
    reviewedAt: a.reviewedAt,
    createdAt: a.createdAt,
    sessionId: a.sessionId,
    session: a.session || null,
    learner: a.learner ? { id: a.learner.id, name: a.learner.name || a.learner.email } : null,
    teacher: a.teacher ? { id: a.teacher.id, name: a.teacher.name } : null,
    autoScore: a.autoScore || null,
  };
}

/** Shape one assignment for the person asking. Learners never get answer keys. */
/** A coach sees everything but where a recording is kept. */
const contentForTeacher = (content) => ({
  ...content,
  tasks: (content?.tasks || []).map((t) => (t.type === "exam" ? { ...t, exam: { ...t.exam, parts: t.exam.parts.map((p) => (p.sound ? { ...p, sound: { seconds: p.sound.seconds } } : p)) } } : t)),
});

function toDetail(a, { asTeacher }) {
  const base = toSummary(a);
  const submitted = a.status === "SUBMITTED" || a.status === "REVIEWED";
  if (asTeacher && !submitted && a.content.tasks.some((t) => t.type === "journey")) {
    return { ...base, content: a.content, answers: {}, answersVersion: a.answersVersion,
      marks: { byTask: {}, fields: {} }, teacherComments: a.teacherComments || {}, viewer: "teacher" };
  }
  const marks = submitted || asTeacher ? markAll(a.content, a.answers).byTask : {};
  const fieldMarks = {};
  if (submitted || asTeacher) {
    for (const task of a.content?.tasks || []) {
      const result = markTask(task, a.answers?.[task.id]);
      if (result) fieldMarks[task.id] = result.fields;
    }
  }
  return {
    ...base,
    content: asTeacher ? contentForTeacher(a.content) : contentForLearner(a.content, { submitted }),
    answers: a.answers || {},
    answersVersion: a.answersVersion,
    marks: { byTask: marks, fields: fieldMarks },
    // Learners see comments once the teacher marks the homework as reviewed.
    teacherComments: asTeacher || a.status === "REVIEWED" ? a.teacherComments || {} : {},
    viewer: asTeacher ? "teacher" : "learner",
  };
}

async function loadAssignment(id) {
  return prisma.homeworkAssignment.findUnique({
    where: { id },
    select: { ...summarySelect, content: true, answers: true, answersVersion: true, teacherComments: true },
  });
}

function answersTooLarge(answers) {
  return Buffer.byteLength(JSON.stringify(answers || {}), "utf8") > MAX_ANSWERS_BYTES;
}

function defaultDueAt(nextSessionStart, now = new Date()) {
  if (nextSessionStart) {
    const dayBefore = new Date(new Date(nextSessionStart).getTime() - DAY_MS);
    if (dayBefore.getTime() > now.getTime() + 12 * 60 * 60 * 1000) return dayBefore;
  }
  return new Date(now.getTime() + 3 * DAY_MS);
}

// ─── templates ────────────────────────────────────────────────────────────

router.get("/homework/templates", requireAuth, async (req, res) => {
  if (!(isAdmin(req) || req.user.role === "teacher")) {
    return res.status(403).json({ error: "Only teachers can assign homework" });
  }
  await refreshHomeworkTemplates();
  res.json({ templates: listHomeworkTemplates() });
});

/** The coach's classes that homework can go to now: started in the last week, newest first. */
router.get("/homework/recent-classes", requireAuth, async (req, res) => {
  if (!(isAdmin(req) || req.user.role === "teacher")) return res.status(403).json({ error: "Only teachers can assign homework" });
  try {
    const now = new Date();
    const sessions = await prisma.session.findMany({
      where: { teacherId: req.viewUserId, type: { not: "TRAINING" }, status: { not: "canceled" }, startAt: { lte: now, gte: new Date(now.getTime() - 7 * DAY_MS) } },
      orderBy: { startAt: "desc" },
      take: 12,
      select: { id: true, title: true, startAt: true, user: { select: { id: true, name: true } }, participants: { where: { status: { not: "canceled" } }, select: { user: { select: { id: true, name: true } } } } },
    });
    res.set("Cache-Control", "private, no-store").json({
      classes: sessions.map((s) => {
        const people = new Map([s.user, ...s.participants.map((p) => p.user)].filter(Boolean).map((u) => [u.id, u.name || "Learner"]));
        return { id: s.id, title: s.title, startAt: s.startAt, learners: [...people.values()] };
      }).filter((s) => s.learners.length),
    });
  } catch (e) {
    logger.error({ err: e }, "GET /homework/recent-classes error");
    res.status(500).json({ error: "Couldn't load your classes" });
  }
});

// ─── per session ──────────────────────────────────────────────────────────

router.get(
  "/sessions/:id/homework",
  requireAuth,
  validateRequest({ params: SessionParams }),
  async (req, res) => {
    try {
      const session = await prisma.session.findUnique({
        where: { id: req.params.id },
        select: {
          id: true,
          type: true,
          status: true,
          startAt: true,
          userId: true,
          teacherId: true,
          resourcesUsed: true,
          homeworkSkippedAt: true,
          homeworkSkipReason: true,
          participants: { select: { userId: true, status: true, user: { select: { id: true, name: true, email: true } } } },
          user: { select: { id: true, name: true, email: true } },
        },
      });
      if (!session) return res.status(404).json({ error: "Session not found" });

      const learnerIds = activeLearnerIds(session);
      const teaching = isAdmin(req) || session.teacherId === req.user.id;
      const learning = learnerIds.includes(req.viewUserId);
      if (!teaching && !learning) return res.status(403).json({ error: "Forbidden" });

      const assignments = await prisma.homeworkAssignment.findMany({
        where: { sessionId: session.id, ...(teaching ? {} : { learnerId: req.viewUserId }) },
        select: summarySelect,
        orderBy: [{ createdAt: "asc" }, { title: "asc" }],
      });

      if (!teaching) return res.json({ assignments: assignments.map(toSummary) });

      const people = new Map();
      if (session.user) people.set(session.user.id, session.user);
      for (const p of session.participants) if (p.status !== "canceled" && p.user) people.set(p.user.id, p.user);
      // Where each learner is in the course: every homework they were given
      // (from any session or teacher) and their latest published placement band.
      const [history, reports] = await Promise.all([
        learnerIds.length
          ? prisma.homeworkAssignment.findMany({
              where: { learnerId: { in: learnerIds } },
              select: { learnerId: true, templateId: true, createdAt: true },
            })
          : [],
        learnerIds.length
          ? prisma.placementReport
              .findMany({
                where: { learnerId: { in: learnerIds }, status: "published" },
                select: { learnerId: true, band: true, publishedAt: true },
                orderBy: { publishedAt: "desc" },
              })
              .catch((e) => {
                logger.warn({ err: e, sessionId: session.id }, "homework picker: placement bands unavailable");
                return [];
              })
          : [],
        refreshHomeworkTemplates(),
      ]);
      const learners = learnerIds
        .map((id) => people.get(id))
        .filter(Boolean)
        .map((u) => {
          const mine = history.filter((h) => h.learnerId === u.id);
          const band =
            reports
              .filter((r) => r.learnerId === u.id)
              .sort((a, b) => new Date(b.publishedAt || 0) - new Date(a.publishedAt || 0))[0]?.band || null;
          return {
            id: u.id,
            name: u.name || u.email,
            band,
            doneTemplateIds: [...new Set(mine.map((h) => h.templateId))],
            nextTemplateId: nextTemplateFor({ history: mine, band }),
          };
        });

      // What was opened in class wins; otherwise the next unit most of the
      // session's learners are due.
      const openedInClass = suggestTemplateId(session.resourcesUsed);
      const nextCounts = new Map();
      for (const l of learners) if (l.nextTemplateId) nextCounts.set(l.nextTemplateId, (nextCounts.get(l.nextTemplateId) || 0) + 1);
      const nextUnit = [...nextCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;

      const nextSession = learnerIds.length
        ? await prisma.session.findFirst({
            where: {
              id: { not: session.id },
              status: "scheduled",
              startAt: { gt: new Date() },
              OR: [{ userId: { in: learnerIds } }, { participants: { some: { userId: { in: learnerIds } } } }],
            },
            orderBy: { startAt: "asc" },
            select: { startAt: true },
          })
        : null;

      res.json({
        assignments: assignments.map(toSummary),
        canAssign: session.type !== "TRAINING" && session.status !== "canceled" && new Date(session.startAt) <= new Date(),
        skipped: session.homeworkSkippedAt
          ? { at: session.homeworkSkippedAt, reason: session.homeworkSkipReason || "" }
          : null,
        learners,
        suggestedTemplateId: openedInClass || nextUnit,
        suggestedReason: openedInClass ? "class" : nextUnit ? "next" : null,
        defaultDueAt: defaultDueAt(nextSession?.startAt),
        nextSessionAt: nextSession?.startAt || null,
        templates: [...listHomeworkTemplates(), ...(await lessonTemplates(req))],
      });
    } catch (e) {
      logger.error({ err: e }, "GET /sessions/:id/homework error");
      res.status(500).json({ error: "Failed to load homework" });
    }
  }
);

router.post(
  "/sessions/:id/homework",
  requireAuth,
  validateRequest({ params: SessionParams, body: AssignBody }),
  async (req, res) => {
    try {
      const session = await prisma.session.findUnique({
        where: { id: req.params.id },
        select: {
          id: true,
          title: true,
          type: true,
          status: true,
          startAt: true,
          userId: true,
          teacherId: true,
          participants: { select: { userId: true, status: true } },
        },
      });
      if (!session) return res.status(404).json({ error: "Session not found" });
      if (!(isAdmin(req) || session.teacherId === req.user.id)) {
        return res.status(403).json({ error: "Only this session's teacher can assign homework" });
      }
      if (session.type === "TRAINING") {
        return res.status(400).json({ error: "Homework can't be assigned to training sessions" });
      }
      if (session.status === "canceled") {
        return res.status(400).json({ error: "This session was canceled" });
      }
      if (new Date(session.startAt) > new Date()) {
        return res.status(400).json({ error: "You can assign homework once the session has started" });
      }

      await refreshHomeworkTemplates();
      const templates = [];
      for (const id of new Set(req.body.templateIds || [req.body.templateId])) {
        const template = getHomeworkTemplate(id) || (await lessonMaker.homeworkTemplate(id, lessonPerson(req)));
        if (!template) return res.status(400).json({ error: "Unknown homework" });
        templates.push(template);
      }

      const sessionLearners = activeLearnerIds(session);
      const targets = req.body.learnerIds?.length ? req.body.learnerIds : sessionLearners;
      if (!targets.length) return res.status(400).json({ error: "This session has no learners to assign to" });
      if (targets.some((id) => !sessionLearners.includes(id))) {
        return res.status(400).json({ error: "Homework can only go to learners in this session" });
      }

      const created = [];
      let skipped = 0;
      const createdAt = new Date(); // the same for sets given together, so lists keep them in order
      for (const [learnerId, template] of targets.flatMap((id) => templates.map((t) => [id, t]))) {
        const content = buildAssignmentContent(template);
        try {
          const assignment = await prisma.homeworkAssignment.create({
            data: {
              sessionId: session.id,
              learnerId,
              teacherId: session.teacherId ?? req.user.id,
              templateId: template.id,
              templateVersion: template.version || 1,
              title: template.title,
              level: template.level || null,
              content,
              note: req.body.note || null,
              dueAt: req.body.dueAt ? new Date(req.body.dueAt) : null,
              taskCount: template.tasks.length,
              createdAt,
            },
            select: summarySelect,
          });
          created.push(assignment);
        } catch (e) {
          // Same homework already assigned to this learner for this session.
          if (e?.code === "P2002") skipped += 1;
          else throw e;
        }
      }

      if (created.length) {
        await lessonMaker.given(templates.map((t) => t.id), targets, session.id).catch((err) => logger.warn({ err, sessionId: session.id }, "lesson use not remembered"));
        try {
          await homeworkNotifier.assigned({
            assignments: created,
            teacherId: session.teacherId ?? req.user.id,
          });
        } catch (e) {
          logger.error({ err: e, sessionId: session.id }, "homework assigned notifications failed");
        }
      }

      res.status(created.length ? 201 : 200).json({ created: created.map(toSummary), skipped });
    } catch (e) {
      logger.error({ err: e }, "POST /sessions/:id/homework error");
      res.status(500).json({ error: "Failed to assign homework" });
    }
  }
);

// ─── no homework this time ───────────────────────────────────────────────

/** Load a session for the skip routes; sends the error response and returns null if not allowed. */
async function sessionForSkip(req, res) {
  const session = await prisma.session.findUnique({
    where: { id: req.params.id },
    select: { id: true, type: true, status: true, startAt: true, teacherId: true },
  });
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return null;
  }
  if (!(isAdmin(req) || session.teacherId === req.user.id)) {
    res.status(403).json({ error: "Only this session's teacher can change its homework" });
    return null;
  }
  if (session.type === "TRAINING" || session.status === "canceled") {
    res.status(400).json({ error: "This session doesn't take homework" });
    return null;
  }
  if (new Date(session.startAt) > new Date()) {
    res.status(400).json({ error: "You can decide on homework once the session has started" });
    return null;
  }
  return session;
}

router.put(
  "/sessions/:id/homework/skip",
  requireAuth,
  validateRequest({ params: SessionParams, body: SkipBody }),
  async (req, res) => {
    try {
      const session = await sessionForSkip(req, res);
      if (!session) return;
      const updated = await prisma.session.update({
        where: { id: session.id },
        data: { homeworkSkippedAt: new Date(), homeworkSkipReason: req.body.reason },
        select: { homeworkSkippedAt: true, homeworkSkipReason: true },
      });
      res.json({ skipped: { at: updated.homeworkSkippedAt, reason: updated.homeworkSkipReason || "" } });
    } catch (e) {
      logger.error({ err: e }, "PUT /sessions/:id/homework/skip error");
      res.status(500).json({ error: "Failed to save" });
    }
  }
);

router.delete(
  "/sessions/:id/homework/skip",
  requireAuth,
  validateRequest({ params: SessionParams }),
  async (req, res) => {
    try {
      const session = await sessionForSkip(req, res);
      if (!session) return;
      await prisma.session.update({
        where: { id: session.id },
        data: { homeworkSkippedAt: null, homeworkSkipReason: null },
      });
      res.json({ skipped: null });
    } catch (e) {
      logger.error({ err: e }, "DELETE /sessions/:id/homework/skip error");
      res.status(500).json({ error: "Failed to save" });
    }
  }
);

// ─── lists ────────────────────────────────────────────────────────────────

router.get("/homework", requireAuth, async (req, res) => {
  try {
    const teacherView = !isImpersonating(req) && (req.user.role === "teacher" || isAdmin(req));
    const where = teacherView
      ? isAdmin(req) && req.query.all === "1"
        ? {}
        : { teacherId: req.user.id }
      : { learnerId: req.viewUserId };
    const assignments = await prisma.homeworkAssignment.findMany({
      where,
      select: summarySelect,
      orderBy: [{ createdAt: "desc" }, { title: "asc" }],
      take: 200,
    });
    res.json({ viewer: teacherView ? "teacher" : "learner", assignments: assignments.map(toSummary) });
  } catch (e) {
    logger.error({ err: e }, "GET /homework error");
    res.status(500).json({ error: "Failed to load homework" });
  }
});

router.get("/homework/:id", requireAuth, validateRequest({ params: HomeworkParams }), async (req, res) => {
  try {
    const a = await loadAssignment(req.params.id);
    if (!a) return res.status(404).json({ error: "Homework not found" });
    const asTeacher = !isOwner(req, a) && canTeach(req, a);
    if (!isOwner(req, a) && !asTeacher) return res.status(403).json({ error: "Forbidden" });
    res.json({ homework: toDetail(a, { asTeacher }) });
  } catch (e) {
    logger.error({ err: e }, "GET /homework/:id error");
    res.status(500).json({ error: "Failed to load homework" });
  }
});

// ─── learner actions ──────────────────────────────────────────────────────

async function requireOwnerForWrite(req, res) {
  if (isImpersonating(req)) {
    res.status(403).json({ error: "Homework is read-only while you view as another user" });
    return null;
  }
  const a = await loadAssignment(req.params.id);
  if (!a) {
    res.status(404).json({ error: "Homework not found" });
    return null;
  }
  if (!isOwner(req, a)) {
    res.status(403).json({ error: "Only the learner can change their answers" });
    return null;
  }
  return a;
}

// One private take per assignment task. Null explicitly removes it.
const VoiceParams = HomeworkParams.extend({ taskId: z.string().regex(/^t[0-9]{1,3}$/) });
const VoiceBody = AnswersBody.extend({ audio: z.string().max(1400000).nullable() });
router.put("/homework/:id/voice/:taskId", requireAuth,
  validateRequest({ params: VoiceParams, body: VoiceBody }), async (req, res) => {
    try {
      const a = await requireOwnerForWrite(req, res);
      if (!a) return;
      const { taskId } = req.params;
      if (!a.content.tasks.some((t) => t.id === taskId && t.type === "journey" && t.mode === "say")) {
        return res.status(400).json({ error: "Choose a speaking task" });
      }
      const { audio, baseVersion, answers } = req.body;
      if (!OPEN_STATUSES.includes(a.status) || baseVersion !== a.answersVersion) {
        return res.status(409).json({ error: "Your work changed. Reload before recording again." });
      }
      const take = audio === null ? null : parseTake(audio);
      if (audio !== null && !take) {
        return res.status(400).json({ error: "Use a short WebM, MP4 or Ogg audio recording under 1 MB." });
      }
      const saved = await saveTake(prisma, a, taskId, baseVersion, answers, take);
      if (!saved) return res.status(409).json({ error: "Your work changed. Reload before recording again." });
      res.set("Cache-Control", "private, no-store").json(saved);
    } catch (e) {
      logger.error({ code: e.code, homeworkId: req.params.id }, "Homework voice save failed");
      res.status(500).json({ error: "Could not save the recording. Please retry." });
    }
  });

router.get("/homework/:id/voice/:taskId", requireAuth,
  validateRequest({ params: VoiceParams }), async (req, res) => {
    res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox" });
    try {
      const a = await loadAssignment(req.params.id);
      const sent = ["SUBMITTED", "REVIEWED"].includes(a?.status);
      if (!a || isImpersonating(req) || !(isOwner(req, a) || (sent && canTeach(req, a)))) {
        return res.status(403).json({ error: "Recording unavailable" });
      }
      const taskId = req.params.taskId;
      const token = a.answers[taskId]?.recording;
      if (!token) return res.status(404).end();
      const take = await prisma.homeworkRecording.findUnique({
        where: { assignmentId_taskId: { assignmentId: a.id, taskId } },
      });
      if (!take || take.token !== token) return res.status(404).end();
      const audio = Buffer.from(take.audio);
      res.set({ "Content-Type": take.mime, "Accept-Ranges": "bytes" });
      // iPhones and Safari ask for a recording piece by piece, and won't play it otherwise.
      const part = req.range(audio.length);
      if (part === -1) return res.status(416).set("Content-Range", `bytes */${audio.length}`).end();
      if (Array.isArray(part) && part.type === "bytes" && part.length === 1) {
        const [{ start, end }] = part;
        return res.status(206).set("Content-Range", `bytes ${start}-${end}/${audio.length}`).send(audio.subarray(start, end + 1));
      }
      res.send(audio);
    } catch (e) {
      logger.error({ code: e.code }, "Homework voice playback failed");
      res.status(500).json({ error: "Could not load recording" });
    }
  });

/** The recording of a Listening test, for the learner who got it and their coach. */
router.get("/homework/:id/test-sound/:n", requireAuth,
  validateRequest({ params: HomeworkParams.extend({ n: z.coerce.number().int().min(1).max(4) }) }), async (req, res) => {
    try {
      const a = await loadAssignment(req.params.id);
      if (!a || !(isOwner(req, a) || canTeach(req, a))) return res.status(403).json({ error: "Recording unavailable" });
      const exam = a.content?.tasks?.find((t) => t.type === "exam")?.exam;
      return await sendSound(req, res, exam?.parts.find((p) => p.n === Number(req.params.n))?.sound?.key);
    } catch (e) {
      logger.error({ code: e.code, homeworkId: req.params.id }, "test recording failed");
      if (!res.headersSent) res.status(500).json({ error: "Could not load recording" });
    }
  });

router.patch(
  "/homework/:id/answers",
  requireAuth,
  validateRequest({ params: HomeworkParams, body: AnswersBody }),
  async (req, res) => {
    try {
      const a = await requireOwnerForWrite(req, res);
      if (!a) return;
      if (!OPEN_STATUSES.includes(a.status)) {
        return res.status(409).json({ error: "This homework has been submitted and can't be changed", status: a.status });
      }
      const answers = mergeAnswers(a, req.body.answers);
      if (answersTooLarge(answers)) return res.status(413).json({ error: "Your answers are too long to save" });

      const completedTasks = countCompletedTasks(a.content, answers);
      const now = new Date();
      // Only write if nobody saved a newer version in the meantime (another tab or device).
      const result = await prisma.homeworkAssignment.updateMany({
        where: { id: a.id, answersVersion: req.body.baseVersion, status: { in: OPEN_STATUSES } },
        data: {
          answers,
          answersVersion: { increment: 1 },
          completedTasks,
          status: "IN_PROGRESS",
          lastActivityAt: now,
        },
      });
      if (result.count === 0) {
        const latest = await loadAssignment(a.id);
        return res.status(409).json({
          error: "Your homework was updated somewhere else",
          conflict: true,
          answers: latest?.answers || {},
          answersVersion: latest?.answersVersion ?? a.answersVersion,
          status: latest?.status,
        });
      }
      res.json({ ok: true, answersVersion: req.body.baseVersion + 1, completedTasks, savedAt: now });
    } catch (e) {
      logger.error({ err: e }, "PATCH /homework/:id/answers error");
      res.status(500).json({ error: "Failed to save your answers" });
    }
  }
);

router.post(
  "/homework/:id/check",
  requireAuth,
  validateRequest({ params: HomeworkParams, body: CheckBody }),
  async (req, res) => {
    try {
      const a = await loadAssignment(req.params.id);
      if (!a) return res.status(404).json({ error: "Homework not found" });
      if (!isOwner(req, a) && !canTeach(req, a)) return res.status(403).json({ error: "Forbidden" });
      const task = (a.content?.tasks || []).find((t) => t.id === req.body.taskId);
      if (!task) return res.status(400).json({ error: "Unknown task" });
      const source = req.body.answers ? sanitizeAnswers(a.content, req.body.answers) : a.answers || {};
      const result = markTask(task, source[task.id]);
      if (!result) return res.status(400).json({ error: "This task is checked by your teacher" });
      res.json({ taskId: task.id, ...result });
    } catch (e) {
      logger.error({ err: e }, "POST /homework/:id/check error");
      res.status(500).json({ error: "Failed to check answers" });
    }
  }
);

router.post(
  "/homework/:id/submit",
  requireAuth,
  validateRequest({ params: HomeworkParams, body: SubmitBody }),
  async (req, res) => {
    try {
      const a = await requireOwnerForWrite(req, res);
      if (!a) return;
      if (!OPEN_STATUSES.includes(a.status)) {
        return res.status(409).json({ error: "This homework was already submitted", status: a.status });
      }
      const answers = req.body.answers ? mergeAnswers(a, req.body.answers) : a.answers || {};
      const journey = a.content.tasks.some((t) => t.type === "journey");
      if (journey && req.body.baseVersion == null) return res.status(400).json({error: "Reload to check your latest answers."});
      if (answersTooLarge(answers)) return res.status(413).json({ error: "Your answers are too long to save" });
      if (req.body.baseVersion !== undefined && req.body.baseVersion !== a.answersVersion) {
        return res.status(409).json({
          error: "Your homework was updated somewhere else",
          conflict: true,
          answers: a.answers || {},
          answersVersion: a.answersVersion,
          status: a.status,
        });
      }
      if (journey && countCompletedTasks(a.content, answers) !== a.content.tasks.length) {
        return res.status(400).json({ error: "Complete every activity before submitting." });
      }
      const now = new Date();
      const result = await prisma.homeworkAssignment.updateMany({
        where: { id: a.id, answersVersion: a.answersVersion, status: { in: OPEN_STATUSES } },
        data: {
          answers,
          answersVersion: { increment: 1 },
          completedTasks: countCompletedTasks(a.content, answers),
          autoScore: markAll(a.content, answers),
          status: "SUBMITTED",
          submittedAt: now,
          lastActivityAt: now,
        },
      });
      if (result.count === 0) return res.status(409).json({ error: "This homework changed. Reload to see the latest version." });

      const updated = await loadAssignment(a.id);
      try {
        await homeworkNotifier.submitted({ assignment: updated });
      } catch (e) {
        logger.error({ err: e, homeworkId: a.id }, "homework submitted notification failed");
      }
      res.json({ homework: toDetail(updated, { asTeacher: false }) });
    } catch (e) {
      logger.error({ err: e }, "POST /homework/:id/submit error");
      res.status(500).json({ error: "Failed to submit homework" });
    }
  }
);

// ─── teacher actions ──────────────────────────────────────────────────────

router.patch(
  "/homework/:id/review",
  requireAuth,
  validateRequest({ params: HomeworkParams, body: ReviewBody }),
  async (req, res) => {
    try {
      const a = await loadAssignment(req.params.id);
      if (!a) return res.status(404).json({ error: "Homework not found" });
      if (isImpersonating(req) || !canTeach(req, a)) return res.status(403).json({ error: "Only the teacher can review this homework" });

      const taskIds = new Set((a.content?.tasks || []).map((t) => t.id));
      const comments = { ...(a.teacherComments || {}) };
      for (const [key, value] of Object.entries(req.body.comments || {})) {
        if (!taskIds.has(key)) continue;
        if (value.trim()) comments[key] = value.trim();
        else delete comments[key];
      }
      if (req.body.overall !== undefined) {
        if (req.body.overall.trim()) comments.overall = req.body.overall.trim();
        else delete comments.overall;
      }

      const finishing = req.body.markReviewed && a.status === "SUBMITTED";
      if (req.body.markReviewed && !["SUBMITTED", "REVIEWED"].includes(a.status)) {
        return res.status(409).json({ error: "You can mark it as reviewed once the learner submits it" });
      }

      await prisma.homeworkAssignment.update({
        where: { id: a.id },
        data: {
          teacherComments: comments,
          ...(finishing ? { status: "REVIEWED", reviewedAt: new Date() } : {}),
        },
      });
      const updated = await loadAssignment(a.id);
      if (finishing) {
        try {
          await homeworkNotifier.reviewed({ assignment: updated, overall: comments.overall || "" });
        } catch (e) {
          logger.error({ err: e, homeworkId: a.id }, "homework reviewed notification failed");
        }
      }
      res.json({ homework: toDetail(updated, { asTeacher: true }) });
    } catch (e) {
      logger.error({ err: e }, "PATCH /homework/:id/review error");
      res.status(500).json({ error: "Failed to save review" });
    }
  }
);

router.delete("/homework/:id", requireAuth, validateRequest({ params: HomeworkParams }), async (req, res) => {
  try {
    const a = await loadAssignment(req.params.id);
    if (!a) return res.status(404).json({ error: "Homework not found" });
    if (!canTeach(req, a)) return res.status(403).json({ error: "Only the teacher can remove this homework" });
    if (!isAdmin(req) && !OPEN_STATUSES.includes(a.status)) {
      return res.status(409).json({ error: "Submitted homework can't be removed" });
    }
    await prisma.homeworkAssignment.delete({ where: { id: a.id } });
    res.json({ ok: true });
  } catch (e) {
    logger.error({ err: e }, "DELETE /homework/:id error");
    res.status(500).json({ error: "Failed to remove homework" });
  }
});

export { defaultDueAt };
export default router;
