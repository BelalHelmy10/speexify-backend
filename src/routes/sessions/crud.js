// src/routes/sessions/crud.js
// Session list and get single session endpoints

import { Router, prisma, requireAuth, logger } from "./_shared.js";
import { LESSON_MEETING, withLessonCall } from "../../lib/lessonCall.js";
import { lessonLinksFor } from "../../services/sessionActivity.js";
import { isSessionReviewAvailable } from "../../services/sessionReviewService.js";
import { CLASSROOM_LOBBY_STATUS, findLobbyEntry } from "../../services/classroomStateService.js";

const router = Router();
const SESSIONS_DEFAULT_LIMIT = 100;
const SESSIONS_MAX_LIMIT = 300;
const SESSIONS_MAX_OFFSET = 5000;

function parseBoundedInt(value, { fallback, min = 0, max = Number.MAX_SAFE_INTEGER }) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(parsed)));
}

function isClassroomLocked(session) {
    const state = session?.classroomState;
    return Boolean(
        state &&
        typeof state === "object" &&
        !Array.isArray(state) &&
        state.moderation?.locked
    );
}

// --------------------------------------------------------------------------
// GET /api/sessions - List sessions for current user (learner view)
// FIX: Include both participants AND legacy userId field
// --------------------------------------------------------------------------
router.get("/sessions", requireAuth, async (req, res) => {
    try {
        const userId = req.viewUserId;
        const take = parseBoundedInt(req.query.limit, {
            fallback: SESSIONS_DEFAULT_LIMIT,
            min: 1,
            max: SESSIONS_MAX_LIMIT,
        });
        const skip = parseBoundedInt(req.query.offset, {
            fallback: 0,
            min: 0,
            max: SESSIONS_MAX_OFFSET,
        });

        const sessions = await prisma.session.findMany({
            where: {
                // FIX: Check BOTH participant membership AND legacy userId
                OR: [{ participants: { some: { userId } } }, { userId }],
            },
            include: {
                meeting: LESSON_MEETING,
                teacher: { select: { id: true, name: true, email: true } },
                trainingAdmin: { select: { id: true, name: true, email: true } },
                user: { select: { id: true, name: true, email: true } }, // Legacy learner
                participants: {
                    select: {
                        userId: true,
                        status: true,
                        user: { select: { id: true, name: true, email: true, role: true } },
                    },
                },
            },
            orderBy: [{ startAt: "asc" }, { id: "asc" }],
            take,
            skip,
        });

        // This endpoint is the learner session list. Keep coach working notes
        // private even though Prisma returns scalar fields by default.
        res.json(
            sessions.map(({ teacherNotes: _privateNotes, ...safeSession }) => withLessonCall(safeSession))
        );
    } catch (err) {
        logger.error({ err }, "GET /sessions failed");
        res.status(500).json({ error: "Failed to load sessions" });
    }
});

// --------------------------------------------------------------------------
// GET /api/sessions/:id - Get single session details
// --------------------------------------------------------------------------
router.get("/sessions/:id", requireAuth, async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!id || Number.isNaN(id)) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await prisma.session.findUnique({
            where: { id },
            include: {
                user: { select: { id: true, name: true, email: true } }, // Legacy 1:1 learner
                teacher: { select: { id: true, name: true, email: true } },
                trainingAdmin: { select: { id: true, name: true, email: true } },
                participants: {
                    select: {
                        userId: true,
                        status: true,
                        attendedAt: true,
                        user: { select: { id: true, name: true, email: true, role: true } },
                    },
                },
                feedback: true, // FIX: Use correct relation name
                meeting: LESSON_MEETING,
            },
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        const viewerId = req.viewUserId;
        const isParticipant = session.participants.some(
            (p) => p.userId === viewerId && p.status !== "canceled"
        );

        // Permission: learner participant OR legacy owner OR teacher OR admin
        const isLearner = isParticipant || session.userId === viewerId;
        // Show the viewed teacher's classroom role during admin impersonation.
        const isTeacher = session.teacherId === viewerId;
        const isAdmin = req.user.role === "admin";

        if (!(isLearner || isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Forbidden" });
        }

        // A lock stops late joins; learners already let in can reload the page.
        if (
            req.query.classroomJoin === "1" &&
            isClassroomLocked(session) &&
            isLearner &&
            !isSessionReviewAvailable(session) &&
            !(isTeacher || isAdmin) &&
            (await findLobbyEntry(prisma, session.id, viewerId))?.status !== CLASSROOM_LOBBY_STATUS.ADMITTED
        ) {
            return res.status(423).json({
                error: "This classroom is locked. Ask the teacher to let you in.",
                code: "CLASSROOM_LOCKED",
            });
        }

        // Build teacher feedback from either new relation or legacy fields
        const feedbackFromRelation = session.feedback;
        const hasLegacyFeedback =
            !!session.teacherFeedbackMessageToLearner ||
            !!session.teacherFeedbackComments ||
            !!session.teacherFeedbackFutureSteps;

        const teacherFeedback = feedbackFromRelation
            ? {
                messageToLearner: feedbackFromRelation.messageToLearner || "",
                commentsOnSession: feedbackFromRelation.commentsOnSession || "",
                futureSteps: feedbackFromRelation.futureSteps || "",
            }
            : hasLegacyFeedback
                ? {
                    messageToLearner: session.teacherFeedbackMessageToLearner || "",
                    commentsOnSession: session.teacherFeedbackComments || "",
                    futureSteps: session.teacherFeedbackFutureSteps || "",
                }
                : null;

        // Calculate participant info
        const activeParticipants = (session.participants || []).filter(
            (p) => p.status !== "canceled"
        );

        const shaped = {
            ...withLessonCall(session),
            isLearner,
            isTeacher,
            isAdmin,
            reviewAvailable: isSessionReviewAvailable(session),
            teacherFeedback,
            participantCount: activeParticipants.length,
            // For GROUP sessions, list all learners
            learners:
                session.type === "GROUP" || session.type === "TRAINING"
                    ? activeParticipants.map((p) => ({
                        ...p.user,
                        status: p.status,
                        attendedAt: p.attendedAt,
                    }))
                    : session.user
                        ? [{ ...session.user, status: "booked" }]
                        : [],
        };

        // For the coach to send the learner, by WhatsApp for example.
        if (isTeacher && session.type === "ONE_ON_ONE") {
            shaped.learnerLink = lessonLinksFor(session, [session.user])[0]?.url || null;
        }

        // Remove redundant fields from response
        delete shaped.teacherFeedbackMessageToLearner;
        delete shaped.teacherFeedbackComments;
        delete shaped.teacherFeedbackFutureSteps;
        if (isLearner && !isTeacher && !isAdmin) {
            delete shaped.teacherNotes;
            // Plan B: learners get the Meet link, not why or by whom.
            delete shaped.backupMeetingNote;
            delete shaped.backupMeetingReason;
            delete shaped.backupMeetingById;
        }

        return res.json({ session: shaped });
    } catch (err) {
        logger.error({ err }, "GET /sessions/:id failed");
        return res.status(500).json({ error: "Failed to load session" });
    }
});

export default router;
