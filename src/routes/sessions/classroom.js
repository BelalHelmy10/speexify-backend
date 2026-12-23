import { mediaDetails } from "../../observability/classroomMedia.js";
// src/routes/sessions/classroom.js
// Classroom experience endpoints: notes, resources, learner feedback, summary

import { Router, prisma, requireAuth, logger } from "./_shared.js";
import { consumeRateLimit } from "../../services/rateLimitService.js";
import { revokeVideoAccess } from "../../services/videoAccessRevocation.js";
import { recordClassroomSignal } from "../../services/classroomMonitorService.js";
import { recordAppSessionActivity } from "../../services/appSessionActivity.js";
import {
    parseSessionResources,
    sanitizeReviewResourceSnapshot,
} from "../../services/sessionReviewService.js";
import {
    CLASSROOM_LOBBY_STATUS,
    admitAllWaitingLobbyEntries,
    decideLobbyEntry,
    findLobbyEntry,
    getWaitingLobbyPosition,
    isClassroomLobbyEnabled,
    isLearnerLobbyBlocked,
    listWaitingLobbyEntries,
    recordDirectAdmission,
    requestLobbyAdmission,
    toWaitingLearner,
    updateClassroomStateAtomic,
} from "../../services/classroomStateService.js";

const router = Router();

const CLASSROOM_FOCUS_MODES = new Set(["video", "balanced", "content"]);
const MIN_SPLIT_PERCENT = 12;
const MAX_SPLIT_PERCENT = 88;
const MAX_CHAT_MESSAGE_LENGTH = 4000;
const CHAT_MESSAGES_DEFAULT_LIMIT = 100;
const CHAT_MESSAGES_MAX_LIMIT = 200;
const CHAT_RATE_LIMIT_MAX = 5;       // max messages per window
const CHAT_RATE_LIMIT_WINDOW_MS = 10000; // 10-second window

function parseSessionIdParam(raw) {
    const sessionId = Number(raw);
    if (!sessionId || Number.isNaN(sessionId)) return null;
    return sessionId;
}

function clampNumber(value, min, max) {
    const num = Number(value);
    if (!Number.isFinite(num)) return null;
    return Math.min(max, Math.max(min, num));
}

function safeString(value, maxLength = 300) {
    if (value === null) return null;
    if (value === undefined) return undefined;
    const text = String(value).trim();
    if (!text) return null;
    return text.slice(0, maxLength);
}

function getStoredClassroomState(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return value;
}

function getClassroomAccess(req, session) {
    const viewerId = Number(req.viewUserId);
    const isParticipant = (session.participants || []).some(
        (p) => p.userId === viewerId && p.status !== "canceled"
    );
    const isLearner = isParticipant || session.userId === viewerId;
    const isTeacher = session.teacherId === viewerId;
    const isAdmin = req.user?.role === "admin";

    return { isLearner, isTeacher, isAdmin };
}

function isActiveSessionLearner(session, userId) {
    return session.userId === userId || (session.participants || []).some(
        (participant) => participant.userId === userId && participant.status !== "canceled"
    );
}

function sanitizeLayoutPatch(layout) {
    if (!layout || typeof layout !== "object" || Array.isArray(layout)) return null;

    const next = {};
    if (layout.focusMode !== undefined) {
        const focusMode = safeString(layout.focusMode, 30);
        if (CLASSROOM_FOCUS_MODES.has(focusMode)) next.focusMode = focusMode;
    }
    if (layout.customSplit !== undefined) {
        next.customSplit =
            layout.customSplit === null
                ? null
                : clampNumber(layout.customSplit, MIN_SPLIT_PERCENT, MAX_SPLIT_PERCENT);
    }
    if (layout.teacherAllowsFollowing !== undefined) {
        next.teacherAllowsFollowing = Boolean(layout.teacherAllowsFollowing);
    }

    return Object.keys(next).length ? next : null;
}

function sanitizeScrollPatch(scroll) {
    if (!scroll || typeof scroll !== "object" || Array.isArray(scroll)) return null;
    const scrollNorm = clampNumber(scroll.scrollNorm, 0, 1);
    if (scrollNorm === null) return null;

    return {
        resourceId: safeString(scroll.resourceId, 300) ?? null,
        scrollNorm,
        updatedAt: new Date().toISOString(),
    };
}

function sanitizePdfScrollPatch(scroll) {
    if (!scroll || typeof scroll !== "object" || Array.isArray(scroll)) return null;
    const scrollNorm = clampNumber(scroll.scrollNorm, 0, 1);
    if (scrollNorm === null) return null;
    const region = scroll.view?.region;
    let view;
    if (region && ["x", "y", "width", "height"].every(key => Number.isFinite(region[key])) &&
        region.width > 0 && region.height > 0) {
        const width = Math.min(1, Math.max(0.001, region.width));
        const height = Math.min(1, Math.max(0.001, region.height));
        view = { page: Math.max(1, Math.floor(Number(scroll.page) || 1)),
            manual: scroll.view.manual === true,
            region: {x: Math.min(1-width, Math.max(0, region.x)),
                y: Math.min(1-height, Math.max(0, region.y)), width, height} };
    }

    return {
        resourceId: safeString(scroll.resourceId, 300) ?? null,
        page: Math.max(1, Math.floor(Number(scroll.page) || 1)),
        scrollNorm,
        ...(view ? {view} : {}),
        updatedAt: new Date().toISOString(),
    };
}

function sanitizeAudioPatch(audio) {
    if (!audio || typeof audio !== "object" || Array.isArray(audio)) return null;

    const time = clampNumber(audio.time, 0, 24 * 60 * 60);
    const trackIndex = Math.max(0, Math.floor(Number(audio.trackIndex) || 0));
    const seq = Math.max(0, Math.floor(Number(audio.seq) || 0));
    const sentAt = Number(audio.sentAt);

    return {
        resourceId: safeString(audio.resourceId, 300) ?? null,
        seq,
        sentAt: Number.isFinite(sentAt) ? sentAt : Date.now(),
        trackIndex,
        time: time === null ? 0 : time,
        playing: Boolean(audio.playing),
        updatedAt: new Date().toISOString(),
    };
}

function sanitizeModerationPatch(moderation) {
    if (!moderation || typeof moderation !== "object" || Array.isArray(moderation)) return null;

    const next = {};
    if (moderation.locked !== undefined) {
        next.locked = Boolean(moderation.locked);
    }
    if (moderation.lobbyEnabled !== undefined) {
        next.lobbyEnabled = Boolean(moderation.lobbyEnabled);
    }
    if (moderation.learnerScreenShare !== undefined) {
        next.learnerScreenShare = Boolean(moderation.learnerScreenShare);
    }

    if (!Object.keys(next).length) return null;

    return {
        ...next,
        updatedAt: new Date().toISOString(),
    };
}

function sanitizeClassroomClientErrorReport(input) {
    const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const location =
        source.location && typeof source.location === "object" && !Array.isArray(source.location)
            ? {
                href: safeString(source.location.href, 1000),
                pathname: safeString(source.location.pathname, 500),
            }
            : null;

    return {
        name: safeString(source.name, 200) || "Error",
        message: safeString(source.message, 2000) || "Unknown classroom client error",
        stack: safeString(source.stack, 12000),
        componentStack: safeString(source.componentStack, 12000),
        userAgent: safeString(source.userAgent, 1000),
        location,
        reportedAt: new Date().toISOString(),
    };
}

const CLASSROOM_CLIENT_EVENT_NAMES = new Set([
    "join_requested",
    "access_granted",
    "iframe_start",
    "first_audio",
    "first_video",
    "media_sample",
    "prejoin_media_failed",
    "jitsi_initializing",
    "join_delayed",
    "conference_joined",
    "connection_failed",
    "camera_error",
    "microphone_error",
    "presence_heartbeat",
    "conference_left",
    "camera_recovered",
    "microphone_recovered",
    "start_unmuted",
    // Interruptions the call recovers from by itself. They are logged to
    // measure how often and for how long, and are not failures.
    "media_path_failed",
    "media_interrupted",
    "media_restored",
    "call_rejoining",
    // The website's ready check, before the call: camera, microphone and
    // connection are tested, and problems are reported with their cause.
    "ready_check_opened",
    "ready_check_heartbeat",
    "ready_check_join",
]);

