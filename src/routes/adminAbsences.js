// src/routes/adminAbsences.js
// Absent learners, one entry per session, with everything an admin needs to
// check it: who was marked absent, by whom, when and why, whether they (and the
// trainer) opened the classroom, and what the trainer is paid for the session.
//
//   GET  /admin/absences          ?view=to_review|reviewed|all &days=7|30|90|365|all &teacherId= &q=
//   POST /admin/absences/review   { participantIds, reviewed } tick (or untick) absences as reviewed

import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { logger } from "../lib/logger.js";
import { LESSON_MEETING, lessonMeetUrl } from "../lib/lessonCall.js";
import { requireAuth, requireAdmin } from "../middleware/auth-helpers.js";
import { validateRequest } from "../middleware/validateRequest.js";
import { audit } from "./admin/shared.js";
import { durationMinutes, fullEarningAmount } from "../services/teacherEarningsService.js";

const router = Router();

const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_LIMIT = 200;
export const ABSENCE_STATUSES = ["no_show", "excused"];

const ListQuery = z.object({
  view: z.enum(["to_review", "reviewed", "all"]).optional().default("to_review"),
  days: z.enum(["7", "30", "90", "365", "all"]).optional().default("30"),
  teacherId: z.union([z.literal(""), z.coerce.number().int().positive()]).optional().default(""),
  q: z.string().trim().max(120).optional().default(""),
});

const ReviewBody = z
  .object({
    participantIds: z.array(z.coerce.number().int().positive()).min(1).max(200),
    reviewed: z.boolean(),
  })
  .strict();

/** Prisma filter for an absence still waiting for an admin to look at it. */
export const absenceToReview = {
  status: { in: ABSENCE_STATUSES },
  absenceMarkedAt: { not: null },
  absenceReviewedAt: null,
  session: { status: { not: "canceled" }, type: { not: "TRAINING" } },
};

const person = { select: { id: true, name: true, email: true, phone: true, role: true } };
const shortPerson = (u) => (u ? { id: u.id, name: u.name || u.email, email: u.email, phone: u.phone || null, role: u.role } : null);

// The Join buttons appear 15 minutes before a lesson, but the link in an email
// works at any time. One opened well before the lesson isn't someone coming.
const JOIN_COUNTS_FROM_MS = 30 * 60_000;

/** First join, last leave and number of joins for each user, from classroom activity. */
function presenceBy(events, startAt) {
  const map = new Map();
  const from = new Date(startAt).getTime() - JOIN_COUNTS_FROM_MS;
  for (const e of events) {
    if (new Date(e.occurredAt).getTime() < from) continue;
    const row = map.get(e.userId) || { joins: 0, firstJoinAt: null, lastLeaveAt: null };
    if (e.action === "join") {
      row.joins += 1;
      if (!row.firstJoinAt || e.occurredAt < row.firstJoinAt) row.firstJoinAt = e.occurredAt;
    } else if (e.action === "leave") {
      if (!row.lastLeaveAt || e.occurredAt > row.lastLeaveAt) row.lastLeaveAt = e.occurredAt;
    }
    map.set(e.userId, row);
  }
  return map;
}

