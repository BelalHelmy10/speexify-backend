// src/routes/sessions/admin/listRoutes.js

import { feedbackStillDue } from "../../../services/teacherActionItems.js";
import { trialJoinUrl } from "../../../services/trialJoinLinks.js";
import { lessonLinksFor } from "../../../services/sessionActivity.js";
import { LESSON_MEETING, withLessonCall } from "../../../lib/lessonCall.js";
import {
  Router,
  prisma,
  requireAuth,
  requireAdmin,
  logger,
  ADMIN_SESSIONS_DEFAULT_LIMIT,
  ADMIN_SESSIONS_MAX_LIMIT,
  ADMIN_SESSIONS_MAX_OFFSET,
  parseBoundedInt,
} from "./shared.js";

const router = Router();

// Always finish with a unique key so equal names/dates stay stable across pages.
const SESSION_SORTS = new Map([
  ["start_asc", [{ startAt: "asc" }, { id: "asc" }]],
  ["start_desc", [{ startAt: "desc" }, { id: "desc" }]],
  ["title_asc", [{ title: "asc" }, { startAt: "asc" }, { id: "asc" }]],
  ["title_desc", [{ title: "desc" }, { startAt: "asc" }, { id: "asc" }]],
  ["teacher_asc", [{ teacher: { name: { sort: "asc", nulls: "last" } } }, { startAt: "asc" }, { id: "asc" }]],
  ["teacher_desc", [{ teacher: { name: { sort: "desc", nulls: "last" } } }, { startAt: "asc" }, { id: "asc" }]],
  ["created_desc", [{ createdAt: "desc" }, { id: "desc" }]],
  ["created_asc", [{ createdAt: "asc" }, { id: "asc" }]],
]);

// A free session's no-sign-in link for its learner, for admins to send on.
// It works only while the session is scheduled (see trialJoinLinks.js).
function learnerJoinLink(session, trialBooking) {
  const learner = session.user;
  if (!session.isTrial || session.status !== "scheduled" || learner?.role !== "learner") return null;
  const locale = (trialBooking?.locale || learner.language) === "ar" ? "ar" : "en";
  return trialJoinUrl(session.id, learner.id, locale, "shared");
}

function parseDateBoundary(value, boundary) {
  if (!value || typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(trimmed);
  const parsed = dateOnly
    ? (() => {
        const [year, month, day] = trimmed.split("-").map(Number);
        return boundary === "end"
          ? new Date(year, month - 1, day, 23, 59, 59, 999)
          : new Date(year, month - 1, day, 0, 0, 0, 0);
      })()
    : new Date(trimmed);

  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

// GET /api/admin/sessions - List all sessions (admin)
router.get("/admin/sessions", requireAuth, requireAdmin, async (req, res) => {
  try {
    const {
      q = "",
      userId = "",
      teacherId = "",
      type = "",
      status = "",
      range = "",
      from = "",
      to = "",
      needsTeacher = "",
      needsFeedback = "",
      sessionId = "",
      sort = "",
    } = req.query;
    const take = parseBoundedInt(req.query.limit, {
      fallback: ADMIN_SESSIONS_DEFAULT_LIMIT,
      min: 1,
      max: ADMIN_SESSIONS_MAX_LIMIT,
    });
    const skip = parseBoundedInt(req.query.offset, {
      fallback: 0,
      min: 0,
      max: ADMIN_SESSIONS_MAX_OFFSET,
    });

    const now = new Date();
    const where = {};

    if (sessionId && Number.isSafeInteger(Number(sessionId)) && Number(sessionId) > 0) {
      where.id = Number(sessionId);
    }

    if (userId && Number.isFinite(Number(userId))) {
      const uid = Number(userId);
      where.OR = [{ userId: uid }, { participants: { some: { userId: uid } } }];
    }

    if (teacherId && Number.isFinite(Number(teacherId))) {
      where.AND = [...(where.AND || []), { OR: [{ teacherId: Number(teacherId) }, { type: "TRAINING", participants: { some: { userId: Number(teacherId), status: { not: "canceled" } } } }] }];
    }

    if (["ONE_ON_ONE", "GROUP", "TRAINING"].includes(type)) {
      where.type = type;
    }

    if (["scheduled", "completed", "canceled"].includes(status)) {
      where.status = status;
    }

    if (needsTeacher === "1" || needsTeacher === "true") {
      where.teacherId = null;
      where.type = { not: "TRAINING" };
    }

    if (needsFeedback === "1" || needsFeedback === "true") {
      // The trainer has not written feedback. (feedbackScore is the
      // learner's star rating, so it can't tell us this.)
      where.status = "completed";
      // Sessions where every learner was absent need no feedback.
      Object.assign(where, feedbackStillDue);
      where.type = { not: "TRAINING" };
    }

    if (q) {
      where.AND = [
        ...(where.AND || []),
        {
          OR: [
            { title: { contains: q, mode: "insensitive" } },
            { joinUrl: { contains: q, mode: "insensitive" } },
          ],
        },
      ];
    }

    const fromDate = parseDateBoundary(from, "start");
    const toDate = parseDateBoundary(to, "end");
    if (fromDate || toDate) {
      where.AND = [
        ...(where.AND || []),
        {
          startAt: {
            ...(fromDate ? { gte: fromDate } : {}),
            ...(toDate ? { lte: toDate } : {}),
          },
        },
      ];
    }

    if (range === "upcoming") {
      where.AND = [
        ...(where.AND || []),
        { startAt: { gte: now } },
        { status: { not: "canceled" } },
      ];
    } else if (range === "past") {
      where.AND = [
        ...(where.AND || []),
        {
          OR: [
            { endAt: { lt: now } },
            { AND: [{ endAt: null }, { startAt: { lt: now } }] },
          ],
        },
      ];
    }

    const orderBy = SESSION_SORTS.get(sort) || SESSION_SORTS.get("start_asc");

    const [items, total] = await Promise.all([
      prisma.session.findMany({
        where,
        include: {
          user: { select: { id: true, name: true, email: true, phone: true, role: true, language: true } },
          teacher: { select: { id: true, name: true, email: true, phone: true } },
          trainingAdmin: { select: { id: true, name: true, email: true } },
          trialBooking: { select: { locale: true } },
          meeting: LESSON_MEETING,
          participants: {
            select: {
              userId: true,
              status: true,
              user: { select: { id: true, name: true, email: true, phone: true, role: true } },
            },
          },
        },
        orderBy,
        take,
        skip,
      }),
      prisma.session.count({ where }),
    ]);

    const shaped = items.map(({ trialBooking, ...s }) => {
      const activeParticipants = (s.participants || []).filter(
        (p) => p.status !== "canceled"
      );
      const learners =
        s.type === "GROUP" || s.type === "TRAINING"
          ? activeParticipants.map((p) => ({
              ...p.user,
              status: p.status,
            }))
          : s.user
            ? [{ ...s.user, status: "booked" }]
            : [];
      return {
        ...withLessonCall(s),
        participantCount: activeParticipants.length,
        learnerJoinLink: learnerJoinLink(s, trialBooking),
        // Each person's own link, to send by hand: opening it is recorded.
        personLinks: lessonLinksFor(s, [s.teacher, ...learners.filter((p) => p.id !== s.teacher?.id)]),
        learners,
      };
    });

    return res.json({ items: shaped, total });
  } catch (err) {
    logger.error({ err }, "admin.sessions.list error");
    return res.status(500).json({ error: "Failed to load sessions" });
  }
});

export default router;
