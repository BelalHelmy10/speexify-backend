import { cancelBooking } from "../../services/cancelBooking.js";
import {
    sendCompletionNotifications,
    sendSessionUpdatedNotifications,
} from "../../services/notificationsService.js";
// src/routes/sessions/lifecycle.js
// Session lifecycle: complete, cancel, reschedule

import {
    Router,
    prisma,
    requireAuth,
    findSessionConflicts,
    refundOneCredit,
    sendCancellationNotifications,
    logger,
} from "./_shared.js";
import {
    getIdempotencyKeyFromRequest,
    beginIdempotentRequest,
    completeIdempotentRequest,
    abandonIdempotentRequest,
} from "../../services/idempotencyService.js";
import { z } from "zod";
import { audit } from "../admin/shared.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import {
    completeSessionWithTeacherEarningOutbox,
    processTeacherEarningSnapshotJob,
} from "../../services/teacherEarningsService.js";
import {
    assertSessionCanBeRescheduled,
    SESSION_TERMINAL_ERROR_CODE,
    rescheduleScheduledSession,
} from "../../services/sessionLifecycleService.js";

const router = Router();

const SessionIdParamsSchema = z.object({
    id: z.coerce.number().int().positive(),
});

const RescheduleBodySchema = z
    .object({
        startAt: z.coerce.date(),
        endAt: z.coerce.date().nullable().optional(),
    })
    .strict();

// --------------------------------------------------------------------------
// POST /api/sessions/:id/complete - Mark session as completed
// FIX: Unified credit consumption - consume for ALL non-canceled participants
// --------------------------------------------------------------------------
router.post(
    "/sessions/:id/complete",
    requireAuth,
    validateRequest({ params: SessionIdParamsSchema }),
    async (req, res) => {
    try {
        const id = Number(req.params.id);
        const session = await prisma.session.findUnique({
            where: { id },
            select: {
                id: true,
                title: true,
                type: true,
                status: true,
                userId: true,
                teacherId: true,
                startAt: true,
                endAt: true,
                joinUrl: true,
                participants: { select: { userId: true, status: true } },
            },
        });

        if (!session) return res.status(404).json({ error: "Not found" });

        const canComplete =
            req.user.role === "admin" ||
            req.user.id === session.teacherId;

        if (!canComplete) return res.status(403).json({ error: "Forbidden" });

        // Already completed - do nothing
        if (session.status === "completed") {
            return res.json({ ok: true, alreadyCompleted: true });
        }

        // Completion and the durable payroll outbox row commit atomically.
        const completion = await completeSessionWithTeacherEarningOutbox(id);
        if (completion.job) {
            try {
                const payroll = await processTeacherEarningSnapshotJob(completion.job.id);
                if (!payroll.ok) {
                    logger.warn(
                        { jobId: completion.job.id, sessionId: id },
                        "teacher payroll snapshot queued for retry"
                    );
                }
            } catch (payrollError) {
                // The committed outbox row is the source of truth. An inline
                // delivery failure must not turn a successful completion into
                // a client-visible failure.
                logger.error(
                    { err: payrollError, jobId: completion.job.id, sessionId: id },
                    "teacher payroll snapshot processor unavailable"
                );
            }
        }

        // Credits are consumed on booking, not on completion
        // No credit operations needed here

        try {
            const learnerIds = session.participants?.length
                ? session.participants.filter((participant) => participant.status !== "canceled").map((participant) => participant.userId)
                : session.userId ? [session.userId] : [];
            await sendCompletionNotifications({
                session: { ...session, status: "completed" },
                learnerIds,
                teacherId: session.teacherId,
            });
        } catch (notificationError) {
            logger.error({ err: notificationError, sessionId: id }, "completion notifications failed");
        }

        res.json({ ok: true });
    } catch (e) {
        logger.error({ err: e }, "complete error");
        res.status(500).json({ error: "Failed to complete session" });
    }
});

