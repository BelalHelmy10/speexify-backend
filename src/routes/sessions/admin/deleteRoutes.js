// src/routes/sessions/admin/deleteRoutes.js

import {
  Router,
  prisma,
  requireAuth,
  requireAdmin,
  logger,
  audit,
} from "./shared.js";
import { sendCancellationNotifications } from "../../../services/notificationsService.js";
import { deleteSessionForAdmin } from "../../../services/adminSessionRemoval.js";

const router = Router();

// DELETE /api/admin/sessions/:id - Delete any session, running or finished.
// A session the trainer was already paid for is cancelled instead
// (see services/adminSessionRemoval.js).
router.delete("/admin/sessions/:id", requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const session = await prisma.session.findUnique({ where: { id }, select: { id: true, type: true, status: true, title: true, startAt: true, endAt: true, userId: true, teacherId: true, trainingAdminId: true, joinUrl: true, participants: { select: { userId: true, status: true } } } });
    if (!session) return res.status(404).json({ error: "Session not found" });
    const result = await deleteSessionForAdmin(id);
    await audit(req.user.id, result.deleted ? "session_delete" : "session_cancel", "Session", id, result.deleted ? undefined : { canceledInsteadOfDeleted: true });
    try {
      // Learners aren't told about a session that already took place.
      if (session.status === "completed" || session.status === "canceled") return res.json({ ok: true, ...result });
      const learnerIds = session.participants.filter((p) => p.status !== "canceled").map((p) => p.userId);
      if (!learnerIds.length && session.userId) learnerIds.push(session.userId);
      await sendCancellationNotifications({
        session,
        learnerIds,
        teacherId: session.teacherId,
        canceledBy: req.user.id,
        refunded: false,
      });
    } catch (notificationError) {
      logger.error({ err: notificationError, sessionId: id }, "session deletion notifications failed");
    }
    return res.json({ ok: true, ...result });
  } catch (err) {
    logger.error({ err }, "admin.sessions.delete error");
    return res.status(500).json({ error: "Failed to delete session" });
  }
});

export default router;