function sanitizeClassroomClientEvent(input) {
    const source = input && typeof input === "object" && !Array.isArray(input) ? input : {};
    const rawDetails = source.details && typeof source.details === "object" && !Array.isArray(source.details)
        ? source.details
        : {};
    const viewport = source.viewport && typeof source.viewport === "object" && !Array.isArray(source.viewport)
        ? source.viewport
        : {};
    const event = safeString(source.event, 80);
    // Quality reports never need free-form error strings or user agents.
    if (["access_granted", "iframe_start", "first_audio", "first_video", "media_sample"].includes(event)) {
        return { event, details: mediaDetails(rawDetails), receivedAt: new Date().toISOString() };
    }

    return {
        event: CLASSROOM_CLIENT_EVENT_NAMES.has(event) ? event : "unknown",
        details: {
            ...mediaDetails(rawDetails),
            reason: safeString(rawDetails.reason, 120),
            name: safeString(rawDetails.name, 160),
            type: safeString(rawDetails.type, 160),
            message: safeString(rawDetails.message, 1000),
            elapsedMs: Number.isFinite(Number(rawDetails.elapsedMs))
                ? Math.max(0, Math.min(300000, Math.round(Number(rawDetails.elapsedMs))))
                : null,
            retryAttempt: Number.isFinite(Number(rawDetails.retryAttempt))
                ? Math.max(0, Math.min(20, Math.round(Number(rawDetails.retryAttempt))))
                : null,
            audioMuted: typeof rawDetails.audioMuted === "boolean" ? rawDetails.audioMuted : null,
            videoMuted: typeof rawDetails.videoMuted === "boolean" ? rawDetails.videoMuted : null,
            networkState: safeString(rawDetails.networkState, 40),
            // Jitsi endpoint id: links this classroom user to the video
            // quality collector's per-participant summaries (endpointId).
            participantId: /^[A-Za-z0-9-]{1,64}$/.test(String(rawDetails.participantId || ""))
                ? String(rawDetails.participantId)
                : null,
            networkReachable: typeof rawDetails.networkReachable === "boolean"
                ? rawDetails.networkReachable
                : null,
            // Browser and device, e.g. "Chrome · Android".
            device: safeString(rawDetails.device, 60),
            stage: safeString(rawDetails.stage, 20),
        },
        userAgent: safeString(source.userAgent, 1000),
        viewport: {
            width: Number.isFinite(Number(viewport.width)) ? Math.max(0, Math.min(10000, Math.round(Number(viewport.width)))) : null,
            height: Number.isFinite(Number(viewport.height)) ? Math.max(0, Math.min(10000, Math.round(Number(viewport.height)))) : null,
            devicePixelRatio: Number.isFinite(Number(viewport.devicePixelRatio))
                ? Math.max(0, Math.min(10, Number(viewport.devicePixelRatio)))
                : null,
        },
        online: typeof source.online === "boolean" ? source.online : null,
        visibility: safeString(source.visibility, 40),
        occurredAt: safeString(source.occurredAt, 80),
        receivedAt: new Date().toISOString(),
    };
}

function sanitizeClassroomStatePatch(input) {
    const source =
        input?.state && typeof input.state === "object" && !Array.isArray(input.state)
            ? input.state
            : input || {};
    const patch = {};

    if (source.resourceId !== undefined) {
        patch.resourceId = safeString(source.resourceId, 300);
    }

    const layout = sanitizeLayoutPatch(source.layout);
    if (layout) patch.layout = layout;

    const contentScroll = sanitizeScrollPatch(source.contentScroll);
    if (contentScroll) patch.contentScroll = contentScroll;

    const pdfScroll = sanitizePdfScrollPatch(source.pdfScroll);
    if (pdfScroll) patch.pdfScroll = pdfScroll;

    const audio = sanitizeAudioPatch(source.audio);
    if (audio) patch.audio = audio;

    const moderation = sanitizeModerationPatch(source.moderation);
    if (moderation) patch.moderation = moderation;

    return patch;
}

function mergeClassroomState(existingState, patch) {
    const existing = getStoredClassroomState(existingState);
    const nowIso = new Date().toISOString();

    const next = {
        ...existing,
        version: 1,
        updatedAt: nowIso,
    };

    if (patch.resourceId !== undefined) next.resourceId = patch.resourceId;
    if (patch.layout) {
        next.layout = {
            ...(existing.layout && typeof existing.layout === "object"
                ? existing.layout
                : {}),
            ...patch.layout,
            updatedAt: nowIso,
        };
    }
    if (patch.contentScroll) next.contentScroll = patch.contentScroll;
    if (patch.pdfScroll) next.pdfScroll = patch.pdfScroll;
    if (patch.audio) next.audio = patch.audio;
    if (patch.moderation) {
        next.moderation = {
            ...(existing.moderation && typeof existing.moderation === "object"
                ? existing.moderation
                : {}),
            ...patch.moderation,
        };
    }
    return next;
}

const MAX_ANNOTATION_BYTES = 1024 * 1024;

function sanitizeAnnotationSnapshot(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;

    const snapshot = {};
    for (const key of ["strokes", "stickyNotes", "textBoxes", "masks", "lines", "boxes"]) {
        if (Array.isArray(value[key])) snapshot[key] = value[key].slice(0, 5000);
    }
    if (typeof value.canvasData === "string" && value.canvasData.length <= MAX_ANNOTATION_BYTES) {
        snapshot.canvasData = value.canvasData;
    }

    if (!Object.keys(snapshot).length) return null;
    try {
        if (Buffer.byteLength(JSON.stringify(snapshot), "utf8") > MAX_ANNOTATION_BYTES) return null;
    } catch {
        return null;
    }
    return snapshot;
}

function sanitizeChatBody(value) {
    if (typeof value !== "string") return "";
    return value.trim().slice(0, MAX_CHAT_MESSAGE_LENGTH);
}

function parseChatLimit(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return CHAT_MESSAGES_DEFAULT_LIMIT;
    return Math.min(CHAT_MESSAGES_MAX_LIMIT, Math.max(1, Math.floor(num)));
}

