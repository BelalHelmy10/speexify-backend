// src/webrtcSignaling/setup.js

import { WebSocketServer, WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import { logger } from "../lib/logger.js";
import { CONFIG, MSG_TYPES, validateOrigin } from "./config.js";
import { getMeta } from "./socketMeta.js";
import {
  trackConnection,
  untrackConnection,
  canAcceptConnection,
  getTotalConnections,
} from "./connectionTracker.js";
import { getClientIP } from "./requestUtils.js";
import { validateRoomId, validateSignalPayload } from "./validation.js";
import { createRoomManager } from "./roomManager.js";
import { safeSend } from "./transport.js";
import { authenticateConnection } from "./auth.js";
import { authorizeClassroomJoin } from "./classroomAuthorization.js";
import { filterClassroomEvents, isPrivilegedClassroomRole, isRemovalPersisted } from "./classroomEventPolicy.js";
import { createLocalRateLimiter, createSerialQueue } from "./messageFlow.js";
import { prisma } from "../lib/prisma.js";
import { onRealtimeEvent, publishRealtimeEvent, startRealtimeBus } from "../services/realtimeBus.js";
import {
  acquireConnection,
  releaseConnection,
  touchConnection,
} from "../services/distributedState.js";

// Give the removed learner's client a moment to receive the removal notice
// before its sockets are closed.
const REMOVAL_DISCONNECT_DELAY_MS = 500;

function setupWebRtcSignaling(httpServer) {
  const wssPrep = new WebSocketServer({
    noServer: true,
    maxPayload: CONFIG.MAX_MESSAGE_SIZE_BYTES,
  });
  const wssClassroom = new WebSocketServer({
    noServer: true,
    maxPayload: CONFIG.MAX_MESSAGE_SIZE_BYTES,
  });

  let isDraining = false;

  const publishRoomEvent = (event) => publishRealtimeEvent("webrtc-room", event);

  const videoRoomManager = createRoomManager({
    name: "WebRTC",
    maxPeers: CONFIG.MAX_VIDEO_PEERS,
    maxRooms: CONFIG.MAX_TOTAL_ROOMS,
    roomIdKey: "videoRoomId",
    notifyOnJoin: true,
    notifyOnLeave: true,
    trackInitiator: true,
    channelName: "prep",
    roomLeaseMs: CONFIG.DISTRIBUTED_STATE_LEASE_MS,
    publishRoomEvent,
  });

  const classroomRoomManager = createRoomManager({
    name: "Classroom",
    maxPeers: CONFIG.MAX_CLASSROOM_PEERS,
    maxRooms: CONFIG.MAX_TOTAL_ROOMS,
    roomIdKey: "classroomRoomId",
    notifyOnJoin: false,
    notifyOnLeave: false,
    trackInitiator: false,
    channelName: "classroom",
    roomLeaseMs: CONFIG.DISTRIBUTED_STATE_LEASE_MS,
    publishRoomEvent,
  });

  onRealtimeEvent("webrtc-room", (event) => {
    videoRoomManager.handleRemoteEvent(event);
    classroomRoomManager.handleRemoteEvent(event);
  });
  void startRealtimeBus().catch((err) => logger.error({ err }, "[WebRTC] Realtime bus failed to start"));

  // The first heartbeat refreshes the lease, then at most once per interval.
  const shouldRefreshDistributedLease = (meta) => {
    const now = Date.now();
    if (
      meta.distributedLeaseRefreshedAt &&
      now - meta.distributedLeaseRefreshedAt < CONFIG.DISTRIBUTED_STATE_TOUCH_INTERVAL_MS
    ) {
      return false;
    }
    meta.distributedLeaseRefreshedAt = now;
    return true;
  };

  let heartbeatIntervalPrep = null;
  let heartbeatIntervalClassroom = null;

  if (CONFIG.HEARTBEAT_ENABLED) {
    heartbeatIntervalPrep = setInterval(() => {
      wssPrep.clients.forEach((ws) => {
        const meta = getMeta(ws);
        if (!meta.isAlive) {
          logger.info("[WebRTC] Terminating unresponsive connection");
          void videoRoomManager.leave(ws);
          meta.distributedReleased = true;
          void releaseConnection({ connectionId: meta.connectionId, ip: meta.ip });
          untrackConnection(ws);
          return ws.terminate();
        }
        meta.isAlive = false;
        if (shouldRefreshDistributedLease(meta)) {
          void videoRoomManager.touch(ws);
          void touchConnection({ connectionId: meta.connectionId, ip: meta.ip, leaseMs: CONFIG.DISTRIBUTED_STATE_LEASE_MS });
        }
        ws.ping();
      });
    }, CONFIG.HEARTBEAT_INTERVAL_MS);

    heartbeatIntervalClassroom = setInterval(() => {
      wssClassroom.clients.forEach((ws) => {
        const meta = getMeta(ws);
        if (!meta.isAlive) {
          logger.info("[Classroom] Terminating unresponsive connection");
          void classroomRoomManager.leave(ws);
          meta.distributedReleased = true;
          void releaseConnection({ connectionId: meta.connectionId, ip: meta.ip });
          untrackConnection(ws);
          return ws.terminate();
        }
        meta.isAlive = false;
        if (shouldRefreshDistributedLease(meta)) {
          void classroomRoomManager.touch(ws);
          void touchConnection({ connectionId: meta.connectionId, ip: meta.ip, leaseMs: CONFIG.DISTRIBUTED_STATE_LEASE_MS });
        }
        ws.ping();
      });
    }, CONFIG.HEARTBEAT_INTERVAL_MS);
  }

  function parsePositiveInteger(value) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }

  async function getPrivatePairInfo(sessionId, senderId, recipientId) {
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      select: {
        teacherId: true,
        userId: true,
        participants: {
          where: { status: { not: "canceled" } },
          select: { userId: true },
        },
      },
    });

    if (!session) return { allowed: false, senderRole: null };

    const learnerIds = new Set(
      [session.userId, ...(session.participants || []).map((participant) => participant.userId)]
        .filter((id) => Number.isSafeInteger(Number(id)))
        .map((id) => Number(id))
    );
    const teacherId = Number(session.teacherId);
    const normalizedSenderId = Number(senderId);
    const normalizedRecipientId = Number(recipientId);

    if (!Number.isSafeInteger(normalizedSenderId) || !Number.isSafeInteger(normalizedRecipientId)) {
      return { allowed: false, senderRole: null };
    }

    const senderIsTeacher = normalizedSenderId === teacherId;
    const senderIsLearner = learnerIds.has(normalizedSenderId);

    if (senderIsTeacher && learnerIds.has(normalizedRecipientId)) {
      return { allowed: true, senderRole: "teacher" };
    }

    if (senderIsLearner && normalizedRecipientId === teacherId) {
      return { allowed: true, senderRole: "learner" };
    }

    return { allowed: false, senderRole: null };
  }

  async function routePrivateChatMessage(ws, roomManager, data) {
    const meta = getMeta(ws);
    const roomId = roomManager.getRoomId(ws);
    const sessionId = parsePositiveInteger(roomId);
    const messageId = typeof data?.messageId === "string" ? data.messageId.trim() : "";
    const recipientId = parsePositiveInteger(data?.recipientId);
    const senderId = parsePositiveInteger(meta.userId);

    if (!sessionId || !messageId || !recipientId || !senderId) {
      safeSend(ws, { type: MSG_TYPES.ERROR, code: "invalid_private_message" });
      return;
    }

    const row = await prisma.classroomMessage.findUnique({
      where: { id: messageId },
      select: {
        id: true,
        sessionId: true,
        senderId: true,
        recipientId: true,
        senderRole: true,
        senderName: true,
        body: true,
        visibility: true,
        createdAt: true,
      },
    });

    if (
      !row ||
      row.sessionId !== sessionId ||
      row.visibility !== "direct" ||
      Number(row.senderId) !== senderId ||
      Number(row.recipientId) !== recipientId
    ) {
      safeSend(ws, { type: MSG_TYPES.ERROR, code: "private_message_not_allowed" });
      return;
    }

    const pairInfo = await getPrivatePairInfo(sessionId, senderId, recipientId);
    if (!pairInfo.allowed) {
      safeSend(ws, { type: MSG_TYPES.ERROR, code: "private_message_not_allowed" });
      return;
    }

    roomManager.sendToUser(ws, recipientId, {
      type: MSG_TYPES.SIGNAL,
      signalType: "classroom-event",
      data: {
        type: "CHAT_MESSAGE",
        sessionId: String(sessionId),
        message: {
          id: row.id,
          type: "message",
          role: row.senderRole || "learner",
          name: row.senderName || "Participant",
          text: row.body,
          at: row.createdAt.toISOString(),
          senderId: row.senderId,
          recipientId: row.recipientId,
          visibility: "direct",
          isMine: false,
          deliveryStatus: "sent",
        },
      },
    });
  }

  async function routePrivateChatTyping(ws, roomManager, data) {
    const meta = getMeta(ws);
    const roomId = roomManager.getRoomId(ws);
    const sessionId = parsePositiveInteger(roomId);
    const recipientId = parsePositiveInteger(data?.recipientId);
    const senderId = parsePositiveInteger(meta.userId);

    if (!sessionId || !recipientId || !senderId) {
      return;
    }

    const pairInfo = await getPrivatePairInfo(sessionId, senderId, recipientId);
    if (!pairInfo.allowed) return;

    roomManager.sendToUser(ws, recipientId, {
      type: MSG_TYPES.SIGNAL,
      signalType: "classroom-event",
      data: {
        type: "CHAT_PRIVATE_TYPING",
        sessionId: String(sessionId),
        senderId,
        recipientId,
        role: pairInfo.senderRole,
        name: typeof data?.name === "string" ? data.name.slice(0, 160) : "Participant",
        isTyping: Boolean(data?.isTyping),
      },
    });
  }

  // Screen sharing goes browser to browser; these messages set up each
  // connection, so they go only to the one person they are for (they carry
  // network addresses). The sender is the authenticated socket user.
  const SCREEN_RTC_TARGETED = new Set([
    "SCREEN_RTC_REQUEST",
    "SCREEN_RTC_OFFER",
    "SCREEN_RTC_ANSWER",
    "SCREEN_RTC_CANDIDATE",
    "SCREEN_RTC_STOP_REQUEST",
  ]);
  const MAX_SDP_LENGTH = 100 * 1024;
  const MAX_CANDIDATE_LENGTH = 2048;
  const shortId = (value) => (typeof value === "string" && value.length <= 64 ? value : "");

  function routeScreenShareSignal(ws, roomManager, data) {
    const meta = getMeta(ws);
    const senderId = parsePositiveInteger(meta.userId);
    const recipientId = parsePositiveInteger(data?.to);
    const role = meta.classroomRole || "learner";
    if (!senderId || !recipientId || recipientId === senderId) return;
    if (data.type === "SCREEN_RTC_STOP_REQUEST" && !isPrivilegedClassroomRole(role)) return;

    const payload = {
      type: data.type,
      shareId: shortId(data.shareId),
      peer: shortId(data.peer),
      toPeer: shortId(data.toPeer),
      to: recipientId,
      _from: { userId: senderId, role },
    };
    if (data.type === "SCREEN_RTC_OFFER" || data.type === "SCREEN_RTC_ANSWER") {
      if (typeof data.sdp !== "string" || !data.sdp || data.sdp.length > MAX_SDP_LENGTH) return;
      payload.sdp = data.sdp;
    }
    // Network routes found after the offer/answer ("trickle ICE").
    if (data.type === "SCREEN_RTC_CANDIDATE") {
      const candidate = data.candidate;
      if (!candidate || typeof candidate.candidate !== "string" || candidate.candidate.length > MAX_CANDIDATE_LENGTH) return;
      const lineIndex = Number(candidate.sdpMLineIndex);
      payload.candidate = {
        candidate: candidate.candidate,
        sdpMid: typeof candidate.sdpMid === "string" ? candidate.sdpMid.slice(0, 32) : null,
        sdpMLineIndex: Number.isInteger(lineIndex) && lineIndex >= 0 && lineIndex < 64 ? lineIndex : null,
      };
    }

    roomManager.sendToUser(ws, recipientId, {
      type: MSG_TYPES.SIGNAL,
      signalType: "classroom-event",
      data: payload,
    });
  }

  wssPrep.on("close", () => {
    if (heartbeatIntervalPrep) clearInterval(heartbeatIntervalPrep);
  });

  wssClassroom.on("close", () => {
    if (heartbeatIntervalClassroom) clearInterval(heartbeatIntervalClassroom);
  });

  function createMessageHandler(roomManager, channelName, options = {}) {
    const { authorizeJoin = null } = options;

    return async (ws, raw) => {
      const meta = getMeta(ws);
      if (CONFIG.RATE_LIMIT_ENABLED) {
        // Per-socket, in-process limiter: no network round-trip per message.
        if (!meta.messageRateLimiter) {
          meta.messageRateLimiter = createLocalRateLimiter({
            limit: CONFIG.RATE_LIMIT_MAX_MESSAGES,
            windowMs: CONFIG.RATE_LIMIT_WINDOW_MS,
          });
        }
        if (!meta.messageRateLimiter.consume()) {
          safeSend(ws, { type: MSG_TYPES.ERROR, message: "Rate limit exceeded" });
          return;
        }
      }

      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        safeSend(ws, { type: MSG_TYPES.ERROR, message: "Invalid JSON" });
        return;
      }

      if (!msg || !msg.type) {
        safeSend(ws, {
          type: MSG_TYPES.ERROR,
          message: "Missing message type",
        });
        return;
      }

      switch (msg.type) {
        // Clients check their connection is alive: answer right away so a
        // silently dead socket (network change, sleep) is noticed quickly.
        case MSG_TYPES.PING: {
          getMeta(ws).isAlive = true;
          safeSend(ws, {
            type: MSG_TYPES.PONG,
            ts: Number.isFinite(Number(msg.ts)) ? Number(msg.ts) : Date.now(),
          });
          return;
        }

        case MSG_TYPES.JOIN: {
          const { roomId } = msg;
          const validation = validateRoomId(roomId);
          if (!validation.valid) {
            safeSend(ws, { type: MSG_TYPES.ERROR, message: validation.reason });
            return;
          }

          let authorizationRole = null;
          if (typeof authorizeJoin === "function") {
            const meta = getMeta(ws);
            const authorization = await authorizeJoin({
              roomId,
              userId: meta.userId,
              ws,
            });

            if (!authorization.allowed) {
              logger.warn(
                {
                  roomId,
                  userId: meta.userId,
                  reason: authorization.reason,
                },
                `[${channelName}] Forbidden room join`
              );
              safeSend(ws, {
                type: MSG_TYPES.ERROR,
                code: authorization.reason || "forbidden_classroom_room",
                message:
                  authorization.reason === "classroom_admission_required"
                    ? "Waiting for teacher admission"
                    : authorization.reason === "classroom_ended"
                      ? "This classroom session has ended"
                      : "Forbidden",
              });
              try {
                ws.close(1008, "Forbidden");
              } catch {
                // Ignore close errors.
              }
              return;
            }
            authorizationRole = authorization.role || null;
          }

          if (channelName === "Classroom") {
            const meta = getMeta(ws);
            // Auth-disabled (local dev) joins have no authenticated role.
            meta.classroomRole =
              authorizationRole ?? (CONFIG.AUTH_ENABLED ? "learner" : "teacher");
          }

          await roomManager.join(ws, roomId);
          break;
        }

        case MSG_TYPES.LEAVE: {
          await roomManager.leave(ws);
          break;
        }

        case MSG_TYPES.SIGNAL: {
          const roomId = roomManager.getRoomId(ws);
          if (!roomId) {
            safeSend(ws, { type: MSG_TYPES.ERROR, message: "Not in a room" });
            return;
          }

          const signalValidation = validateSignalPayload(msg);
          if (!signalValidation.valid) {
            safeSend(ws, {
              type: MSG_TYPES.ERROR,
              message: signalValidation.reason,
            });
            return;
          }

          if (channelName === "Classroom") {
            const classroomEvents =
              msg.data?.type === "BATCH" && Array.isArray(msg.data.events)
                ? msg.data.events
                : [msg.data];
            const publicEvents = [];

            for (const event of classroomEvents) {
              if (event?.type === "CHAT_PRIVATE_MESSAGE") {
                await routePrivateChatMessage(ws, roomManager, event);
              } else if (event?.type === "CHAT_PRIVATE_TYPING") {
                await routePrivateChatTyping(ws, roomManager, event);
              } else if (SCREEN_RTC_TARGETED.has(event?.type)) {
                routeScreenShareSignal(ws, roomManager, event);
              } else {
                publicEvents.push(event);
              }
            }

            if (!publicEvents.length) return;

            const senderMeta = getMeta(ws);
            const allowedEvents = await filterClassroomEvents(publicEvents, {
              sessionId: parsePositiveInteger(roomId),
              sender: {
                userId: parsePositiveInteger(senderMeta.userId),
                role: senderMeta.classroomRole || "learner",
              },
              prismaClient: prisma,
              onDrop: (event, reason, err) => {
                logger.warn(
                  {
                    roomId,
                    userId: senderMeta.userId,
                    role: senderMeta.classroomRole,
                    eventType: event?.type,
                    reason,
                    err,
                  },
                  `[${channelName}] Dropped classroom event`
                );
              },
            });

            // Removals go only to the removed learner, then their sockets are
            // closed. The REST lobby/deny call must already have persisted it.
            const broadcastEvents = [];
            for (const event of allowedEvents) {
              if (event.type !== "MODERATION_REMOVE") {
                broadcastEvents.push(event);
                continue;
              }
              const classroomSessionId = parsePositiveInteger(roomId);
              let persisted = false;
              try {
                persisted = await isRemovalPersisted(event, {
                  sessionId: classroomSessionId,
                  prismaClient: prisma,
                });
              } catch (err) {
                logger.warn({ err, roomId }, `[${channelName}] Removal lookup failed`);
              }
              if (!persisted) {
                safeSend(ws, { type: MSG_TYPES.ERROR, code: "removal_not_persisted" });
                continue;
              }
              roomManager.sendToUser(ws, event.targetUserId, {
                type: MSG_TYPES.SIGNAL,
                signalType: msg.signalType,
                data: event,
              });
              const targetUserId = event.targetUserId;
              setTimeout(() => {
                roomManager.disconnectUser(ws, targetUserId);
              }, REMOVAL_DISCONNECT_DELAY_MS);
            }

            if (!broadcastEvents.length) return;

            roomManager.broadcast(ws, {
              type: MSG_TYPES.SIGNAL,
              signalType: msg.signalType,
              data:
                broadcastEvents.length === 1
                  ? broadcastEvents[0]
                  : { type: "BATCH", events: broadcastEvents },
            });
            return;
          }

          roomManager.broadcast(ws, {
            type: MSG_TYPES.SIGNAL,
            signalType: msg.signalType,
            data: msg.data,
          });
          break;
        }

        default:
          logger.debug({ type: msg.type }, `[${channelName}] Unknown message type`);
          break;
      }
    };
  }

  function createConnectionHandler(roomManager, channelName, messageHandler) {
    return (ws, request) => {
      const ip = getClientIP(request);
      const meta = getMeta(ws);
      meta.ip = ip;

      logger.info({ ip }, `[${channelName}] Client connected`);

      trackConnection(ws, ip);
      meta.connectionId = request.__distributedConnectionId || randomUUID();

      const releaseDistributedConnection = () => {
        if (meta.distributedReleased) return;
        meta.distributedReleased = true;
        void releaseConnection({ connectionId: meta.connectionId, ip });
      };

      if (CONFIG.HEARTBEAT_ENABLED) {
        meta.isAlive = true;
        ws.on("pong", () => {
          meta.isAlive = true;
        });
      }

      // Handle this socket's messages strictly in order: the join is
      // authorised asynchronously, and events sent right after it must not
      // overtake it (they were rejected as "Not in a room").
      const messageQueue = createSerialQueue({
        onError: (err) => {
          logger.error({ err, ip }, `[${channelName}] Message handler failed`);
          safeSend(ws, { type: MSG_TYPES.ERROR, message: "Server error" });
        },
      });

      ws.on("message", (raw) => {
        if (raw.length > CONFIG.MAX_MESSAGE_SIZE_BYTES) {
          safeSend(ws, { type: MSG_TYPES.ERROR, message: "Message too large" });
          return;
        }
        if (!messageQueue.run(() => messageHandler(ws, raw))) {
          safeSend(ws, { type: MSG_TYPES.ERROR, message: "Rate limit exceeded" });
        }
      });

      ws.on("close", () => {
        void roomManager.leave(ws);
        releaseDistributedConnection();
        untrackConnection(ws);
        logger.info({ ip }, `[${channelName}] Client disconnected`);
      });

      ws.on("error", (err) => {
        logger.error({ err, ip }, `[${channelName}] WebSocket error`);
        void roomManager.leave(ws);
        releaseDistributedConnection();
        untrackConnection(ws);
        try {
          ws.terminate();
        } catch {
          // Ignore termination errors
        }
      });
    };
  }

  const prepMessageHandler = createMessageHandler(videoRoomManager, "WebRTC");
  const classroomMessageHandler = createMessageHandler(
    classroomRoomManager,
    "Classroom",
    { authorizeJoin: authorizeClassroomJoin }
  );

  wssPrep.on(
    "connection",
    createConnectionHandler(videoRoomManager, "WebRTC", prepMessageHandler)
  );

  wssClassroom.on(
    "connection",
    createConnectionHandler(classroomRoomManager, "Classroom", classroomMessageHandler)
  );

  httpServer.on("upgrade", async (request, socket, head) => {
    if (request.__wsHandled) {
      return;
    }

    const ip = getClientIP(request);

    let pathname = "/";
    try {
      const url = new URL(request.url || "", "http://localhost");
      pathname = url.pathname || "/";
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\\r\\n\\r\\n");
      socket.destroy();
      return;
    }

    if (isDraining) {
      socket.write("HTTP/1.1 503 Service Unavailable\\r\\n\\r\\n");
      socket.destroy();
      return;
    }

    if (pathname !== "/ws/prep" && pathname !== "/ws/classroom") {
      socket.destroy();
      return;
    }

    const connectionCheck = canAcceptConnection(ip);
    if (!connectionCheck.allowed) {
      logger.warn(
        { ip, reason: connectionCheck.reason },
        "[Security] Connection rejected"
      );
      socket.write("HTTP/1.1 503 Service Unavailable\\r\\n\\r\\n");
      socket.destroy();
      return;
    }

    const authResult = await authenticateConnection(request);
    if (!authResult.authenticated) {
      logger.warn(
        { ip, reason: authResult.reason },
        "[Security] Authentication failed"
      );
      socket.write("HTTP/1.1 401 Unauthorized\\r\\n\\r\\n");
      socket.destroy();
      return;
    }

    const originAllowed = validateOrigin(request);
    if (!originAllowed && authResult.authSource !== "token") {
      logger.warn(
        { ip, origin: request.headers.origin },
        "[Security] Origin validation failed"
      );
      socket.write("HTTP/1.1 403 Forbidden\\r\\n\\r\\n");
      socket.destroy();
      return;
    }
    if (!originAllowed && authResult.authSource === "token") {
      logger.info(
        { ip, origin: request.headers.origin },
        "[Security] Origin bypass allowed for token-authenticated WebSocket"
      );
    }

    const distributedConnectionId = randomUUID();
    const distributedCheck = await acquireConnection({
      connectionId: distributedConnectionId,
      ip,
      maxTotal: CONFIG.MAX_CONNECTIONS_TOTAL,
      maxPerIp: CONFIG.MAX_CONNECTIONS_PER_IP,
      leaseMs: CONFIG.DISTRIBUTED_STATE_LEASE_MS,
    });
    if (!distributedCheck.allowed) {
      logger.warn({ ip, reason: distributedCheck.reason }, "[Security] Distributed connection capacity rejected");
      socket.write("HTTP/1.1 503 Service Unavailable\\r\\n\\r\\n");
      socket.destroy();
      return;
    }

    const wss = pathname === "/ws/prep" ? wssPrep : wssClassroom;

    request.__wsHandled = true;
    request.__distributedConnectionId = distributedConnectionId;
    wss.handleUpgrade(request, socket, head, (ws) => {
      const meta = getMeta(ws);
      meta.userId = authResult.userId;
      meta.authSource = authResult.authSource;
      wss.emit("connection", ws, request);
    });
  });

  const shutdown = (signal) => {
    isDraining = true;

    logger.info({ signal }, "[Server] Graceful shutdown initiated");

    if (heartbeatIntervalPrep) {
      clearInterval(heartbeatIntervalPrep);
    }

    if (heartbeatIntervalClassroom) {
      clearInterval(heartbeatIntervalClassroom);
    }

    const closePromises = [];

    const closeConnection = (ws, channelName) => {
      return new Promise((resolve) => {
        try {
          ws.close(1001, "Server shutting down");
          setTimeout(() => {
            if (ws.readyState !== WebSocket.CLOSED) {
              ws.terminate();
            }
            resolve();
          }, 1000);
        } catch {
          resolve();
        }
      });
    };

    wssPrep.clients.forEach((ws) => {
      closePromises.push(closeConnection(ws, "WebRTC"));
    });

    wssClassroom.clients.forEach((ws) => {
      closePromises.push(closeConnection(ws, "Classroom"));
    });

    Promise.all(closePromises).then(() => {
      logger.info("[Server] All WebSocket connections closed");
      wssPrep.close();
      wssClassroom.close();
    });
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  const getStats = () => ({
    totalConnections: getTotalConnections(),
    videoRooms: videoRoomManager.getRoomCount(),
    classroomRooms: classroomRoomManager.getRoomCount(),
    prepClients: wssPrep.clients.size,
    classroomClients: wssClassroom.clients.size,
  });

  if (!CONFIG.AUTH_ENABLED) {
    logger.warn(
      "[Security] WebSocket auth is disabled (WS_AUTH_ENABLED=false). This should never be used in production."
    );
  }

  if (CONFIG.ALLOWED_ORIGINS.length === 0) {
    logger.warn(
      "[Security] WebSocket origin allowlist is empty. Set WS_ALLOWED_ORIGINS or ALLOWED_ORIGINS."
    );
  }

  logger.info("[WebRTC] Signaling server ready at /ws/prep");
  logger.info("[Classroom] Signaling server ready at /ws/classroom");

  return {
    wssPrep,
    wssClassroom,
    videoRoomManager,
    classroomRoomManager,
    getStats,
    shutdown,
    CONFIG,
  };
}

export { setupWebRtcSignaling };
