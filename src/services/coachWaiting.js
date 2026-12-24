// "Your coach is waiting": 3 to 15 minutes after a session starts, when the
// coach is in the classroom and a learner hasn't shown up. Showing up is any
// of: joined or joining now (the classrooms report it), waiting in the
// waiting room, or let into the classroom earlier (every app version and the
// website record that when they join), so nobody already in gets it.
// A lesson on Google Meet is left alone: the learner may already be there. A learner who said they're running late isn't told. Once per learner per
// session; checked every 30 seconds with the reminders.

import { prisma } from "../lib/prisma.js";
import { NOT_ON_MEET } from "../lib/lessonCall.js";
import { TTL_MS } from "./classroomMonitorService.js";
import { learnerNotificationCopy } from "./learnerNotificationCopy.js";

const MINUTE_MS = 60_000;

export async function notifyCoachWaiting({ db = prisma, now = new Date(), notify } = {}) {
  if (!notify) ({ createNotification: notify } = await import("./notificationsService.js"));
  const sessions = await db.session.findMany({
    where: {
      status: "scheduled", teacherId: { not: null }, type: { not: "TRAINING" }, backupMeetingUrl: null, ...NOT_ON_MEET,
      startAt: { gte: new Date(now.getTime() - 15 * MINUTE_MS), lte: new Date(now.getTime() - 3 * MINUTE_MS) },
    },
    select: { id: true, userId: true, teacherId: true, participants: { select: { userId: true, status: true } } },
    take: 200,
  });
  if (!sessions.length) return 0;
  const ids = sessions.map((s) => s.id);
  const [signals, lobby] = await Promise.all([
    db.classroomMonitorSignal.findMany({
      where: { sessionId: { in: ids }, updatedAt: { gte: new Date(now.getTime() - TTL_MS) } },
      select: { sessionId: true, userId: true, state: true },
    }),
    db.classroomLobbyEntry.findMany({ where: { sessionId: { in: ids }, status: { in: ["WAITING", "ADMITTED"] } }, select: { sessionId: true, userId: true } }),
  ]);
  const has = (sessionId, userId, states) => signals.some((s) => s.sessionId === sessionId && s.userId === userId && states.includes(s.state));

  const candidates = [];
  for (const session of sessions) {
    if (!has(session.id, session.teacherId, ["joined"])) continue;
    const learnerIds = session.participants?.length
      ? session.participants.filter((p) => !["canceled", "no_show", "excused"].includes(p.status)).map((p) => p.userId)
      : session.userId ? [session.userId] : [];
    for (const userId of learnerIds) {
      if (userId === session.teacherId || has(session.id, userId, ["joined", "connecting"])) continue;
      if (lobby.some((entry) => entry.sessionId === session.id && entry.userId === userId)) continue;
      candidates.push({ sessionId: session.id, userId });
    }
  }
  if (!candidates.length) return 0;

  const [learners, already] = await Promise.all([
    db.user.findMany({ where: { id: { in: [...new Set(candidates.map((c) => c.userId))] }, role: "learner", isDisabled: false }, select: { id: true } }),
    db.notification.findMany({
      where: { deliveryKey: { in: candidates.flatMap((c) => [`coach-waiting:${c.sessionId}:${c.userId}`, `running-late:${c.sessionId}:${c.userId}`]) } },
      select: { deliveryKey: true },
    }),
  ]);
  const isLearner = new Set(learners.map((l) => l.id));
  const done = new Set(already.map((n) => n.deliveryKey));
  let sent = 0;
  for (const { sessionId, userId } of candidates) {
    const key = `coach-waiting:${sessionId}:${userId}`;
    if (!isLearner.has(userId) || done.has(key) || done.has(`running-late:${sessionId}:${userId}`)) continue;
    await notify({
      userId, type: "coach_waiting",
      ...learnerNotificationCopy("coach_waiting"),
      data: { sessionId },
      deliveryKey: key,
    });
    sent += 1;
  }
  return sent;
}