function parseBeforeCursor(value) {
    if (!value) return null;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function getChatSenderRole(access, userRole) {
    if (access.isTeacher) return "teacher";
    if (access.isAdmin && !access.isLearner) return "admin";
    if (String(userRole || "").toLowerCase() === "teacher") return "teacher";
    return "learner";
}

function getDisplayName(user) {
    return user?.name || user?.email?.split("@")[0] || null;
}

function shapeClassroomMessage(row, access, viewerId) {
    const isDeleted = !!row.deletedAt;
    const isMine = row.senderId != null && Number(row.senderId) === Number(viewerId);
    const canDelete = !isDeleted && (isMine || access.isTeacher || access.isAdmin);
    const visibility = row.visibility === "direct" ? "direct" : "public";

    return {
        id: row.id,
        type: "message",
        visibility,
        role: row.senderRole || "learner",
        name: row.senderName || "Participant",
        text: isDeleted ? "" : row.body,
        at: row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt,
        updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : row.updatedAt,
        senderId: row.senderId,
        isMine,
        isDeleted,
        deletedAt: row.deletedAt ? (row.deletedAt instanceof Date ? row.deletedAt.toISOString() : row.deletedAt) : null,
        canDelete,
        recipientId: row.recipientId ?? null,
        deliveryStatus: "sent",
    };
}

function getVisibleChatWhere(sessionId, viewerId, before = null) {
    const directVisibility = Number.isFinite(viewerId)
        ? {
            OR: [
                { visibility: "public" },
                { visibility: "direct", senderId: viewerId },
                { visibility: "direct", recipientId: viewerId },
            ],
        }
        : { visibility: "public" };

    return {
        sessionId,
        ...directVisibility,
        ...(before ? { createdAt: { lt: before } } : {}),
    };
}

function formatTranscriptLine(row) {
    const at = row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt;
    const name = row.senderName || "Participant";
    const role = row.senderRole ? ` (${row.senderRole})` : "";
    const scope = row.visibility === "direct" ? " · Private" : "";
    const body = row.deletedAt ? "[deleted message]" : row.body;
    return `[${at}]${scope} ${name}${role}: ${body}`;
}

async function findClassroomSession(sessionId) {
    return prisma.session.findUnique({
        where: { id: sessionId },
        select: {
            id: true,
            userId: true,
            teacherId: true,
            classroomState: true,
            classroomStateVersion: true,
            participants: {
                select: {
                    userId: true,
                    status: true,
                },
            },
        },
    });
}

async function requireClassroomAccess(req, res, sessionId) {
    const session = await findClassroomSession(sessionId);
    if (!session) {
        res.status(404).json({ error: "Session not found" });
        return null;
    }

    const access = getClassroomAccess(req, session);
    if (!(access.isLearner || access.isTeacher || access.isAdmin)) {
        res.status(403).json({ error: "Forbidden" });
        return null;
    }

    return { session, access };
}

// Like requireClassroomAccess, but a learner still in the waiting room, or
// one the teacher removed, is refused: the same rule the classroom socket
// and the video apply.
async function requireAdmittedClassroomAccess(req, res, sessionId) {
    const context = await requireClassroomAccess(req, res, sessionId);
    if (!context) return null;
    const { access, session } = context;
    if (access.isLearner && !access.isTeacher && !access.isAdmin) {
        const state = getStoredClassroomState(session.classroomState);
        const lobbyEnabled = isClassroomLobbyEnabled(state);
        const entry = await findLobbyEntry(prisma, sessionId, Number(req.viewUserId || req.user?.id));
        if (isLearnerLobbyBlocked({ lobbyEnabled, status: entry?.status })) {
            res.status(403).json({ error: "Waiting for classroom admission", code: "classroom_admission_required" });
            return null;
        }
    }
    return context;
}

// --------------------------------------------------------------------------
// GET /api/sessions/:id/classroom-state - Restore persisted live classroom state
// --------------------------------------------------------------------------
router.get("/sessions/:id/classroom-state", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await findClassroomSession(sessionId);
        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        const { isLearner, isTeacher, isAdmin } = getClassroomAccess(req, session);
        if (!(isLearner || isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Forbidden" });
        }

        return res.json({
            state: getStoredClassroomState(session.classroomState),
            version: session.classroomStateVersion || 0,
        });
    } catch (err) {
        logger.error({ err }, "GET /sessions/:id/classroom-state failed");
        return res.status(500).json({ error: "Failed to load classroom state" });
    }
});

// --------------------------------------------------------------------------
// PATCH /api/sessions/:id/classroom-state - Persist teacher-controlled live state
// --------------------------------------------------------------------------
router.patch("/sessions/:id/classroom-state", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await findClassroomSession(sessionId);
        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        const { isTeacher, isAdmin } = getClassroomAccess(req, session);
        if (!(isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Only the teacher can update classroom state" });
        }

        const patch = sanitizeClassroomStatePatch(req.body || {});
        if (!Object.keys(patch).length) {
            return res.status(400).json({ error: "No valid classroom state fields provided" });
        }

        const updated = await updateClassroomStateAtomic({
            prismaClient: prisma,
            sessionId,
            buildNextState: (currentState) => mergeClassroomState(currentState, patch),
        });

        if (!updated) {
            return res.status(404).json({ error: "Session not found" });
        }

        return res.json({
            ok: true,
            state: getStoredClassroomState(updated.state),
            version: updated.version,
        });
    } catch (err) {
        logger.error({ err }, "PATCH /sessions/:id/classroom-state failed");
        if (err?.code === "CLASSROOM_STATE_CONTENTION") {
            res.set("Retry-After", "1");
            return res.status(503).json({
                error: "Classroom state is busy. Please retry.",
                code: err.code,
            });
        }
        return res.status(500).json({ error: "Failed to save classroom state" });
    }
});

// --------------------------------------------------------------------------
// GET /api/sessions/:id/annotations - Restore session-scoped annotations
// --------------------------------------------------------------------------
router.get("/sessions/:id/annotations", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        const resourceId = safeString(req.query.resourceId, 300);
        if (!sessionId || !resourceId) {
            return res.status(400).json({ error: "Valid sessionId and resourceId are required" });
        }

        const context = await requireClassroomAccess(req, res, sessionId);
        if (!context) return null;

        const viewerId = Number(req.viewUserId || req.user?.id);
        const state = getStoredClassroomState(context.session.classroomState);
        const lobbyEnabled = isClassroomLobbyEnabled(state);
        const lobbyEntry = await findLobbyEntry(prisma, sessionId, viewerId);
        if (
            context.access.isLearner && !context.access.isTeacher && !context.access.isAdmin &&
            isLearnerLobbyBlocked({ lobbyEnabled, status: lobbyEntry?.status })
        ) {
            return res.status(403).json({ error: "Waiting for classroom admission" });
        }
        const ownerIds = [viewerId];
        if (context.session.teacherId && !ownerIds.includes(context.session.teacherId)) {
            ownerIds.push(context.session.teacherId);
        }

        const annotations = await prisma.classroomAnnotation.findMany({
            where: { sessionId, resourceId, userId: { in: ownerIds } },
            orderBy: { updatedAt: "desc" },
        });

        return res.json({
            ok: true,
            annotations: annotations.map((annotation) => ({
                userId: annotation.userId,
                resourceId: annotation.resourceId,
                payload: annotation.payload,
                version: annotation.version,
                updatedAt: annotation.updatedAt,
            })),
        });
    } catch (err) {
        logger.error({ err }, "GET /sessions/:id/annotations failed");
        return res.status(500).json({ error: "Failed to load annotations" });
    }
});

// --------------------------------------------------------------------------
// PUT /api/sessions/:id/annotations - Save the caller's annotation snapshot
// --------------------------------------------------------------------------
router.put("/sessions/:id/annotations", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        const resourceId = safeString(req.body?.resourceId, 300);
        const payload = sanitizeAnnotationSnapshot(req.body?.payload);
        // Same viewer the GET route reads for, so drawings made while an admin
        // views as a learner are still there after a reload.
        const ownerId = Number(req.viewUserId || req.user?.id);
        if (!sessionId || !resourceId || !payload || !Number.isSafeInteger(ownerId) || ownerId <= 0) {
            return res.status(400).json({ error: "Valid resourceId and annotation payload are required" });
        }

        const context = await requireClassroomAccess(req, res, sessionId);
        if (!context) return null;

        const state = getStoredClassroomState(context.session.classroomState);
        const lobbyEnabled = isClassroomLobbyEnabled(state);
        const lobbyViewerId = Number(req.viewUserId || req.user?.id);
        const lobbyEntry = await findLobbyEntry(prisma, sessionId, lobbyViewerId);
        if (
            context.access.isLearner && !context.access.isTeacher && !context.access.isAdmin &&
            isLearnerLobbyBlocked({ lobbyEnabled, status: lobbyEntry?.status })
        ) {
            return res.status(403).json({ error: "Waiting for classroom admission" });
        }

        const updated = await prisma.classroomAnnotation.upsert({
            where: {
                sessionId_userId_resourceId: { sessionId, userId: ownerId, resourceId },
            },
            create: { sessionId, userId: ownerId, resourceId, payload },
            update: { payload, version: { increment: 1 } },
            select: { userId: true, resourceId: true, payload: true, version: true, updatedAt: true },
        });

        return res.json({ ok: true, annotation: updated });
    } catch (err) {
        logger.error({ err }, "PUT /sessions/:id/annotations failed");
        return res.status(500).json({ error: "Failed to save annotations" });
    }
});

