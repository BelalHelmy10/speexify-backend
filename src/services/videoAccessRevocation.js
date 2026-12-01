// src/services/videoAccessRevocation.js
//
// Tells the video server that a learner was removed from a lesson, so the
// video token they already have stops working (see
// deploy/jitsi/access-control). Without JITSI_ACCESS_URL this does nothing:
// the backend still refuses them new tokens, but an old one works until it
// expires.

import crypto from "node:crypto";
import { JITSI_ACCESS_URL, JITSI_APP_ID, JITSI_APP_SECRET } from "../config/env.js";
import { logger } from "../lib/logger.js";
import { buildClassroomRoomName, buildScreenRoomName } from "./jitsiTokenService.js";

const REQUEST_TTL_SECONDS = 60;
const REQUEST_TIMEOUT_MS = 4000;
const RETRY_DELAYS_MS = [500, 2000, 8000];
// A join that was approved just before the removal may be signed just after.
const CUTOFF_MARGIN_SECONDS = 2;

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * The audience differs from participant tokens' and there is no `room` claim,
 * so a participant's token cannot remove anyone and this cannot join a call.
 */
export function signRemovalRequest(
  { room, userId, cutoff },
  { secret = JITSI_APP_SECRET, appId = JITSI_APP_ID, now = Date.now() } = {}
) {
  if (!secret) throw new Error("JITSI_APP_SECRET is not configured");
  const issuedAt = Math.floor(now / 1000);
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    aud: "speexify-access",
    iss: appId,
    iat: issuedAt,
    exp: issuedAt + REQUEST_TTL_SECONDS,
    target_room: room,
    target_user: String(userId),
    cutoff,
  })}`;
  return `${body}.${crypto.createHmac("sha256", secret).update(body).digest("base64url")}`;
}

/** The call and the shared screen are separate rooms, each with its own token. */
function roomsFor(sessionId) {
  return [buildClassroomRoomName(sessionId), buildScreenRoomName(sessionId)].filter(Boolean);
}

/**
 * Resolves to "disabled", "removed" or "failed"; never throws, so a video
 * server problem cannot stop the removal itself. Each attempt is signed
 * again, but the cutoff stays at the moment of the removal: a late retry must
 * not refuse someone the teacher has let back in since.
 */
export async function revokeVideoAccess(
  { sessionId, userId },
  {
    url = JITSI_ACCESS_URL,
    secret = JITSI_APP_SECRET,
    roomNamesFor = roomsFor,
    fetchImpl = fetch,
    retryDelaysMs = RETRY_DELAYS_MS,
    log = logger,
    now = Date.now(),
  } = {}
) {
  if (!url || !secret) return "disabled";
  const cutoff = Math.floor(now / 1000) + CUTOFF_MARGIN_SECONDS;

  async function removeFrom(room) {
    let reason = "";
    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt - 1]));
      try {
        const response = await fetchImpl(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${signRemovalRequest({ room, userId, cutoff }, { secret })}` },
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        // Without the module, the video server may answer with a web page.
        const body = response.ok ? await response.json().catch(() => null) : null;
        if (body?.ok === true) return true;
        reason = `status ${response.status}`;
      } catch (err) {
        reason = err?.name || "request failed";
      }
    }
    log.error({ sessionId, userId, reason }, "Video access could not be removed; the old token may still work");
    return false;
  }

  const results = await Promise.all(roomNamesFor(sessionId).map(removeFrom));
  return results.every(Boolean) ? "removed" : "failed";
}