router.get(
  "/admin/absences",
  requireAuth,
  requireAdmin,
  validateRequest({ query: ListQuery }),
  async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { view, days, teacherId, q } = req.query;
      const now = new Date();
      const since = days === "all" ? null : new Date(now.getTime() - Number(days) * DAY_MS);

      const sessionWhere = {
        status: { not: "canceled" },
        type: { not: "TRAINING" },
        ...(since ? { startAt: { gte: since, lte: now } } : { startAt: { lte: now } }),
        ...(teacherId ? { teacherId: Number(teacherId) } : {}),
      };
      const absenceWhere = {
        status: { in: ABSENCE_STATUSES },
        ...(view === "to_review" ? { absenceMarkedAt: { not: null }, absenceReviewedAt: null } : {}),
        ...(view === "reviewed" ? { absenceReviewedAt: { not: null } } : {}),
        ...(q
          ? {
              user: {
                OR: [
                  { name: { contains: q, mode: "insensitive" } },
                  { email: { contains: q, mode: "insensitive" } },
                ],
              },
            }
          : {}),
      };

      const sessions = await prisma.session.findMany({
        where: { ...sessionWhere, participants: { some: absenceWhere } },
        orderBy: { startAt: "desc" },
        take: SESSION_LIMIT + 1,
        select: {
          id: true,
          title: true,
          type: true,
          status: true,
          startAt: true,
          endAt: true,
          completedAt: true,
          joinUrl: true,
          backupMeetingUrl: true,
          backupMeetingAt: true,
          meeting: LESSON_MEETING,
          teacher: person,
          participants: {
            select: {
              id: true,
              userId: true,
              status: true,
              attendedAt: true,
              absenceMarkedAt: true,
              absenceMarkedById: true,
              absenceNote: true,
              absenceReviewedAt: true,
              absenceReviewedById: true,
              updatedAt: true,
              user: person,
            },
          },
          feedback: { select: { id: true } },
          teacherFeedbackComments: true,
          homeworkAssignments: { select: { learnerId: true } },
          teacherEarning: {
            select: { id: true, amountMinor: true, status: true, paidAt: true, durationMinutes: true, rateType: true, rateMinor: true },
          },
        },
      });
      const truncated = sessions.length > SESSION_LIMIT;
      const page = sessions.slice(0, SESSION_LIMIT);
      const sessionIds = page.map((s) => s.id);

      const staffIds = new Set();
      for (const s of page) {
        for (const p of s.participants) {
          if (p.absenceMarkedById) staffIds.add(p.absenceMarkedById);
          if (p.absenceReviewedById) staffIds.add(p.absenceReviewedById);
        }
      }

      const [events, lobby, staff] = await Promise.all([
        sessionIds.length
          ? prisma.sessionActivityEvent.findMany({
              where: { sessionId: { in: sessionIds } },
              select: { sessionId: true, userId: true, action: true, occurredAt: true },
            })
          : [],
        sessionIds.length
          ? prisma.classroomLobbyEntry.findMany({
              where: { sessionId: { in: sessionIds } },
              select: { sessionId: true, userId: true, status: true, joinedAt: true },
            })
          : [],
        staffIds.size
          ? prisma.user.findMany({ where: { id: { in: [...staffIds] } }, select: { id: true, name: true, email: true, role: true } })
          : [],
      ]);
      const staffById = new Map(staff.map((u) => [u.id, { id: u.id, name: u.name || u.email, role: u.role }]));
      const eventsBySession = new Map();
      for (const e of events) {
        if (!eventsBySession.has(e.sessionId)) eventsBySession.set(e.sessionId, []);
        eventsBySession.get(e.sessionId).push(e);
      }
      const lobbyByKey = new Map(lobby.map((l) => [`${l.sessionId}:${l.userId}`, l]));

      const items = page.map((s) => {
        const presence = presenceBy(eventsBySession.get(s.id) || [], s.startAt);
        const seen = (userId) => {
          const row = presence.get(userId);
          const waiting = lobbyByKey.get(`${s.id}:${userId}`);
          return {
            joined: Boolean(row?.joins),
            joins: row?.joins || 0,
            firstJoinAt: row?.firstJoinAt || null,
            lastLeaveAt: row?.lastLeaveAt || null,
            lobby: waiting ? { status: waiting.status, at: waiting.joinedAt } : null,
          };
        };
        const absent = s.participants
          .filter((p) => ABSENCE_STATUSES.includes(p.status))
          .map((p) => ({
            participantId: p.id,
            learner: shortPerson(p.user),
            status: p.status,
            markedAt: p.absenceMarkedAt,
            // Absences marked before this was tracked only have the row's last change.
            markedAtApprox: p.absenceMarkedAt ? null : p.updatedAt,
            markedBy: staffById.get(p.absenceMarkedById) || null,
            note: p.absenceNote || "",
            reviewedAt: p.absenceReviewedAt,
            reviewedBy: staffById.get(p.absenceReviewedById) || null,
            classroom: seen(p.userId),
          }));
        const present = s.participants
          .filter((p) => !ABSENCE_STATUSES.includes(p.status) && p.status !== "canceled")
          .map((p) => ({ learner: shortPerson(p.user), status: p.status }));
        const earning = s.teacherEarning;
        return {
          session: {
            id: s.id,
            title: s.title,
            type: s.type,
            status: s.status,
            startAt: s.startAt,
            endAt: s.endAt,
            durationMinutes: durationMinutes(s.startAt, s.endAt),
            completedAt: s.completedAt,
            externalMeeting: Boolean(s.joinUrl),
            // Plan B: held on Google Meet, so the classroom may have seen nobody.
            backupMeeting: Boolean(s.backupMeetingUrl),
            backupMeetingAt: s.backupMeetingUrl ? s.backupMeetingAt : null,
            // Held on its own Google Meet link: only taps on Join are known.
            onMeet: Boolean(lessonMeetUrl(s)) && !s.backupMeetingUrl,
          },
          teacher: shortPerson(s.teacher),
          teacherClassroom: s.teacher ? seen(s.teacher.id) : null,
          absent,
          present,
          everyoneAbsent: present.length === 0,
          feedbackWritten: Boolean(s.feedback || s.teacherFeedbackComments),
          homeworkGiven: s.homeworkAssignments.length > 0,
          pay: earning
            ? {
                amountMinor: earning.amountMinor,
                status: earning.status,
                paidAt: earning.paidAt,
                rateType: earning.rateType,
                // Nobody came, so the trainer gets half (see services/payHold.js).
                halfPay: earning.amountMinor < fullEarningAmount(earning),
              }
            : null,
        };
      });

      // Learners absent more than once in the period, across every session (not just this page).
      const repeatRows = await prisma.sessionParticipant.groupBy({
        by: ["userId"],
        where: { status: { in: ABSENCE_STATUSES }, session: sessionWhere },
        _count: { _all: true },
        having: { userId: { _count: { gt: 1 } } },
        orderBy: { _count: { userId: "desc" } },
        take: 10,
      });
      const repeatUsers = repeatRows.length
        ? await prisma.user.findMany({ where: { id: { in: repeatRows.map((r) => r.userId) } }, select: { id: true, name: true, email: true } })
        : [];
      const repeatName = new Map(repeatUsers.map((u) => [u.id, u.name || u.email]));

      const [toReview, absencesInPeriod] = await Promise.all([
        prisma.sessionParticipant.count({ where: { ...absenceToReview, session: { ...absenceToReview.session, ...sessionWhere } } }),
        prisma.sessionParticipant.count({ where: { status: { in: ABSENCE_STATUSES }, session: sessionWhere } }),
      ]);

      const paidForAbsent = items
        .filter((i) => i.everyoneAbsent && i.pay)
        .reduce((sum, i) => sum + i.pay.amountMinor, 0);

      return res.json({
        generatedAt: now,
        filters: { view, days, teacherId: teacherId || null, q },
        summary: {
          toReview,
          absences: absencesInPeriod,
          sessionsShown: items.length,
          everyoneAbsentSessions: items.filter((i) => i.everyoneAbsent).length,
          payForAbsentSessionsMinor: paidForAbsent,
          repeat: repeatRows.map((r) => ({ id: r.userId, name: repeatName.get(r.userId) || `#${r.userId}`, count: r._count._all })),
        },
        items,
        truncated,
      });
    } catch (e) {
      logger.error({ err: e }, "GET /admin/absences failed");
      return res.status(500).json({ error: "Couldn't load absences" });
    }
  }
);

router.post(
  "/admin/absences/review",
  requireAuth,
  requireAdmin,
  validateRequest({ body: ReviewBody }),
  async (req, res) => {
    try {
      const { participantIds, reviewed } = req.body;
      const now = new Date();
      const result = await prisma.sessionParticipant.updateMany({
        where: { id: { in: participantIds }, status: { in: ABSENCE_STATUSES } },
        data: reviewed
          ? { absenceReviewedAt: now, absenceReviewedById: req.user.id }
          : { absenceReviewedAt: null, absenceReviewedById: null },
      });
      await audit(req.user.id, reviewed ? "absence_reviewed" : "absence_review_undone", "SessionParticipant", participantIds[0], {
        participantIds,
      });
      return res.json({ ok: true, updated: result.count, reviewedAt: reviewed ? now : null });
    } catch (e) {
      logger.error({ err: e }, "POST /admin/absences/review failed");
      return res.status(500).json({ error: "Couldn't save" });
    }
  }
);

export default router;
