// src/routes/sessions/attendance.js
// Attendance marking endpoint

import { Router, prisma, requireAuth, logger } from "./_shared.js";
import {
    ADMIN_ALERT_TYPES,
    notifyAdmins,
} from "../../services/adminAlertsService.js";
import { syncTrialNoShowPay } from "../../services/teacherEarningsService.js";
import { sendMissedSessionNotifications } from "../../services/notificationsService.js";

const router = Router();

// --------------------------------------------------------------------------
// POST /api/sessions/:id/attendance - Mark attendance per participant
// --------------------------------------------------------------------------
router.post("/sessions/:id/attendance", requireAuth, async (req, res) => {
    try {
        const sessionId = Number(req.params.id);
        if (!sessionId || Number.isNaN(sessionId)) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const { participants } = req.body || {};
        if (!Array.isArray(participants) || participants.length === 0) {
            return res.status(400).json({ error: "participants[] is required" });
        }

        const session = await prisma.session.findUnique({
            where: { id: sessionId },
            select: {
                id: true,
                startAt: true,
                teacherId: true,
                status: true,
                type: true,
                isTrial: true,
                participants: { select: { userId: true, status: true } },
            },
        });

        if (!session) return res.status(404).json({ error: "Session not found" });

        const isTeacher = session.teacherId === req.user.id;
        const isAdmin = req.user.role === "admin";
        if (!(isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Forbidden" });
        }

        const now = new Date();
        if (now < new Date(session.startAt)) {
            return res.status(400).json({
                error: "Cannot mark attendance before session starts",
            });
        }

        const allowedStatuses = new Set(["attended", "no_show", "excused"]);

        await prisma.$transaction(async (tx) => {
            for (const p of participants) {
                const uid = Number(p.userId);
                const status = String(p.status);

                if (!uid || !allowedStatuses.has(status)) continue;

                // Record who marked an absence and when, for /admin/absences;
                // clear it when the learner is marked present again.
                const before = session.participants.find((row) => row.userId === uid)?.status;
                const absent = status === "no_show" || status === "excused";
                const absenceFields = !absent
                    ? {
                          absenceMarkedAt: null,
                          absenceMarkedById: null,
                          absenceNote: null,
                          absenceReviewedAt: null,
                          absenceReviewedById: null,
                      }
                    : before !== status
                      ? {
                            absenceMarkedAt: new Date(),
                            absenceMarkedById: req.user.id,
                            absenceReviewedAt: null,
                            absenceReviewedById: null,
                        }
                      : {};

                await tx.sessionParticipant.updateMany({
                    where: {
                        sessionId,
                        userId: uid,
                        status: { not: "canceled" },
                    },
                    data: {
                        status,
                        attendedAt: status === "attended" ? new Date() : null,
                        ...absenceFields,
                    },
                });
            }
        });

        // A trial the learner didn't come to is paid half; marking them
        // present again puts the pay back to full.
        try {
            await syncTrialNoShowPay(sessionId, prisma);
        } catch (e) {
            logger.error({ err: e, sessionId }, "trial no-show pay update failed");
        }

        const noShowIds = participants
            .filter((participant) => participant?.status === "no_show")
            .map((participant) => Number(participant.userId))
            .filter(Number.isFinite);
        // Learners newly marked absent hear about it, with a way back.
        const newlyMissed = noShowIds.filter((uid) => {
            const before = session.participants.find((row) => row.userId === uid)?.status;
            return before && before !== "no_show" && before !== "canceled";
        });
        if (newlyMissed.length) {
            await sendMissedSessionNotifications({ session, learnerIds: newlyMissed })
                .catch((e) => logger.error({ err: e, sessionId }, "missed-session notices failed"));
        }
        if (noShowIds.length) {
            const learners = await prisma.user.findMany({
                where: { id: { in: noShowIds } },
                select: { id: true, name: true, email: true },
            });
            await notifyAdmins({
                type: ADMIN_ALERT_TYPES.SESSION_ATTENTION,
                title: `${noShowIds.length} learner${noShowIds.length === 1 ? "" : "s"} marked no-show`,
                body: `${learners.map((learner) => learner.name || learner.email).join(", ") || "Attendance"} for session #${sessionId}.`,
                severity: "warning",
                adminPath: "/admin/absences",
                data: { sessionId, learnerIds: noShowIds },
                dedupeKey: `session-no-show:${sessionId}:${noShowIds.sort((a, b) => a - b).join("-")}`,
                dedupeWindowMs: null,
            });
        }

        return res.json({ ok: true });
    } catch (e) {
        logger.error({ err: e }, "mark attendance failed");
        return res.status(500).json({ error: "Failed to mark attendance" });
    }
});

export default router;
