import { Router } from "express";
import "../../config/testIsolation.js"; // before Prisma, which loads .env
import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { requireAuth, requireAdmin } from "../../middleware/auth-helpers.js";
import { logger } from "../../lib/logger.js";
import { LESSON_MEETING, lessonMeetUrl } from "../../lib/lessonCall.js";
import { describeParticipant } from "../../services/classroomMonitorService.js";

const router = Router();
const personSelect = { id: true, name: true, email: true, phone: true, role: true };

router.get("/admin/classroom-monitor", requireAuth, requireAdmin, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const now = new Date();
    const sessions = await prisma.session.findMany({
      where: {
        status: "scheduled",
        startAt: { lte: new Date(now.getTime() + 60 * 60_000) },
        OR: [
          { endAt: { gte: new Date(now.getTime() - 15 * 60_000) } },
          { endAt: null, startAt: { gte: new Date(now.getTime() - 4 * 60 * 60_000) } },
        ],
      },
      select: {
        id: true, title: true, startAt: true, endAt: true, type: true, joinUrl: true,
        backupMeetingUrl: true, backupMeetingAt: true, backupMeetingReason: true, meeting: LESSON_MEETING,
        teacher: { select: personSelect }, user: { select: personSelect },
        participants: { where: { status: { not: "canceled" } }, select: { user: { select: personSelect } } },
        classroomLobbyEntries: { select: { userId: true, status: true, updatedAt: true } },
      },
      orderBy: [{ startAt: "asc" }, { id: "asc" }], take: 301,
    });
    const selected = sessions.slice(0, 300);
    const ids = selected.map(session => session.id);
    const signals = ids.length ? await prisma.$queryRaw`SELECT "sessionId", "userId", "clientId", "state", "issue", "issueCause", "issueDevice", "issueAt", "updatedAt" FROM "ClassroomMonitorSignal" WHERE "sessionId" IN (${Prisma.join(ids)})` : [];
    const items = selected.map(session => {
      const people = new Map();
      const add = (person, role) => { if (person && !people.has(person.id)) people.set(person.id, { id: person.id, name: person.name || person.email, email: person.email, phone: person.phone, role }); };
      add(session.teacher, "teacher");
      add(session.user, "learner");
      for (const { user } of session.participants) add(user, user.role === "teacher" ? "teacher" : "learner");
      const participants = [...people.values()].map(person => ({
        ...person,
        ...describeParticipant(signals.filter(row => row.sessionId === session.id && row.userId === person.id), session.classroomLobbyEntries.find(row => row.userId === person.id), now.getTime()),
      }));
      return { id: session.id, title: session.title, startAt: session.startAt, endAt: session.endAt, type: session.type, externalMeeting: Boolean(session.joinUrl), meetUrl: session.backupMeetingUrl ? null : lessonMeetUrl(session), backupMeeting: session.backupMeetingAt ? { active: Boolean(session.backupMeetingUrl), url: session.backupMeetingUrl, at: session.backupMeetingAt, reason: session.backupMeetingReason } : null, participants };
    });
    res.json({ items, generatedAt: now.toISOString(), truncated: sessions.length > 300 });
  } catch (err) {
    logger.error({ err }, "Failed to load classroom monitor");
    res.status(500).json({ error: "Could not load the classroom monitor." });
  }
});

export default router;
