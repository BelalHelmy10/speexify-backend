import { formatCreditAmount } from "../../../services/packageCredits.js";
import { cancelBooking } from "../../../services/cancelBooking.js";
import { deleteSessionForAdmin } from "../../../services/adminSessionRemoval.js";
// src/routes/sessions/admin/bulkRoutes.js

import {
  Router,
  prisma,
  requireAuth,
  requireAdmin,
  refundOneCredit,
  logger,
  audit,
} from "./shared.js";
import {
  sendCancellationNotifications,
  sendTeacherAssignmentNotifications,
} from "../../../services/notificationsService.js";
import {
  ADMIN_ALERT_TYPES,
  notifyAdmins,
} from "../../../services/adminAlertsService.js";

const router = Router();

// POST /api/admin/sessions/bulk - Bulk session operations
router.post("/admin/sessions/bulk", requireAuth, requireAdmin, async (req, res) => {
  try {
    const { ids, action, teacherId } = req.body;

    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: "ids must be a non-empty array" });
    }
    if (!["delete", "cancel", "assign-teacher"].includes(action)) {
      return res.status(400).json({
        error: "Invalid action. Use: delete, cancel, or assign-teacher",
      });
    }
    if (action === "assign-teacher" && !teacherId) {
      return res.status(400).json({
        error: "teacherId is required for assign-teacher action",
      });
    }

    const sessionIds = ids.map((id) => Number(id)).filter((id) => !isNaN(id));
    if (sessionIds.length === 0) {
      return res.status(400).json({ error: "No valid session IDs provided" });
    }

    const sessions = await prisma.session.findMany({
      where: { id: { in: sessionIds } },
      select: {
        id: true,
        status: true,
        type: true,
        title: true,
        startAt: true,
        endAt: true,
        teacherId: true,
        trainingAdminId: true,
        joinUrl: true,
        userId: true,
        participants: { select: { userId: true, status: true } },
      },
    });

    if (sessions.length === 0) {
      return res.status(404).json({ error: "No sessions found with provided IDs" });
    }

    let affected = 0;
    let refundedCredits = 0;
    const errors = [];
    const canceledInstead = [];

    for (const session of sessions) {
      try {
        if (action === "delete") {
          // Any session, running or finished; one already paid out is cancelled instead.
          const result = await deleteSessionForAdmin(session.id);
          await audit(req.user.id, result.deleted ? "session_delete" : "session_cancel", "Session", session.id, {
            bulk: true,
            ...(result.deleted ? {} : { canceledInsteadOfDeleted: true }),
          });
          if (result.canceledInstead) canceledInstead.push(session.id);
          try {
            // Learners aren't told about a session that already took place.
            if (session.status === "completed" || session.status === "canceled") { affected++; continue; }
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
            logger.error({ err: notificationError, sessionId: session.id }, "bulk deletion notifications failed");
          }
          affected++;
        } else if (action === "cancel") {
          if (session.status !== "canceled") {
            const cancellation = await cancelBooking(session.id, { force: true });
            refundedCredits += cancellation.refundResults.reduce((sum, result) => sum + (result.credits || 0), 0);

            const refundFailures = cancellation.refundResults.filter((result) => !result.refunded);
            if (refundFailures.length) {
              await notifyAdmins({
                type: ADMIN_ALERT_TYPES.CREDIT_ATTENTION,
                title: "Some canceled-session credits were not refunded",
                body: `Session #${session.id} canceled, but ${refundFailures.length} credit refund(s) need review.`,
                severity: "critical",
                adminPath: `/admin?section=sessions&sessionId=${session.id}`,
                data: { sessionId: session.id, refundFailures },
                dedupeKey: `credit-refund-failed:${session.id}`,
                dedupeWindowMs: null,
                email: "critical",
                mandatory: true,
              });
            }

            await audit(req.user.id, "session_cancel", "Session", session.id, { bulk: true });
            try {
              if (session.status === "completed") { affected++; continue; }
              const learnerIds = session.participants.filter((p) => p.status !== "canceled").map((p) => p.userId);
              if (!learnerIds.length && session.userId) learnerIds.push(session.userId);
              await sendCancellationNotifications({
                session,
                learnerIds,
                teacherId: session.teacherId,
                canceledBy: req.user.id,
                refunded: cancellation.refundResults.some((result) => result.refunded),
              });
            } catch (notificationError) {
              logger.error({ err: notificationError, sessionId: session.id }, "bulk cancellation notifications failed");
            }
            affected++;
          }
        } else if (action === "assign-teacher") {
          if (session.type === "TRAINING") {
            errors.push({ sessionId: session.id, error: "Edit training individually to notify the teacher and check conflicts" });
            continue;
          }
          const teacher = await prisma.user.findFirst({
            where: { id: Number(teacherId), role: { in: ["teacher", "admin"] } },
          });

          if (!teacher) {
            errors.push({ sessionId: session.id, error: "Invalid teacher ID" });
            continue;
          }

          if (Number(session.teacherId) === Number(teacherId)) {
            affected++;
            continue;
          }

          await prisma.session.update({
            where: { id: session.id },
            data: { teacherId: Number(teacherId) },
          });

          await audit(req.user.id, "session_assign_teacher", "Session", session.id, {
            teacherId: Number(teacherId),
            bulk: true,
          });
          try {
            const learnerIds = session.participants.filter((p) => p.status !== "canceled").map((p) => p.userId);
            if (!learnerIds.length && session.userId) learnerIds.push(session.userId);
            await sendTeacherAssignmentNotifications({
              session: { ...session, teacherId: Number(teacherId) },
              learnerIds,
              previousTeacherId: session.teacherId,
              teacherId: Number(teacherId),
              changedBy: req.user.id,
            });
          } catch (notificationError) {
            logger.error({ err: notificationError, sessionId: session.id }, "bulk teacher-assignment notifications failed");
          }
          affected++;
        }
      } catch (e) {
        logger.error({ err: e, sessionId: session.id }, `Bulk ${action} failed for session`);
        errors.push({
          sessionId: session.id,
          error: e.message,
        });
      }
    }

    return res.json({
      ok: true,
      affected,
      total: sessions.length,
      action,
      ...(action === "cancel" ? { refundedCredits: formatCreditAmount(refundedCredits) } : {}),
      ...(action === "assign-teacher" ? { teacherId: Number(teacherId) } : {}),
      ...(errors.length > 0 ? { errors } : {}),
      ...(canceledInstead.length ? { canceledInstead } : {}),
    });
  } catch (err) {
    logger.error({ err }, "admin.sessions.bulk error");
    return res.status(500).json({ error: "Failed to perform bulk operation" });
  }
});

export default router;