// --------------------------------------------------------------------------
// POST /api/sessions/:id/classroom-error - Report client-side classroom errors
// --------------------------------------------------------------------------
router.post("/sessions/:id/classroom-error", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await findClassroomSession(sessionId);
        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        const { isLearner, isTeacher, isAdmin } = getClassroomAccess(req, session);
        if (!(isLearner || isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Forbidden" });
        }

        const report = sanitizeClassroomClientErrorReport(req.body || {});
        logger.error(
            {
                sessionId,
                userId: req.user?.id,
                viewUserId: req.viewUserId,
                report,
            },
            "Classroom client render error reported"
        );

        return res.json({ ok: true });
    } catch (err) {
        logger.error({ err }, "POST /sessions/:id/classroom-error failed");
        return res.status(500).json({ error: "Failed to report classroom error" });
    }
});

// --------------------------------------------------------------------------
// POST /api/sessions/:id/classroom-event - Trace the real client join path
// --------------------------------------------------------------------------
router.post("/sessions/:id/classroom-event", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await findClassroomSession(sessionId);
        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        const { isLearner, isTeacher, isAdmin } = getClassroomAccess(req, session);
        if (!(isLearner || isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Forbidden" });
        }

        const report = sanitizeClassroomClientEvent(req.body || {});
        // A staff impersonation must not appear as the learner's presence.
        if (req.user?.role !== "admin" && Number(req.viewUserId) === Number(req.user?.id)) {
            try {
                await recordClassroomSignal(prisma, {
                    sessionId, userId: req.user.id,
                    clientId: req.body?.clientId,
                    sequence: req.body?.sequence,
                    event: report.event,
                    reason: report.details.reason,
                    cause: report.details.reason,
                    device: report.details.device,
                });
            } catch (err) {
                // Monitoring must never interrupt a lesson.
                logger.error({ err, sessionId }, "Failed to save classroom monitor signal");
            }
            // The app's joins and leaves, beside the website's join clicks.
            try {
                await recordAppSessionActivity(prisma, {
                    sessionId, userId: req.user.id,
                    clientId: req.body?.clientId,
                    sequence: req.body?.sequence,
                    event: report.event,
                });
            } catch (err) {
                logger.error({ err, sessionId }, "Failed to record app session activity");
            }
        }
        const logContext = {
            sessionId,
            userId: req.user?.id,
            viewUserId: req.viewUserId,
            report,
        };

        if (report.event === "presence_heartbeat" || report.event === "ready_check_heartbeat") {
            return res.json({ ok: true });
        } else if (["connection_failed", "join_delayed", "prejoin_media_failed", "camera_error", "microphone_error"].includes(report.event)) {
            logger.warn(logContext, "Classroom client connection event");
        } else {
            logger.info(logContext, "Classroom client connection event");
        }

        return res.json({ ok: true });
    } catch (err) {
        logger.error({ err }, "POST /sessions/:id/classroom-event failed");
        return res.status(500).json({ error: "Failed to report classroom event" });
    }
});

// --------------------------------------------------------------------------
// GET /api/sessions/:id/chat/messages - Load persisted classroom chat transcript
// --------------------------------------------------------------------------
router.get("/sessions/:id/chat/messages", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const context = await requireAdmittedClassroomAccess(req, res, sessionId);
        if (!context) return null;

        const limit = parseChatLimit(req.query.limit);
        const before = parseBeforeCursor(req.query.before);
        const viewerId = Number(req.viewUserId || req.user?.id);
        const where = getVisibleChatWhere(sessionId, viewerId, before);

        const rows = await prisma.classroomMessage.findMany({
            where,
            orderBy: { createdAt: "desc" },
            take: limit + 1,
        });

        const hasMore = rows.length > limit;
        const pageRows = rows.slice(0, limit).reverse();
        return res.json({
            ok: true,
            messages: pageRows.map((row) =>
                shapeClassroomMessage(row, context.access, viewerId)
            ),
            hasMore,
            nextBefore: hasMore ? rows[limit - 1]?.createdAt?.toISOString?.() : null,
        });
    } catch (err) {
        logger.error({ err }, "GET /sessions/:id/chat/messages failed");
        return res.status(500).json({ error: "Failed to load chat messages" });
    }
});

// --------------------------------------------------------------------------
// POST /api/sessions/:id/chat/messages - Persist a classroom chat message
// --------------------------------------------------------------------------
router.post("/sessions/:id/chat/messages", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const context = await requireAdmittedClassroomAccess(req, res, sessionId);
        if (!context) return null;

        // Rate-limit: max 5 messages per 10 seconds per user per session
        const rateLimitUserId = Number(req.viewUserId || req.user?.id);
        if (Number.isFinite(rateLimitUserId)) {
            const rateLimit = await consumeRateLimit({
                key: `classroom-chat:${sessionId}:${rateLimitUserId}`,
                limit: CHAT_RATE_LIMIT_MAX,
                windowMs: CHAT_RATE_LIMIT_WINDOW_MS,
            });
            if (rateLimit.unavailable) {
                return res.status(503).json({
                    error: "Chat rate limiting is temporarily unavailable. Please try again shortly.",
                });
            }
            if (!rateLimit.allowed) {
                return res.status(429).json({
                    error: "Too many messages. Please wait a moment before sending again.",
                });
            }
        }

        const rawBody = typeof req.body?.text === "string" ? req.body.text : req.body?.body;
        const body = sanitizeChatBody(rawBody);
        if (!body) {
            return res.status(400).json({ error: "Message cannot be empty" });
        }

        if (String(rawBody || "").trim().length > MAX_CHAT_MESSAGE_LENGTH) {
            return res.status(400).json({
                error: `Message must be ${MAX_CHAT_MESSAGE_LENGTH} characters or less`,
            });
        }

        const senderId = Number(req.viewUserId || req.user?.id);
        const rawRecipientId = req.body?.recipientId;
        const recipientId =
            rawRecipientId === undefined || rawRecipientId === null || rawRecipientId === ""
                ? null
                : Number(rawRecipientId);

        if (
            recipientId !== null &&
            (!Number.isSafeInteger(recipientId) || recipientId <= 0 || recipientId === senderId)
        ) {
            return res.status(400).json({ error: "Choose a valid private message recipient" });
        }

        if (recipientId !== null) {
            const learnerIds = new Set(
                [context.session.userId, ...(context.session.participants || [])
                    .filter((participant) => participant.status !== "canceled")
                    .map((participant) => participant.userId)]
                    .filter((id) => Number.isSafeInteger(Number(id)))
                    .map((id) => Number(id))
            );
            const teacherId = Number(context.session.teacherId);
            const senderIsTeacher = context.access.isTeacher && senderId === teacherId;
            const senderIsLearner = context.access.isLearner && learnerIds.has(senderId);
            const allowed = senderIsTeacher
                ? learnerIds.has(recipientId)
                : senderIsLearner && recipientId === teacherId;

            if (!allowed) {
                return res.status(403).json({
                    error: "Private messages can only be sent between a learner and the teacher",
                });
            }
        }

        const sender = Number.isFinite(senderId)
            ? await prisma.user.findUnique({
                where: { id: senderId },
                select: {
                    id: true,
                    name: true,
                    email: true,
                    role: true,
                },
            })
            : null;

        const row = await prisma.classroomMessage.create({
            data: {
                sessionId,
                senderId: sender?.id || null,
                senderRole: getChatSenderRole(context.access, sender?.role || req.user?.role),
                senderName: getDisplayName(sender) || getDisplayName(req.user) || null,
                body,
                visibility: recipientId === null ? "public" : "direct",
                recipientId,
            },
        });

        return res.status(201).json({
            ok: true,
            message: shapeClassroomMessage(row, context.access, senderId),
        });
    } catch (err) {
        logger.error({ err }, "POST /sessions/:id/chat/messages failed");
        return res.status(500).json({ error: "Failed to send chat message" });
    }
});

