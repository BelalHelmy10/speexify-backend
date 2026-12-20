// Join and leave times for learners who use the Speexify app.
//
// The admin views (absences, a session's activity) show when each person
// joined and left, from SessionActivityEvent rows the website writes when
// someone clicks into or out of a lesson. The app doesn't click a link: it
// reports entering and leaving the lesson as classroom events instead
// (usePresenceReport, client ids starting "app-"). Those are written here as
// the same join and leave rows, so app joins show beside website joins.

const APP_CLIENT = /^app-[a-z0-9-]{4,60}$/i;

/** The join or leave row for one app classroom event, or null for anything else. */
export function appActivityFor({ clientId, sequence, event }) {
  if (typeof clientId !== "string" || !APP_CLIENT.test(clientId)) return null;
  // Starting the call: one join per visit to the lesson (reconnects reuse it).
  if (event === "jitsi_initializing") return { action: "join", eventId: `${clientId}-join` };
  if (event === "conference_left") return { action: "leave", eventId: `${clientId}-leave-${Math.max(0, Number(sequence) || 0)}` };
  return null;
}

export async function recordAppSessionActivity(db, { sessionId, userId, clientId, sequence, event, now = new Date() }) {
  const activity = appActivityFor({ clientId, sequence, event });
  if (!activity) return false;
  await db.$executeRaw`INSERT INTO "SessionActivityEvent" ("eventId", "sessionId", "userId", "action", "occurredAt") VALUES (${activity.eventId}, ${sessionId}, ${userId}, ${activity.action}, ${now}) ON CONFLICT ("eventId") DO NOTHING`;
  return true;
}