// --------------------------------------------------------------------------
// POST /api/sessions/:id/cancel - Cancel session or participant seat
// --------------------------------------------------------------------------
router.post(
    "/sessions/:id/cancel",
    requireAuth,
    validateRequest({ params: SessionIdParamsSchema }),
    async (req, res) => {
    let idempotency = null;

    try {
        const id = Number(req.params.id);

        const sessionRow = await prisma.session.findUnique({
            where: { id },
            select: {
                id: true,
                title: true,
                type: true,
                status: true,
                startAt: true,
                endAt: true,
                userId: true,
                teacherId: true,
                trainingAdminId: true,
                joinUrl: true,
                participants: { select: { userId: true, status: true } },
            },
        });

        if (!sessionRow) {
            return res.status(404).json({ error: "Session not found" });
        }

        const viewerId = req.viewUserId;
        const isAdmin = req.user.role === "admin";
        const isTeacher =
            !!sessionRow.teacherId && sessionRow.teacherId === req.user.id;

        const participant = (sessionRow.participants || []).find(
            (p) => p.userId === viewerId && p.status !== "canceled"
        );
        const isLegacyOwner = sessionRow.userId === viewerId;
        const isLearner = !!participant || isLegacyOwner;

        if (!(isAdmin || isTeacher || isLearner)) {
            return res.status(403).json({ error: "Forbidden" });
        }

        // No-op for already-canceled sessions to prevent duplicate refunds.
        if (sessionRow.status === "canceled") {
            return res.json({
                ok: true,
                scope: "session",
                alreadyCanceled: true,
                refunded: false,
                refundResults: [],
            });
        }
        // Admins can cancel any session, finished ones included.
        if (sessionRow.status === "completed" && !isAdmin) {
            return res.status(409).json({
                code: SESSION_TERMINAL_ERROR_CODE,
                error: "Completed sessions cannot be canceled",
            });
        }
        if (sessionRow.type === "TRAINING" && !isAdmin && !isTeacher && sessionRow.participants.filter((p) => p.status !== "canceled").length <= 1) {
            return res.status(409).json({ error: "Ask an admin to cancel this training session" });
        }

        idempotency = await beginIdempotentRequest({
            actorId: req.user.id,
            scope: `sessions.cancel.${sessionRow.id}`,
            key: getIdempotencyKeyFromRequest(req),
            payload: {
                sessionId: sessionRow.id,
                actorId: req.user.id,
                viewerId,
                role: req.user.role,
                body: req.body || {},
            },
        });

        if (idempotency.state === "replay") {
            return res.status(idempotency.statusCode).json(idempotency.responseBody);
        }
        if (
            idempotency.state === "conflict" ||
            idempotency.state === "in_progress" ||
            idempotency.state === "error"
        ) {
            return res.status(idempotency.statusCode).json(idempotency.responseBody);
        }

        const startsAt = new Date(sessionRow.startAt);
        const twelveHoursMs = 12 * 60 * 60 * 1000;
        const refundableByLearner =
            startsAt.getTime() - Date.now() >= twelveHoursMs;

        // ─────────────────────────────────────────────
        // GROUP: learner cancels ONLY their seat
        // ─────────────────────────────────────────────
        if (["GROUP", "TRAINING"].includes(sessionRow.type) && isLearner && !isAdmin && !isTeacher) {
            const cancellation = await cancelBooking(sessionRow.id, {userId: viewerId, refund: refundableByLearner});
            const refunded = cancellation.refundResults.some(r => r.refunded);
            // Who cancelled and when, for the learner's profile (/admin/learners).
            if (!cancellation.alreadyCanceled) await audit(req.user.id, "session_cancel", "Session", sessionRow.id, { userId: viewerId, refunded });

            // ✅ Send cancellation notifications (in-app + email)
            try {
                await sendCancellationNotifications({
                    session: sessionRow,
                    learnerIds: [viewerId],
                    teacherId: sessionRow.type === "TRAINING" ? null : sessionRow.teacherId,
                    canceledBy: req.user.id,
                    scope: "participant",
                    refunded,
                });
            } catch (e) {
                logger.error(
                    { err: e, sessionId: sessionRow.id },
                    "cancellation notifications failed"
                );
            }

            const responseBody = {
                ok: true,
                scope: "participant",
                refunded,
            };
            if (idempotency?.state === "started") {
                await completeIdempotentRequest(idempotency.recordId, {
                    statusCode: 200,
                    responseBody,
                    resourceId: sessionRow.id,
                });
            }

            return res.json(responseBody);
        }

        // ─────────────────────────────────────────────
        // Otherwise: cancel the whole session
        // ─────────────────────────────────────────────
        const refundableWholeSession = startsAt.getTime() - Date.now() >= twelveHoursMs && sessionRow.status !== "completed";
        const cancellation = await cancelBooking(sessionRow.id, {refund: refundableWholeSession, force: isAdmin});
        const updated = cancellation.session;
        const refundResults = cancellation.refundResults;
        if (!cancellation.alreadyCanceled) await audit(req.user.id, "session_cancel", "Session", sessionRow.id, { refunded: refundResults.some(r => r.refunded) });

        // ✅ Determine recipients
        const learnerIds = [];
        if (sessionRow.type === "GROUP" || sessionRow.type === "TRAINING") {
            const active = (sessionRow.participants || [])
                .filter((p) => p.status !== "canceled")
                .map((p) => p.userId);
            learnerIds.push(...active);
        } else {
            const learnerId =
                sessionRow.userId ||
                (sessionRow.participants?.length
                    ? sessionRow.participants[0].userId
                    : null);
            if (learnerId) learnerIds.push(learnerId);
        }

        // ✅ Send cancellation notifications (in-app + email); not for a
        // session that already took place.
        try {
            if (sessionRow.status !== "completed") await sendCancellationNotifications({
                session: sessionRow,
                learnerIds,
                teacherId: sessionRow.teacherId,
                canceledBy: req.user.id,
                scope: "session",
                refunded: refundResults.some(r => r.refunded),
            });
        } catch (e) {
            logger.error(
                { err: e, sessionId: sessionRow.id },
                "cancellation notifications failed"
            );
        }

        const responseBody = {
            ok: true,
            scope: "session",
            refunded: refundResults.some(r => r.refunded),
            refundResults,
            session: updated,
        };
        if (idempotency?.state === "started") {
            await completeIdempotentRequest(idempotency.recordId, {
                statusCode: 200,
                responseBody,
                resourceId: sessionRow.id,
            });
        }

        return res.json(responseBody);
    } catch (e) {
        if (idempotency?.state === "started") {
            await abandonIdempotentRequest(idempotency.recordId);
        }
        logger.error({ err: e }, "Cancel failed");
        if (e?.code === SESSION_TERMINAL_ERROR_CODE) {
            return res.status(409).json({ code: e.code, error: e.message });
        }
        res.status(400).json({ error: "Failed to cancel session" });
    }
});

