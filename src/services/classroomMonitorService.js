// Presence is an approximate, client-reported signal, not attendance.
const TTL_MS = 75_000;
const ISSUE_TTL_MS = 15 * 60_000;
const EVENTS = new Set(["jitsi_initializing", "join_delayed", "conference_joined", "presence_heartbeat", "conference_left", "connection_failed", "camera_error", "microphone_error", "camera_recovered", "microphone_recovered"]);
const REASONS = new Set(["video_access_denied", "media_transport_timeout", "network_offline", "peer_connection_failure", "jitsi_connection_error", "jitsi_fatal_error", "initialization_error", "conference_left"]);
let lastCleanup = 0;

export async function recordClassroomSignal(prisma, { sessionId, userId, clientId, sequence, event, reason }) {
  if (!EVENTS.has(event) || !/^[a-zA-Z0-9-]{8,80}$/.test(clientId || "") || !Number.isSafeInteger(sequence) || sequence < 1 || sequence > 10000000) return;
  const state = event === "conference_joined" || event === "presence_heartbeat" ? "joined"
    : event === "conference_left" ? "left"
    : event === "connection_failed" ? "failed"
    : event === "jitsi_initializing" || event === "join_delayed" ? "connecting" : "device";
  const issue = event === "connection_failed" ? (REASONS.has(reason) ? reason : "connection_failed")
    : ["join_delayed", "camera_error", "microphone_error"].includes(event) ? event : null;
  await prisma.$executeRaw`
    INSERT INTO "ClassroomMonitorSignal" ("sessionId", "userId", "clientId", "sequence", "state", "issue", "issueAt", "updatedAt")
    VALUES (${sessionId}, ${userId}, ${clientId}, ${sequence}, ${state}, ${issue}, CASE WHEN ${issue}::text IS NULL THEN NULL ELSE NOW() END, NOW())
    ON CONFLICT ("sessionId", "userId", "clientId") DO UPDATE SET
      "sequence" = EXCLUDED."sequence",
      "state" = CASE WHEN EXCLUDED."state" = 'device' THEN "ClassroomMonitorSignal"."state" ELSE EXCLUDED."state" END,
      "issue" = CASE WHEN EXCLUDED."issue" IS NOT NULL THEN EXCLUDED."issue" WHEN (EXCLUDED."state" IN ('joined', 'connecting') AND ${event} <> 'presence_heartbeat') OR (${event} = 'camera_recovered' AND "ClassroomMonitorSignal"."issue" = 'camera_error') OR (${event} = 'microphone_recovered' AND "ClassroomMonitorSignal"."issue" = 'microphone_error') THEN NULL ELSE "ClassroomMonitorSignal"."issue" END,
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
  else if (current && current.state === "failed" && now - new Date(current.updatedAt).getTime() <= ISSUE_TTL_MS) status = "issue";
  else if (lobby?.status === "WAITING" && (!current || new Date(lobby.updatedAt) > new Date(current.updatedAt))) status = "waiting_requested";
  else if (current) status = "not_current";
  return { status, lastSeen: current?.updatedAt || lobby?.updatedAt || null, issue: issue?.issue || null, issueAt: issue?.issueAt || null };
}

export { TTL_MS };
