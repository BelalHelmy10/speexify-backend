// Google, only as far as Speexify needs it: connect one Google account, make,
// change or remove a calendar event that carries a Google Meet link, and open
// that link to whoever has it. Requests go straight to Google's documented web
// addresses.
import crypto from "node:crypto";
import { normalizeMeetUrl } from "./backupMeetingService.js";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const MEET_URL = "https://meet.googleapis.com/v2";
// Only events on calendars this account owns, and the settings of its calls,
// plus which account it is.
export const EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events.owned";
export const MEET_SCOPE = "https://www.googleapis.com/auth/meetings.space.settings";
const SCOPES = ["openid", "email", EVENTS_SCOPE, MEET_SCOPE];
const TIMEOUT_MS = 12_000;

/**
 * kind says what to do about it:
 *   reconnect  the account is no longer connected; an admin must connect again
 *   setup      Google Calendar or Meet isn't switched on for the Google project
 *   refused    Google won't let this account open its calls to everyone
 *   busy       Google asks us to slow down
 *   gone       the event no longer exists
 *   exists     an event with this id is already there
 *   other      try again later
 */
export class GoogleMeetError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "GoogleMeetError";
    this.kind = kind;
  }
}

function redirectUrl() {
  const explicit = String(process.env.GOOGLE_MEET_REDIRECT_URL || "").trim();
  if (explicit) return explicit;
  return `${String(process.env.FRONTEND_URL || "https://www.speexify.com").trim().replace(/\/+$/, "")}/admin/google-meet`;
}

export function googleMeetConfiguration() {
  const clientId = String(process.env.GOOGLE_MEET_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.GOOGLE_MEET_CLIENT_SECRET || "").trim();
  return { enabled: Boolean(clientId && clientSecret), clientId, clientSecret, redirectUrl: redirectUrl() };
}

export function newConnection() {
  const verifier = crypto.randomBytes(48).toString("base64url");
  return {
    state: crypto.randomBytes(24).toString("base64url"),
    verifier,
    challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
  };
}

export function connectUrl({ state, challenge }) {
  const config = googleMeetConfiguration();
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUrl,
    response_type: "code",
    scope: SCOPES.join(" "),
    // A lasting permission, given again on every connect.
    access_type: "offline",
    prompt: "consent select_account",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

async function ask(fetchImpl, url, options) {
  try {
    const response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await response.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* not JSON: the status says enough */ }
    return { status: response.status, ok: response.ok, body };
  } catch (err) {
    throw new GoogleMeetError("other", `Google could not be reached (${err?.name || "error"})`);
  }
}

function askToken(fetchImpl, fields) {
  const { clientId, clientSecret } = googleMeetConfiguration();
  return ask(fetchImpl, TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...fields }).toString(),
  });
}

// The token came straight from Google over https, so it is read, not verified.
function emailFromIdToken(idToken) {
  try {
    const claims = JSON.parse(Buffer.from(String(idToken).split(".")[1], "base64url").toString("utf8"));
    return typeof claims.email === "string" ? claims.email.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** The end of connecting: the lasting permission and whose account it is. */
export async function finishConnection({ code, verifier, fetchImpl = fetch }) {
  const { ok, body } = await askToken(fetchImpl, {
    grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: googleMeetConfiguration().redirectUrl,
  });
  if (!ok) throw new GoogleMeetError("reconnect", `Google did not accept the connection (${body?.error || "error"})`);
  // Google lets people untick a permission on its screen.
  const given = String(body?.scope || "").split(" ");
  if (![EVENTS_SCOPE, MEET_SCOPE].every((scope) => given.includes(scope))) {
    throw new GoogleMeetError("scope", "Not every permission was given");
  }
  const email = emailFromIdToken(body.id_token);
  if (!body.refresh_token || !email) throw new GoogleMeetError("reconnect", "Google sent no lasting permission");
  return { refreshToken: body.refresh_token, email };
}

export async function revokeConnection({ refreshToken, fetchImpl = fetch }) {
  await ask(fetchImpl, REVOKE_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: refreshToken }).toString(),
  });
}