// --------------------------------------------------------------------------
// DELETE /api/sessions/:id/chat/messages/:messageId - Soft-delete a message
// --------------------------------------------------------------------------
router.delete("/sessions/:id/chat/messages/:messageId", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const context = await requireAdmittedClassroomAccess(req, res, sessionId);
        if (!context) return null;

        const existing = await prisma.classroomMessage.findFirst({
            where: {
                id: String(req.params.messageId || ""),
                sessionId,
            },
        });

        if (!existing) {
            return res.status(404).json({ error: "Message not found" });
        }

        const viewerId = Number(req.viewUserId || req.user?.id);
        const ownsMessage =
            existing.senderId != null && Number(existing.senderId) === Number(viewerId);

        if (!(ownsMessage || context.access.isTeacher || context.access.isAdmin)) {
            return res.status(403).json({ error: "Forbidden" });
        }

        const row = await prisma.classroomMessage.update({
            where: { id: existing.id },
            data: {
                deletedAt: existing.deletedAt || new Date(),
                deletedById: Number.isFinite(viewerId) ? viewerId : null,
            },
        });

        return res.json({
            ok: true,
            message: shapeClassroomMessage(row, context.access, viewerId),
        });
    } catch (err) {
        logger.error({ err }, "DELETE /sessions/:id/chat/messages/:messageId failed");
        return res.status(500).json({ error: "Failed to delete chat message" });
    }
});

// --------------------------------------------------------------------------
// GET /api/sessions/:id/chat/export - Export classroom transcript as text
// --------------------------------------------------------------------------
router.get("/sessions/:id/chat/export", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const context = await requireAdmittedClassroomAccess(req, res, sessionId);
        if (!context) return null;

        const viewerId = Number(req.viewUserId || req.user?.id);
        const rows = await prisma.classroomMessage.findMany({
            where: getVisibleChatWhere(sessionId, viewerId),
            orderBy: { createdAt: "asc" },
        });

        const exportedAt = new Date().toISOString();
        const transcript = [
            `Speexify classroom transcript`,
            `Session: ${sessionId}`,
            `Exported: ${exportedAt}`,
            "",
            ...rows.map(formatTranscriptLine),
        ].join("\n");

        return res
            .status(200)
            .set({
                "Content-Type": "text/plain; charset=utf-8",
                "Content-Disposition": `attachment; filename="classroom-chat-${sessionId}.txt"`,
            })
            .send(transcript);
    } catch (err) {
        logger.error({ err }, "GET /sessions/:id/chat/export failed");
        return res.status(500).json({ error: "Failed to export chat transcript" });
    }
});

