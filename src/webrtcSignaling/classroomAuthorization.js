// src/webrtcSignaling/classroomAuthorization.js

import { prisma } from "../lib/prisma.js";
import {
  CLASSROOM_LOBBY_STATUS,
  isClassroomLobbyEnabled,
  isLearnerLobbyBlocked,
  recordDirectAdmission,
} from "../services/classroomStateService.js";
import { CONFIG } from "./config.js";

function parseClassroomSessionId(roomId) {
  const normalized = String(roomId || "").trim();
  if (!/^\d+$/.test(normalized)) return null;

  const sessionId = Number(normalized);
  if (!Number.isSafeInteger(sessionId) || sessionId <= 0) return null;

  return sessionId;
}

function parseUserId(userId) {
  const numericUserId = Number(userId);
  if (!Number.isSafeInteger(numericUserId) || numericUserId <= 0) return null;
  return numericUserId;
}

function hasActiveParticipantSeat(session, userId) {
  return (session?.participants || []).some(
    (participant) =>
      participant.userId === userId && participant.status !== "canceled"
  );
}

function getClassroomMembership({ user, session, userId }) {
  if (!user || user.isDisabled || !session) {
    return {
      isAllowed: false,
      isAdmin: false,
      isTeacher: false,
      isLearner: false,
    };
  }

  const role = String(user.role || "").toLowerCase();
  const isAdmin = role === "admin";
  const isTeacher = session.teacherId === userId;
  const isLegacyLearner = session.userId === userId;
  const isParticipant = hasActiveParticipantSeat(session, userId);
  const isLearner = isLegacyLearner || isParticipant;

  return {
    isAllowed: isAdmin || isTeacher || isLearner,
    isAdmin,
    isTeacher,
    isLearner,
  };
}

export function getClassroomRole(membership) {
  if (!membership?.isAllowed) return null;
  if (membership.isTeacher) return "teacher";
  if (membership.isAdmin) return "admin";
  return "learner";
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

function isClassroomEnded(session) {
  if (!session) return true;
  // The scheduled end is informational. A classroom stays available until
  // its members leave or an explicit moderation action locks/cancels it.
  return session.status === "canceled";
}

export function createClassroomJoinAuthorizer({
  prismaClient = prisma,
  authEnabled = CONFIG.AUTH_ENABLED,
} = {}) {
  return async function authorizeClassroomJoin({ roomId, userId }) {
    if (!authEnabled) {
      return { allowed: true, reason: "auth_disabled" };
    }

    const sessionId = parseClassroomSessionId(roomId);
    if (!sessionId) {
      return { allowed: false, reason: "invalid_classroom_room" };
    }

    const numericUserId = parseUserId(userId);
    if (!numericUserId) {
      return { allowed: false, reason: "missing_authenticated_user" };
    }

    const [user, session, lobbyEntry] = await prismaClient.$transaction([
      prismaClient.user.findUnique({
        where: { id: numericUserId },
        select: {
          id: true,
          role: true,
          isDisabled: true,
        },
      }),
      prismaClient.session.findUnique({
        where: { id: sessionId },
        select: {
          id: true,
          userId: true,
          teacherId: true,
          status: true,
          endAt: true,
          classroomState: true,
          participants: {
            select: {
              userId: true,
              status: true,
            },
          },
        },
      }),
      prismaClient.classroomLobbyEntry.findUnique({
        where: {
          sessionId_userId: {
            sessionId,
            userId: numericUserId,
          },
        },
        select: {
          status: true,
        },
      }),
    ]);

    const membership = getClassroomMembership({ user, session, userId: numericUserId });
    if (!membership.isAllowed) {
      return { allowed: false, reason: "forbidden_classroom_room" };
    }

    if (isClassroomEnded(session)) {
      return { allowed: false, reason: "classroom_ended" };
    }

    const learnerOnly = membership.isLearner && !membership.isTeacher && !membership.isAdmin;
    const admitted = lobbyEntry?.status === CLASSROOM_LOBBY_STATUS.ADMITTED;

    // A lock stops late joins. Learners who were already let in may still
    // reconnect, for example after their connection drops.
    if (isClassroomLocked(session) && learnerOnly && !admitted) {
      return { allowed: false, reason: "classroom_locked" };
    }

    const lobbyEnabled = isClassroomLobbyEnabled(session?.classroomState);

    if (learnerOnly && isLearnerLobbyBlocked({ lobbyEnabled, status: lobbyEntry?.status })) {
      return { allowed: false, reason: "classroom_admission_required" };
    }

    if (learnerOnly && !lobbyEntry) {
      try {
        await recordDirectAdmission(prismaClient, { sessionId, userId: numericUserId });
      } catch {
        // Recording only matters if the room is locked later; never block a join on it.
      }
    }

    return {
      allowed: true,
      reason: "authorized",
      sessionId,
      userId: numericUserId,
      role: getClassroomRole(membership),
    };
  };
}

export { getClassroomMembership };

export const authorizeClassroomJoin = createClassroomJoinAuthorizer();
