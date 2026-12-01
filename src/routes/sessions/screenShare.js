// src/routes/sessions/screenShare.js
//
// GET /api/sessions/:id/screen-share/ice
// ICE servers for the classroom's browser-to-browser screen sharing, for
// classroom members the classroom socket would also admit.
//
// GET /api/sessions/:id/screen-share/room
// The video-server room that carries a shared screen when a lesson has more
// than one viewer. `{ enabled: false }` means "share directly".

import { Router, prisma, requireAuth, logger } from "./_shared.js";
import { createClassroomJoinAuthorizer } from "../../webrtcSignaling/classroomAuthorization.js";
import { buildIceServers } from "../../services/iceServers.js";
import { buildScreenRoomName, getJitsiDomain, signJitsiToken } from "../../services/jitsiTokenService.js";

const router = Router();
// Clients fetch again well before TURN credentials expire.
const REFRESH_AFTER_SECONDS = 30 * 60;
const authorizeJoin = createClassroomJoinAuthorizer({ authEnabled: true });

export function createIceServersHandler({ authorize = authorizeJoin, build = buildIceServers } = {}) {
  return async function iceServersHandler(req, res) {
    res.set("Cache-Control", "no-store");
    try {
      const userId = Number(req.viewUserId || req.user?.id);
      const authorization = await authorize({ roomId: String(req.params.id || ""), userId });
      if (!authorization.allowed) {
        return res.status(403).json({ error: "Screen sharing is not available", code: authorization.reason });
      }
      return res.json({ iceServers: build(authorization.userId), refreshAfterSeconds: REFRESH_AFTER_SECONDS });
    } catch (err) {
      logger.error({ err }, "GET /sessions/:id/screen-share/ice failed");
      return res.status(500).json({ error: "Failed to prepare screen sharing" });
    }
  };
}

export function createScreenRoomHandler({
  authorize = authorizeJoin,
  prismaClient = prisma,
  roomNameFor = buildScreenRoomName,
  signToken = signJitsiToken,
  domain = getJitsiDomain,
} = {}) {
  return async function screenRoomHandler(req, res) {
    res.set("Cache-Control", "no-store");
    try {
      const userId = Number(req.viewUserId || req.user?.id);
      const authorization = await authorize({ roomId: String(req.params.id || ""), userId });
      if (!authorization.allowed) {
        return res.status(403).json({ error: "Screen sharing is not available", code: authorization.reason });
      }
      // Without tokens anyone could join the room, so it is not used.
      const roomName = roomNameFor(authorization.sessionId);
      if (!roomName) return res.json({ enabled: false });

      const user = await prismaClient.user.findUnique({
        where: { id: authorization.userId },
        select: { name: true },
      });
      const jwt = signToken({
        room: roomName,
        user: { id: authorization.userId, name: user?.name || "Participant" },
        // Nobody needs to control this room: clients only show the presenter
        // named in the classroom's own, server-stamped announcement.
        moderator: false,
      });
      return res.json({ enabled: true, domain: domain(), roomName, jwt });
    } catch (err) {
      logger.error({ err }, "GET /sessions/:id/screen-share/room failed");
      return res.status(500).json({ error: "Failed to prepare screen sharing" });
    }
  };
}

router.get("/sessions/:id/screen-share/room", requireAuth, createScreenRoomHandler());
router.get("/sessions/:id/screen-share/ice", requireAuth, createIceServersHandler());

export default router;