// --------------------------------------------------------------------------
// POST /api/sessions/:id/notes - Save/update teacher notes during session
// --------------------------------------------------------------------------
router.post("/sessions/:id/notes", requireAuth, async (req, res) => {
    try {
        const sessionId = Number(req.params.id);
        if (!sessionId || Number.isNaN(sessionId)) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await prisma.session.findUnique({
            where: { id: sessionId },
            select: {
                id: true,
                teacherId: true,
                status: true,
            },
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        // Only teacher or admin can save notes
        const isTeacher = session.teacherId === req.user.id;
        const isAdmin = req.user.role === "admin";

        if (!(isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Only the teacher can save notes" });
        }

        const { notes } = req.body || {};
        const teacherNotes = typeof notes === "string" ? notes.slice(0, 10000) : "";

        const updated = await prisma.session.update({
            where: { id: sessionId },
            data: { teacherNotes },
            select: {
                id: true,
                teacherNotes: true,
                updatedAt: true,
            },
        });

        return res.json({ ok: true, session: updated });
    } catch (err) {
        logger.error({ err }, "POST /sessions/:id/notes failed");
        return res.status(500).json({ error: "Failed to save notes" });
    }
});

// --------------------------------------------------------------------------
// GET /api/sessions/:id/notes - Get teacher notes for a session
// --------------------------------------------------------------------------
router.get("/sessions/:id/notes", requireAuth, async (req, res) => {
    try {
        const sessionId = Number(req.params.id);
        if (!sessionId || Number.isNaN(sessionId)) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await prisma.session.findUnique({
            where: { id: sessionId },
            select: {
                id: true,
                teacherId: true,
                userId: true,
                teacherNotes: true,
                participants: { select: { userId: true, status: true } },
            },
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        // Check permissions
        const viewerId = Number(req.viewUserId || req.user?.id);
        const isParticipant = session.participants.some(
            (p) => p.userId === viewerId && p.status !== "canceled"
        );
        const isLearner = isParticipant || session.userId === viewerId;
        const isTeacher = session.teacherId === Number(req.user.id);
        const isAdmin = req.user.role === "admin";

        if (!(isLearner || isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Forbidden" });
        }

        if (!isTeacher && !isAdmin) {
            return res.status(403).json({ error: "Teacher notes are private" });
        }

        return res.json({ notes: session.teacherNotes || "" });
    } catch (err) {
        logger.error({ err }, "GET /sessions/:id/notes failed");
        return res.status(500).json({ error: "Failed to load notes" });
    }
});

// --------------------------------------------------------------------------
// POST /api/sessions/:id/resources-used - Track resource usage during session
// --------------------------------------------------------------------------
router.post("/sessions/:id/resources-used", requireAuth, async (req, res) => {
    try {
        const sessionId = Number(req.params.id);
        if (!sessionId || Number.isNaN(sessionId)) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const { resourceId, resourceTitle, resourceSnapshot } = req.body || {};
        const normalizedResourceId = safeString(resourceId, 300);
        if (!normalizedResourceId) {
            return res.status(400).json({ error: "resourceId is required" });
        }

        const session = await prisma.session.findUnique({
            where: { id: sessionId },
            select: {
                id: true,
                teacherId: true,
                status: true,
                resourcesUsed: true,
                resourcesUsedAt: true,
            },
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        // Only teacher can track resources (they control what's shown)
        const isTeacher = session.teacherId === req.user.id;
        const isAdmin = req.user.role === "admin";

        if (!(isTeacher || isAdmin)) {
            return res
                .status(403)
                .json({ error: "Only the teacher can track resources" });
        }

        // Parse existing arrays
        let resourcesUsed = [];
        let resourcesUsedAt = {};

        try {
            resourcesUsed = parseSessionResources(session.resourcesUsed);
        } catch {
            resourcesUsed = [];
        }

        try {
            resourcesUsedAt =
                typeof session.resourcesUsedAt === "object" &&
                    session.resourcesUsedAt !== null
                    ? session.resourcesUsedAt
                    : JSON.parse(session.resourcesUsedAt || "{}");
        } catch {
            resourcesUsedAt = {};
        }

        // Add resource if not already tracked
        const resourceEntry = {
            id: normalizedResourceId,
            title: safeString(resourceTitle, 300) || null,
            firstOpenedAt: new Date().toISOString(),
            snapshot: sanitizeReviewResourceSnapshot(resourceSnapshot),
        };

        const existingIndex = resourcesUsed.findIndex(
            (r) => r?.id === normalizedResourceId || r === normalizedResourceId
        );

        if (existingIndex === -1) {
            resourcesUsed.push(resourceEntry);
            resourcesUsedAt[normalizedResourceId] = new Date().toISOString();
        } else if (
            resourceEntry.snapshot &&
            !resourcesUsed[existingIndex]?.snapshot
        ) {
            const existing = resourcesUsed[existingIndex];
            resourcesUsed[existingIndex] = {
                ...(existing && typeof existing === "object" ? existing : {}),
                id: normalizedResourceId,
                title: existing?.title || resourceEntry.title,
                firstOpenedAt:
                    existing?.firstOpenedAt ||
                    resourcesUsedAt[normalizedResourceId] ||
                    resourceEntry.firstOpenedAt,
                snapshot: resourceEntry.snapshot,
            };
        }

        const updated = await prisma.session.update({
            where: { id: sessionId },
            data: {
                resourcesUsed,
                resourcesUsedAt,
            },
            select: {
                id: true,
                resourcesUsed: true,
                resourcesUsedAt: true,
            },
        });

        return res.json({ ok: true, session: updated });
    } catch (err) {
        logger.error({ err }, "POST /sessions/:id/resources-used failed");
        return res.status(500).json({ error: "Failed to track resource" });
    }
});

// --------------------------------------------------------------------------
// GET /api/sessions/:id/resources-used - Get resources used in session
// --------------------------------------------------------------------------
router.get("/sessions/:id/resources-used", requireAuth, async (req, res) => {
    try {
        const sessionId = Number(req.params.id);
        if (!sessionId || Number.isNaN(sessionId)) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await prisma.session.findUnique({
            where: { id: sessionId },
            select: {
                id: true,
                teacherId: true,
                userId: true,
                resourcesUsed: true,
                resourcesUsedAt: true,
                participants: { select: { userId: true } },
            },
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        // Check permissions
        const viewerId = req.viewUserId;
        const isParticipant = session.participants.some(
            (p) => p.userId === viewerId
        );
        const isLearner = isParticipant || session.userId === viewerId;
        const isTeacher = session.teacherId === req.user.id;
        const isAdmin = req.user.role === "admin";

        if (!(isLearner || isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Forbidden" });
        }

        let resourcesUsed = [];
        try {
            resourcesUsed = Array.isArray(session.resourcesUsed)
                ? session.resourcesUsed
                : JSON.parse(session.resourcesUsed || "[]");
        } catch {
            resourcesUsed = [];
        }

        return res.json({ resources: resourcesUsed });
    } catch (err) {
        logger.error({ err }, "GET /sessions/:id/resources-used failed");
        return res.status(500).json({ error: "Failed to load resources" });
    }
});

// --------------------------------------------------------------------------
// POST /api/sessions/:id/learner-feedback - Submit learner feedback/rating
// --------------------------------------------------------------------------
router.post("/sessions/:id/learner-feedback", requireAuth, async (req, res) => {
    try {
        const sessionId = Number(req.params.id);
        if (!sessionId || Number.isNaN(sessionId)) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await prisma.session.findUnique({
            where: { id: sessionId },
            select: {
                id: true,
                status: true,
                startAt: true,
                userId: true,
                participants: { select: { userId: true, status: true } },
            },
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        // Check if user is a participant
        const viewerId = req.viewUserId;
        const isParticipant = session.participants.some(
            (p) => p.userId === viewerId && p.status !== "canceled"
        );
        const isLegacyLearner = session.userId === viewerId;

        if (!(isParticipant || isLegacyLearner)) {
            return res
                .status(403)
                .json({ error: "Only session participants can submit feedback" });
        }

        // Only allow feedback after session has started
        const now = new Date();
        if (new Date(session.startAt) > now) {
            return res
                .status(400)
                .json({ error: "Cannot submit feedback before session starts" });
        }

        const { rating, highlights, improvements, otherFeedback } = req.body || {};

        // Validate rating
        const ratingNum = Number(rating);
        if (!rating || Number.isNaN(ratingNum) || ratingNum < 1 || ratingNum > 5) {
            return res.status(400).json({ error: "Rating must be between 1 and 5" });
        }

        // Upsert feedback (update if exists, create if not)
        const feedback = await prisma.learnerSessionFeedback.upsert({
            where: {
                sessionId_learnerId: {
                    sessionId,
                    learnerId: viewerId,
                },
            },
            update: {
                rating: ratingNum,
                highlights:
                    typeof highlights === "string" ? highlights.slice(0, 2000) : null,
                improvements:
                    typeof improvements === "string" ? improvements.slice(0, 2000) : null,
                otherFeedback:
                    typeof otherFeedback === "string"
                        ? otherFeedback.slice(0, 2000)
                        : null,
            },
            create: {
                sessionId,
                learnerId: viewerId,
                rating: ratingNum,
                highlights:
                    typeof highlights === "string" ? highlights.slice(0, 2000) : null,
                improvements:
                    typeof improvements === "string" ? improvements.slice(0, 2000) : null,
                otherFeedback:
                    typeof otherFeedback === "string"
                        ? otherFeedback.slice(0, 2000)
                        : null,
            },
        });

        // Also update the feedbackScore on the session (average of all ratings)
        const allFeedbacks = await prisma.learnerSessionFeedback.findMany({
            where: { sessionId },
            select: { rating: true },
        });

        if (allFeedbacks.length > 0) {
            const avgRating = Math.round(
                allFeedbacks.reduce((sum, f) => sum + f.rating, 0) / allFeedbacks.length
            );

            await prisma.session.update({
                where: { id: sessionId },
                data: { feedbackScore: avgRating },
            });
        }

        return res.json({ ok: true, feedback });
    } catch (err) {
        logger.error({ err }, "POST /sessions/:id/learner-feedback failed");
        return res.status(500).json({ error: "Failed to submit feedback" });
    }
});

// --------------------------------------------------------------------------
// GET /api/sessions/:id/learner-feedback - Get learner's own feedback
// --------------------------------------------------------------------------
router.get("/sessions/:id/learner-feedback", requireAuth, async (req, res) => {
    try {
        const sessionId = Number(req.params.id);
        if (!sessionId || Number.isNaN(sessionId)) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const viewerId = req.viewUserId;

        const feedback = await prisma.learnerSessionFeedback.findUnique({
            where: {
                sessionId_learnerId: {
                    sessionId,
                    learnerId: viewerId,
                },
            },
        });

        return res.json({ feedback: feedback || null });
    } catch (err) {
        logger.error({ err }, "GET /sessions/:id/learner-feedback failed");
        return res.status(500).json({ error: "Failed to load feedback" });
    }
});

// --------------------------------------------------------------------------
// GET /api/sessions/:id/all-learner-feedback - Get all feedback (teacher/admin only)
// --------------------------------------------------------------------------
router.get(
    "/sessions/:id/all-learner-feedback",
    requireAuth,
    async (req, res) => {
        try {
            const sessionId = Number(req.params.id);
            if (!sessionId || Number.isNaN(sessionId)) {
                return res.status(400).json({ error: "Invalid session id" });
            }

            const session = await prisma.session.findUnique({
                where: { id: sessionId },
                select: {
                    id: true,
                    teacherId: true,
                },
            });

            if (!session) {
                return res.status(404).json({ error: "Session not found" });
            }

            // Only teacher or admin can see all feedback
            const isTeacher = session.teacherId === req.user.id;
            const isAdmin = req.user.role === "admin";

            if (!(isTeacher || isAdmin)) {
                return res.status(403).json({ error: "Forbidden" });
            }

            const feedbacks = await prisma.learnerSessionFeedback.findMany({
                where: { sessionId },
                include: {
                    learner: {
                        select: { id: true, name: true, email: true },
                    },
                },
                orderBy: { createdAt: "desc" },
            });

            return res.json({ feedbacks });
        } catch (err) {
            logger.error({ err }, "GET /sessions/:id/all-learner-feedback failed");
            return res.status(500).json({ error: "Failed to load feedback" });
        }
    }
);

// --------------------------------------------------------------------------
// GET /api/sessions/:id/summary - Get complete session summary
// --------------------------------------------------------------------------
router.get("/sessions/:id/summary", requireAuth, async (req, res) => {
    try {
        const sessionId = Number(req.params.id);
        if (!sessionId || Number.isNaN(sessionId)) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await prisma.session.findUnique({
            where: { id: sessionId },
            include: {
                teacher: { select: { id: true, name: true, email: true } },
                user: { select: { id: true, name: true, email: true } },
                participants: {
                    select: {
                        userId: true,
                        status: true,
                        attendedAt: true,
                        user: { select: { id: true, name: true, email: true } },
                    },
                },
                feedback: true,
                learnerFeedbacks: {
                    include: {
                        learner: { select: { id: true, name: true } },
                    },
                },
            },
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        // Check permissions
        const viewerId = req.viewUserId;
        const isParticipant = session.participants.some(
            (p) => p.userId === viewerId
        );
        const isLearner = isParticipant || session.userId === viewerId;
        const isTeacher = session.teacherId === req.user.id;
        const isAdmin = req.user.role === "admin";

        if (!(isLearner || isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Forbidden" });
        }

        // Parse resources used
        let resourcesUsed = [];
        try {
            resourcesUsed = Array.isArray(session.resourcesUsed)
                ? session.resourcesUsed
                : JSON.parse(session.resourcesUsed || "[]");
        } catch {
            resourcesUsed = [];
        }

        // Build attendance summary
        const attendanceSummary = {
            total: session.participants.length,
            attended: session.participants.filter((p) => p.status === "attended")
                .length,
            noShow: session.participants.filter((p) => p.status === "no_show").length,
            excused: session.participants.filter((p) => p.status === "excused")
                .length,
            canceled: session.participants.filter((p) => p.status === "canceled")
                .length,
        };

        // Build feedback summary (only for teacher/admin)
        let feedbackSummary = null;
        if (isTeacher || isAdmin) {
            const ratings = session.learnerFeedbacks.map((f) => f.rating);
            feedbackSummary = {
                count: ratings.length,
                averageRating:
                    ratings.length > 0
                        ? Math.round(
                            (ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10
                        ) / 10
                        : null,
                feedbacks: session.learnerFeedbacks,
            };
        } else {
            // Learners only see their own feedback
            const ownFeedback = session.learnerFeedbacks.find(
                (f) => f.learnerId === viewerId
            );
            feedbackSummary = {
                myFeedback: ownFeedback || null,
            };
        }

        const summary = {
            session: {
                id: session.id,
                title: session.title,
                type: session.type,
                status: session.status,
                startAt: session.startAt,
                endAt: session.endAt,
                teacher: session.teacher,
            },
            attendance: attendanceSummary,
            participants: session.participants.map((p) => ({
                ...p.user,
                status: p.status,
                attendedAt: p.attendedAt,
            })),
            teacherNotes: isTeacher || isAdmin ? session.teacherNotes : null,
            resourcesUsed,
            teacherFeedback: session.feedback
                ? {
                    messageToLearner: session.feedback.messageToLearner,
                    commentsOnSession: session.feedback.commentsOnSession,
                    futureSteps: session.feedback.futureSteps,
                }
                : null,
            learnerFeedback: feedbackSummary,
        };

        return res.json({ summary });
    } catch (err) {
        logger.error({ err }, "GET /sessions/:id/summary failed");
        return res.status(500).json({ error: "Failed to load summary" });
    }
});

// ==========================================================================
// LOBBY / WAITING ROOM — Group session admission control
// ==========================================================================

// --------------------------------------------------------------------------
// POST /api/sessions/:id/lobby/join - Learner requests admission to group session
// --------------------------------------------------------------------------
router.post("/sessions/:id/lobby/join", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await prisma.session.findUnique({
            where: { id: sessionId },
            select: {
                id: true,
                type: true,
                userId: true,
                teacherId: true,
                status: true,
                endAt: true,
                classroomState: true,
                participants: {
                    select: { userId: true, status: true },
                },
            },
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        if (session.status === "canceled") {
            return res.status(403).json({
                error: "This classroom session has ended.",
                status: "ended",
            });
        }

        const classroomState = getStoredClassroomState(session.classroomState);
        const viewerId = Number(req.viewUserId || req.user?.id);
        const isTeacher = session.teacherId === Number(req.user?.id);

        // Validate membership before reporting an admission result. The
        // WebSocket authorizer enforces the same boundary, so the HTTP API
        // should never claim that an unrelated account is admitted.
        const isParticipant = session.participants.some(
            (p) => p.userId === viewerId && p.status !== "canceled"
        );
        const isLegacyLearner = session.userId === viewerId;
        if (!isTeacher && !(isParticipant || isLegacyLearner)) {
            return res.status(403).json({ error: "You are not a participant of this session" });
        }

        // Teachers skip the lobby and the lock.
        if (isTeacher) {
            return res.json({ ok: true, status: "admitted", lobbyEnabled: isClassroomLobbyEnabled(classroomState) });
        }

        // The waiting room is off unless the teacher turned it on
        const lobbyEnabled = isClassroomLobbyEnabled(classroomState);
        const priorEntry = await findLobbyEntry(prisma, sessionId, viewerId);

        // Learners who were already let in may come back, even after a lock:
        // the lock only stops late joins.
        if (priorEntry?.status === CLASSROOM_LOBBY_STATUS.ADMITTED) {
            return res.json({ ok: true, status: "admitted", lobbyEnabled });
        }

        if (classroomState?.moderation?.locked) {
            return res.status(403).json({
                error: "Classroom is locked. Late joins are not allowed.",
                status: "denied",
            });
        }

        // A learner the teacher removed must ask again even when the lobby is
        // off; everyone else is admitted directly.
        const mustAskAgain = Boolean(priorEntry) &&
            isLearnerLobbyBlocked({ lobbyEnabled: false, status: priorEntry.status });

        if (!lobbyEnabled && !mustAskAgain) {
            await recordDirectAdmission(prisma, { sessionId, userId: viewerId });
            return res.json({ ok: true, status: "admitted", lobbyEnabled: false });
        }

        const sender = Number.isFinite(viewerId)
            ? await prisma.user.findUnique({
                where: { id: viewerId },
                select: { id: true, name: true, email: true },
            })
            : null;

        const lobbyEntry = await requestLobbyAdmission(prisma, {
            sessionId,
            userId: viewerId,
            displayName: sender?.name?.trim() ||
                sender?.email?.split("@")[0] ||
                (req.body?.name && req.body.name !== "Learner" ? req.body.name : null) ||
                "Learner",
            email: sender?.email || null,
        });

        if (lobbyEntry.status === CLASSROOM_LOBBY_STATUS.ADMITTED) {
            return res.json({ ok: true, status: "admitted" });
        }

        const position = await getWaitingLobbyPosition(prisma, lobbyEntry);

        return res.json({
            ok: true,
            status: "waiting",
            position,
        });
    } catch (err) {
        logger.error({ err }, "POST /sessions/:id/lobby/join failed");
        return res.status(500).json({ error: "Failed to join lobby" });
    }
});

// --------------------------------------------------------------------------
// GET /api/sessions/:id/lobby - Teacher gets list of waiting learners
// --------------------------------------------------------------------------
router.get("/sessions/:id/lobby", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await prisma.session.findUnique({
            where: { id: sessionId },
            select: {
                id: true,
                teacherId: true,
                status: true,
                endAt: true,
            },
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        if (session.status === "canceled") {
            return res.status(403).json({ error: "This classroom session has ended." });
        }

        const isTeacher = session.teacherId === Number(req.user?.id);
        const isAdmin = req.user?.role === "admin";

        if (!(isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Only teachers can view the lobby" });
        }

        const waitingEntries = await listWaitingLobbyEntries(prisma, sessionId);
        return res.json({
            ok: true,
            waiting: waitingEntries.map(toWaitingLearner),
        });
    } catch (err) {
        logger.error({ err }, "GET /sessions/:id/lobby failed");
        return res.status(500).json({ error: "Failed to get lobby" });
    }
});

// --------------------------------------------------------------------------
// POST /api/sessions/:id/lobby/admit - Teacher admits a learner
// --------------------------------------------------------------------------
router.post("/sessions/:id/lobby/admit", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await prisma.session.findUnique({
            where: { id: sessionId },
            select: {
                id: true,
                userId: true,
                teacherId: true,
                status: true,
                endAt: true,
                participants: {
                    select: { userId: true, status: true },
                },
            },
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        if (session.status === "canceled") {
            return res.status(403).json({ error: "This classroom session has ended." });
        }

        const isTeacher = session.teacherId === Number(req.user?.id);
        const isAdmin = req.user?.role === "admin";

        if (!(isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Only teachers can admit learners" });
        }

        const learnerId = Number(req.body?.learnerId);
        if (!Number.isSafeInteger(learnerId) || learnerId <= 0) {
            return res.status(400).json({ error: "learnerId is required" });
        }

        if (!isActiveSessionLearner(session, learnerId)) {
            return res.status(400).json({ error: "Learner is not an active session participant" });
        }

        await decideLobbyEntry(prisma, {
            sessionId,
            userId: learnerId,
            status: CLASSROOM_LOBBY_STATUS.ADMITTED,
        });
        const waiting = await listWaitingLobbyEntries(prisma, sessionId);

        return res.json({
            ok: true,
            admitted: learnerId,
            waiting: waiting.map(toWaitingLearner),
        });
    } catch (err) {
        logger.error({ err }, "POST /sessions/:id/lobby/admit failed");
        return res.status(500).json({ error: "Failed to admit learner" });
    }
});

// --------------------------------------------------------------------------
// POST /api/sessions/:id/lobby/deny - Teacher denies a learner
// --------------------------------------------------------------------------
router.post("/sessions/:id/lobby/deny", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await prisma.session.findUnique({
            where: { id: sessionId },
            select: {
                id: true,
                userId: true,
                teacherId: true,
                status: true,
                endAt: true,
                participants: {
                    select: { userId: true, status: true },
                },
            },
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        if (session.status === "canceled") {
            return res.status(403).json({ error: "This classroom session has ended." });
        }

        const isTeacher = session.teacherId === Number(req.user?.id);
        const isAdmin = req.user?.role === "admin";

        if (!(isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Only teachers can deny learners" });
        }

        const learnerId = Number(req.body?.learnerId);
        if (!Number.isSafeInteger(learnerId) || learnerId <= 0) {
            return res.status(400).json({ error: "learnerId is required" });
        }

        if (!isActiveSessionLearner(session, learnerId)) {
            return res.status(400).json({ error: "Learner is not an active session participant" });
        }

        await decideLobbyEntry(prisma, {
            sessionId,
            userId: learnerId,
            status: CLASSROOM_LOBBY_STATUS.DENIED,
        });
        // Not awaited: the teacher should not wait for the video server.
        void revokeVideoAccess({ sessionId, userId: learnerId });
        const waiting = await listWaitingLobbyEntries(prisma, sessionId);

        return res.json({
            ok: true,
            denied: learnerId,
            waiting: waiting.map(toWaitingLearner),
        });
    } catch (err) {
        logger.error({ err }, "POST /sessions/:id/lobby/deny failed");
        return res.status(500).json({ error: "Failed to deny learner" });
    }
});

// --------------------------------------------------------------------------
// POST /api/sessions/:id/lobby/admit-all - Teacher admits all waiting learners
// --------------------------------------------------------------------------
router.post("/sessions/:id/lobby/admit-all", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await prisma.session.findUnique({
            where: { id: sessionId },
            select: {
                id: true,
                teacherId: true,
                status: true,
                endAt: true,
            },
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        if (session.status === "canceled") {
            return res.status(403).json({ error: "This classroom session has ended." });
        }

        const isTeacher = session.teacherId === Number(req.user?.id);
        const isAdmin = req.user?.role === "admin";

        if (!(isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Only teachers can admit learners" });
        }

        const admittedEntries = await admitAllWaitingLobbyEntries(prisma, sessionId);
        const learnerIds = admittedEntries.map((entry) => entry.userId);

        return res.json({
            ok: true,
            admittedCount: learnerIds.length,
            admittedIds: learnerIds,
            waiting: [],
        });
    } catch (err) {
        logger.error({ err }, "POST /sessions/:id/lobby/admit-all failed");
        return res.status(500).json({ error: "Failed to admit all learners" });
    }
});

// --------------------------------------------------------------------------
// POST /api/sessions/:id/lobby/toggle - Teacher enables/disables lobby
// --------------------------------------------------------------------------
router.post("/sessions/:id/lobby/toggle", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await prisma.session.findUnique({
            where: { id: sessionId },
            select: {
                id: true,
                teacherId: true,
                status: true,
                endAt: true,
                classroomState: true,
            },
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        if (session.status === "canceled") {
            return res.status(403).json({ error: "This classroom session has ended." });
        }

        const isTeacher = session.teacherId === Number(req.user?.id);
        const isAdmin = req.user?.role === "admin";

        if (!(isTeacher || isAdmin)) {
            return res.status(403).json({ error: "Only teachers can toggle the lobby" });
        }

        const enabled = req.body?.enabled !== false;
        const updated = await updateClassroomStateAtomic({
            prismaClient: prisma,
            sessionId,
            buildNextState: (currentState) => mergeClassroomState(currentState, {
                moderation: {
                    lobbyEnabled: enabled,
                    updatedAt: new Date().toISOString(),
                },
            }),
        });

        if (!updated) {
            return res.status(404).json({ error: "Session not found" });
        }

        // Turning the lobby off opens the door: anyone still waiting is in.
        if (!enabled) {
            await admitAllWaitingLobbyEntries(prisma, sessionId);
        }

        return res.json({ ok: true, lobbyEnabled: enabled, version: updated.version });
    } catch (err) {
        logger.error({ err }, "POST /sessions/:id/lobby/toggle failed");
        if (err?.code === "CLASSROOM_STATE_CONTENTION") {
            res.set("Retry-After", "1");
            return res.status(503).json({
                error: "Classroom state is busy. Please retry.",
                code: err.code,
            });
        }
        return res.status(500).json({ error: "Failed to toggle lobby" });
    }
});

// --------------------------------------------------------------------------
// GET /api/sessions/:id/lobby/status - Learner checks their lobby status
// --------------------------------------------------------------------------
router.get("/sessions/:id/lobby/status", requireAuth, async (req, res) => {
    try {
        const sessionId = parseSessionIdParam(req.params.id);
        if (!sessionId) {
            return res.status(400).json({ error: "Invalid session id" });
        }

        const session = await prisma.session.findUnique({
            where: { id: sessionId },
            select: {
                id: true,
                type: true,
                userId: true,
                teacherId: true,
                status: true,
                endAt: true,
                classroomState: true,
                participants: {
                    select: { userId: true, status: true },
                },
            },
        });

        if (!session) {
            return res.status(404).json({ error: "Session not found" });
        }

        if (session.status === "canceled") {
            return res.json({ ok: true, status: "ended", lobbyEnabled: false });
        }

        const viewerId = Number(req.viewUserId || req.user?.id);
        const realUserId = Number(req.user?.id);
        const isTeacher = session.teacherId === realUserId;
        const isAdmin = req.user?.role === "admin";

        if (!isTeacher && !isAdmin) {
            const isParticipant = session.participants.some(
                (participant) =>
                    participant.userId === viewerId && participant.status !== "canceled"
            );
            const isLegacyLearner = session.userId === viewerId;
            if (!isParticipant && !isLegacyLearner) {
                return res.status(403).json({ error: "You are not a participant of this session" });
            }
        }

        // Teachers are always admitted
        if (isTeacher || isAdmin) {
            return res.json({ ok: true, status: "admitted" });
        }

        const classroomState = getStoredClassroomState(session.classroomState);

        const lobbyEntry = await findLobbyEntry(prisma, sessionId, viewerId);

        // Lobby off: admitted unless the teacher removed this learner. A
        // removed learner goes through the waiting room again, so report the
        // lobby as active for them.
        if (
            !isClassroomLobbyEnabled(classroomState) &&
            !isLearnerLobbyBlocked({ lobbyEnabled: false, status: lobbyEntry?.status })
        ) {
            return res.json({ ok: true, status: "admitted", lobbyEnabled: false });
        }
        if (lobbyEntry?.status === CLASSROOM_LOBBY_STATUS.ADMITTED) {
            return res.json({ ok: true, status: "admitted" });
        }

        if (lobbyEntry?.status === CLASSROOM_LOBBY_STATUS.DENIED) {
            return res.json({ ok: true, status: "denied" });
        }

        if (lobbyEntry?.status === CLASSROOM_LOBBY_STATUS.WAITING) {
            const position = await getWaitingLobbyPosition(prisma, lobbyEntry);
            return res.json({ ok: true, status: "waiting", position });
        }

        // Not in lobby yet (needs to join)
        return res.json({ ok: true, status: "not_joined" });
    } catch (err) {
        logger.error({ err }, "GET /sessions/:id/lobby/status failed");
        return res.status(500).json({ error: "Failed to check lobby status" });
    }
});

export default router;