function googleError({ status, body }, meet) {
  const reason = body?.error?.errors?.[0]?.reason || body?.error?.details?.find((detail) => detail.reason)?.reason || body?.error?.status || "";
  const message = `Google ${meet ? "Meet" : "Calendar"} ${status}${reason ? ` ${reason}` : ""}`;
  if (status === 401) return new GoogleMeetError("reconnect", message);
  if (status === 404 || status === 410) return new GoogleMeetError("gone", message);
  if (status === 409) return new GoogleMeetError("exists", message);
  if (status === 429 || /rateLimit|quota|usageLimits/i.test(reason)) return new GoogleMeetError("busy", message);
  if (/accessNotConfigured|SERVICE_DISABLED/i.test(reason)) return new GoogleMeetError("setup", message);
  if (status === 403 && /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(reason)) return new GoogleMeetError("reconnect", message);
  if (status === 403 && meet) return new GoogleMeetError("refused", message);
  return new GoogleMeetError("other", message);
}

/** The Google Meet link of an event, once Google has made it. */
export function eventMeetUrl(event) {
  const video = (event?.conferenceData?.entryPoints || []).find((entry) => entry.entryPointType === "video");
  return normalizeMeetUrl(video?.uri || event?.hangoutLink);
}

export function eventMeetFailed(event) {
  return event?.conferenceData?.createRequest?.status?.statusCode === "failure";
}

const meetRequest = (requestId) => ({ createRequest: { requestId, conferenceSolutionKey: { type: "hangoutsMeet" } } });
const times = ({ startAt, endAt }) => ({
  start: { dateTime: new Date(startAt).toISOString() },
  end: { dateTime: new Date(endAt).toISOString() },
});

export function createGoogleCalendar({ refreshToken, fetchImpl = fetch }) {
  let access = null;

  async function accessToken() {
    if (access && access.until > Date.now()) return access.token;
    const { ok, status, body } = await askToken(fetchImpl, { grant_type: "refresh_token", refresh_token: refreshToken });
    if (!ok) {
      const ended = status === 400 || status === 401;
      throw new GoogleMeetError(ended ? "reconnect" : "other", `Google sign-in ${status} ${body?.error || ""}`.trim());
    }
    access = { token: body.access_token, until: Date.now() + (Number(body.expires_in || 3600) - 120) * 1000 };
    return access.token;
  }

  async function call(method, address, { query = {}, body } = {}) {
    const url = new URL(address);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const result = await ask(fetchImpl, url, {
      method,
      headers: { authorization: `Bearer ${await accessToken()}`, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!result.ok) {
      if (result.status === 401) access = null;
      throw googleError(result, address.startsWith(MEET_URL));
    }
    return result.body;
  }

  // Nobody is emailed by Google: Speexify tells people about their lessons.
  const quiet = { conferenceDataVersion: "1", sendUpdates: "none" };
  const eventAt = (eventId) => `${EVENTS_URL}/${encodeURIComponent(eventId)}`;

  return {
    /** The event names nobody but the coach, so it is in their own calendar too. */
    createEvent: ({ eventId, requestId, startAt, endAt, coachEmail }) => call("POST", EVENTS_URL, {
      query: quiet,
      body: {
        id: eventId,
        summary: "Speexify lesson",
        ...times({ startAt, endAt }),
        attendees: coachEmail ? [{ email: coachEmail }] : [],
        guestsCanInviteOthers: false,
        guestsCanModify: false,
        guestsCanSeeOtherGuests: false,
        visibility: "private",
        reminders: { useDefault: false },
        conferenceData: meetRequest(requestId),
      },
    }),
    readEvent: (eventId) => call("GET", eventAt(eventId)),
    updateEvent: (eventId, { startAt, endAt, coachEmail }) => call("PATCH", eventAt(eventId), {
      query: quiet,
      body: { ...times({ startAt, endAt }), attendees: coachEmail ? [{ email: coachEmail }] : [] },
    }),
    /** Google couldn't make the link the first time: ask again on the same event. */
    requestMeet: (eventId, requestId) => call("PATCH", eventAt(eventId), {
      query: quiet, body: { conferenceData: meetRequest(requestId) },
    }),
    deleteEvent: (eventId) => call("DELETE", eventAt(eventId), { query: { sendUpdates: "none" } }),
    /**
     * Whoever has the link goes straight in. Otherwise a learner has to ask,
     * and with a free account only the account that made the link can answer:
     * not the coach, and that account is never in the lesson.
     */
    async openToAll(url) {
      const space = await call("GET", `${MEET_URL}/spaces${new URL(url).pathname}`);
      if (space?.config?.accessType === "OPEN") return true;
      const opened = await call("PATCH", `${MEET_URL}/${space.name}`, {
        query: { updateMask: "config.accessType" }, body: { config: { accessType: "OPEN" } },
      });
      return opened?.config?.accessType === "OPEN";
    },
  };
}
