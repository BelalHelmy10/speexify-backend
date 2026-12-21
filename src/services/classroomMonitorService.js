// Presence is an approximate, client-reported signal, not attendance.
const TTL_MS = 75_000;
const ISSUE_TTL_MS = 15 * 60_000;
const EVENTS = new Set(["jitsi_initializing", "join_delayed", "conference_joined", "presence_heartbeat", "conference_left", "connection_failed", "camera_error", "microphone_error", "camera_recovered", "microphone_recovered", "ready_check_opened", "ready_check_heartbeat", "ready_check_join"]);
const REASONS = new Set(["video_access_denied", "media_transport_timeout", "network_offline", "peer_connection_failure", "jitsi_connection_error", "jitsi_fatal_error", "initialization_error", "conference_left"]);
// Why a camera or microphone can't be used (lib/mediaAccess.mjs on the website).
const DEVICE_CAUSES = new Set(["blocked", "dismissed", "system", "in_use", "missing", "inapp", "unsupported", "unknown"]);
// "Chrome · Android", "Instagram app · iPhone": short, and nothing else.
const DEVICE_LABEL = /^[\p{L}\p{N} .·()+_-]{1,60}$/u;
const READY_CHECK_EVENTS = new Set(["ready_check_opened", "ready_check_heartbeat", "ready_check_join"]);
let lastCleanup = 0;

/** The monitor's state and issue for one classroom event (null: not stored). */
export function signalFor({ event, reason, cause, device }) {
  if (!EVENTS.has(event)) return null;
  const state = event === "conference_joined" || event === "presence_heartbeat" ? "joined"
    : event === "conference_left" ? "left"
    : event === "connection_failed" ? "failed"
    : event === "jitsi_initializing" || event === "join_delayed" ? "connecting"
    : READY_CHECK_EVENTS.has(event) ? "checking" : "device";
  const issue = event === "connection_failed" ? (REASONS.has(reason) ? reason : "connection_failed")
    : ["join_delayed", "camera_error", "microphone_error"].includes(event) ? event : null;
  const isDeviceIssue = issue === "camera_error" || issue === "microphone_error";
  const issueCause = isDeviceIssue && DEVICE_CAUSES.has(cause) ? cause : null;
  const label = typeof device === "string" ? device.trim() : "";
  const issueDevice = isDeviceIssue && DEVICE_LABEL.test(label) ? label : null;
  return { state, issue, issueCause, issueDevice };
}

export async function recordClassroomSignal(prisma, { sessionId, userId, clientId, sequence, event, reason, cause, device }) {
  if (!EVENTS.has(event) || !/^[a-zA-Z0-9-]{8,80}$/.test(clientId || "") || !Number.isSafeInteger(sequence) || sequence < 1 || sequence > 10000000) return;
  const { state, issue, issueCause, issueDevice } = signalFor({ event, reason, cause, device });
  await prisma.$executeRaw`
    INSERT INTO "ClassroomMonitorSignal" ("sessionId", "userId", "clientId", "sequence", "state", "issue", "issueCause", "issueDevice", "issueAt", "updatedAt")
    VALUES (${sessionId}, ${userId}, ${clientId}, ${sequence}, ${state}, ${issue}, ${issueCause}, ${issueDevice}, CASE WHEN ${issue}::text IS NULL THEN NULL ELSE NOW() END, NOW())
    ON CONFLICT ("sessionId", "userId", "clientId") DO UPDATE SET
      "sequence" = EXCLUDED."sequence",
      "state" = CASE WHEN EXCLUDED."state" = 'device' THEN "ClassroomMonitorSignal"."state" ELSE EXCLUDED."state" END,
      "issue" = CASE WHEN EXCLUDED."issue" IS NOT NULL THEN EXCLUDED."issue" WHEN (EXCLUDED."state" IN ('joined', 'connecting') AND ${event} <> 'presence_heartbeat') OR (${event} = 'camera_recovered' AND "ClassroomMonitorSignal"."issue" = 'camera_error') OR (${event} = 'microphone_recovered' AND "ClassroomMonitorSignal"."issue" = 'microphone_error') THEN NULL ELSE "ClassroomMonitorSignal"."issue" END,
      "issueCause" = CASE WHEN EXCLUDED."issue" IS NOT NULL THEN EXCLUDED."issueCause" WHEN (EXCLUDED."state" IN ('joined', 'connecting') AND ${event} <> 'presence_heartbeat') OR (${event} = 'camera_recovered' AND "ClassroomMonitorSignal"."issue" = 'camera_error') OR (${event} = 'microphone_recovered' AND "ClassroomMonitorSignal"."issue" = 'microphone_error') THEN NULL ELSE "ClassroomMonitorSignal"."issueCause" END,
      "issueDevice" = CASE WHEN EXCLUDED."issue" IS NOT NULL THEN EXCLUDED."issueDevice" WHEN (EXCLUDED."state" IN ('joined', 'connecting') AND ${event} <> 'presence_heartbeat') OR (${event} = 'camera_recovered' AND "ClassroomMonitorSignal"."issue" = 'camera_error') OR (${event} = 'microphone_recovered' AND "ClassroomMonitorSignal"."issue" = 'microphone_error') THEN NULL ELSE "ClassroomMonitorSignal"."issueDevice" END,
      "issueAt" = CASE WHEN EXCLUDED."issue" IS NOT NULL THEN NOW() WHEN (EXCLUDED."state" IN ('joined', 'connecting') AND ${event} <> 'presence_heartbeat') OR (${event} = 'camera_recovered' AND "ClassroomMonitorSignal"."issue" = 'camera_error') OR (${event} = 'microphone_recovered' AND "ClassroomMonitorSignal"."issue" = 'microphone_error') THEN NULL ELSE "ClassroomMonitorSignal"."issueAt" END,
      "updatedAt" = NOW()
    WHERE "ClassroomMonitorSignal"."sequence" < EXCLUDED."sequence"`;
  if (Date.now() - lastCleanup > 60 * 60_000) {
    lastCleanup = Date.now();
    void prisma.$executeRaw`DELETE FROM "ClassroomMonitorSignal" WHERE "updatedAt" < NOW() - INTERVAL '7 days'`.catch(() => { lastCleanup = 0; });
  }
}

export function describeParticipant(signals, lobby, now = Date.now()) {
  const sorted = [...signals].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  const fresh = row => now - new Date(row.updatedAt).getTime() <= TTL_MS;
  const joined = sorted.find(row => row.state === "joined" && fresh(row));
  const current = joined || sorted.find(row => fresh(row)) || sorted[0];
  const issue = current?.issue && current.issueAt && now - new Date(current.issueAt).getTime() <= ISSUE_TTL_MS ? current : null;
  let status = "not_detected";
  if (joined) status = "joined";
  else if (current && fresh(current) && current.state === "connecting") status = "connecting";
  // On the ready check: testing camera and microphone before joining.
  else if (current && fresh(current) && current.state === "checking") status = "checking";
  else if (current && current.state === "failed" && now - new Date(current.updatedAt).getTime() <= ISSUE_TTL_MS) status = "issue";
  else if (lobby?.status === "WAITING" && (!current || new Date(lobby.updatedAt) > new Date(current.updatedAt))) status = "waiting_requested";
  else if (current) status = "not_current";
  return {
    status,
    lastSeen: current?.updatedAt || lobby?.updatedAt || null,
    issue: issue?.issue || null,
    issueCause: issue?.issueCause || null,
    issueDevice: issue?.issueDevice || null,
    issueAt: issue?.issueAt || null,
  };
}

export { TTL_MS };
