import { Router, prisma, requireAuth, requireAdmin, logger } from "./_shared.js";

const router = Router();

router.post("/sessions/:id/activity", requireAuth, async (req, res) => {
  const sessionId = Number(req.params.id);
  const { eventId, action, occurredAt } = req.body || {};
  if (!Number.isSafeInteger(sessionId) || sessionId <= 0 || typeof eventId !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(eventId) || !["join", "leave"].includes(action)) {
    return res.status(400).json({ error: "Invalid session activity" });
  }
  // Administrative impersonation must never be recorded as a participant.
  if (req.user.role === "admin" || Number(req.viewUserId) !== req.user.id) return res.status(403).json({ error: "Participant access required" });
  try {
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { id: true, userId: true, teacherId: true, participants: { select: { userId: true, status: true } } },
    });
    if (!session) return res.status(404).json({ error: "Session not found" });
    if (session.teacherId !== req.user.id && session.userId !== req.user.id && !session.participants.some(person => person.userId === req.user.id && person.status !== "canceled")) {
      return res.status(403).json({ error: "Participant access required" });
    }
    const suppliedTime = new Date(occurredAt);
    const time = Number.isFinite(suppliedTime.getTime()) && Math.abs(Date.now() - suppliedTime.getTime()) <= 24 * 60 * 60_000 ? suppliedTime : new Date();
    await prisma.$executeRaw`INSERT INTO "SessionActivityEvent" ("eventId", "sessionId", "userId", "action", "occurredAt") VALUES (${eventId}, ${sessionId}, ${req.user.id}, ${action}, ${time}) ON CONFLICT ("eventId") DO NOTHING`;
    return res.json({ ok: true });
  } catch (err) {
    logger.error({ err, sessionId }, "Failed to record session activity");
    return res.status(500).json({ error: "Could not record session activity" });
  }
});

router.get("/admin/sessions/:id/activity", requireAuth, requireAdmin, async (req, res) => {
  const sessionId = Number(req.params.id);
  if (!Number.isSafeInteger(sessionId) || sessionId <= 0) return res.status(400).json({ error: "Invalid session" });
  res.set("Cache-Control", "no-store");
  try {
    const session = await prisma.session.findUnique({ where: { id: sessionId }, select: { id: true } });
    if (!session) return res.status(404).json({ error: "Session not found" });
    const events = await prisma.$queryRaw`SELECT e."eventId", e."userId", e."action", e."occurredAt", e."receivedAt", u."name", u."email", u."role" FROM "SessionActivityEvent" e JOIN "User" u ON u."id" = e."userId" WHERE e."sessionId" = ${sessionId} ORDER BY e."occurredAt" DESC, e."eventId" DESC LIMIT 501`;
    return res.json({ events: events.slice(0, 500), truncated: events.length > 500 });
  } catch (err) {
    logger.error({ err, sessionId }, "Failed to load session activity");
    return res.status(500).json({ error: "Could not load session activity" });
  }
});

export default router;