// --------------------------------------------------------------------------
// POST /api/sessions/:id/reschedule - Reschedule a session
// FIX: Check conflicts for ALL participants in GROUP sessions
// --------------------------------------------------------------------------
router.post(
    "/sessions/:id/reschedule",
    requireAuth,
    validateRequest({ params: SessionIdParamsSchema, body: RescheduleBodySchema }),
    async (req, res) => {
    try {
        const id = Number(req.params.id);
        const { startAt, endAt } = req.body;

        if (!startAt) return res.status(400).json({ error: "startAt is required" });

        const session = await prisma.session.findUnique({
            where: { id },
            select: {
                id: true,
                type: true,
                title: true,
                userId: true,
                teacherId: true,
                trainingAdminId: true,
                startAt: true,
                endAt: true,
                joinUrl: true,
                status: true,
                participants: { select: { userId: true, status: true } },
            },
        });

        if (!session) return res.status(404).json({ error: "Not found" });

        try {
            assertSessionCanBeRescheduled(session);
        } catch (e) {
            return res.status(409).json({ code: e.code, error: e.message });
        }

        const isOwner = session.userId === req.user.id;
        const isTeacher = session.teacherId === req.user.id;
        const isAdmin = req.user.role === "admin";
        if (!(isOwner || isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Forbidden" });
        }

        const newStart = new Date(startAt);
        const newEnd = endAt ? new Date(endAt) : null;

        // FIX: Check conflicts for ALL active participants in GROUP sessions
        if (session.type === "GROUP" || session.type === "TRAINING") {
            const activeParticipants = (session.participants || [])
                .filter((p) => p.status !== "canceled")
                .map((p) => p.userId);

            for (const participantId of activeParticipants) {
                const conflicts = await findSessionConflicts({
                    startAt: newStart,
                    endAt: newEnd,
                    userId: participantId,
                    teacherId: session.teacherId,
                    excludeId: id,
                });

                if (conflicts.length) {
                    return res.status(409).json({
                        error: "Time conflict",
                        conflictingUserId: participantId,
                        conflicts,
                    });
                }
            }
            if (session.type === "TRAINING" && session.trainingAdminId) {
                const conflicts = await findSessionConflicts({ startAt: newStart, endAt: newEnd, userId: session.trainingAdminId, excludeId: id });
                if (conflicts.length) return res.status(409).json({ error: "Admin trainer has a time conflict", conflicts });
            }
        } else {
            // ONE_ON_ONE: check legacy userId
            const conflicts = await findSessionConflicts({
                startAt: newStart,
                endAt: newEnd,
                userId: session.userId,
                teacherId: session.teacherId,
                excludeId: id,
            });

            if (conflicts.length) {
                return res.status(409).json({ error: "Time conflict", conflicts });
            }
        }

        const updated = await rescheduleScheduledSession(id, {
            startAt: newStart,
            endAt: newEnd,
        });

        try {
            const learnerIds = session.participants?.length
                ? session.participants.filter((p) => p.status !== "canceled").map((p) => p.userId)
                : session.userId ? [session.userId] : [];
            await sendSessionUpdatedNotifications({
                session: updated,
                previousStartAt: session.startAt,
                learnerIds,
                teacherId: session.teacherId,
            });
        } catch (notificationError) {
            logger.error({ err: notificationError, sessionId: id }, "reschedule notifications failed");
        }

        res.json({ ok: true, session: updated });
    } catch (e) {
        logger.error({ err: e }, "reschedule error");
        if (e?.code === SESSION_TERMINAL_ERROR_CODE) {
            return res.status(409).json({ code: e.code, error: e.message });
        }
        res.status(400).json({ error: "Failed to reschedule session" });
    }
});

export default router;
