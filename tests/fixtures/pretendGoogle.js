// Google's sign-in, Calendar and Meet, as far as Speexify uses them: the same
// web addresses, answers and errors, with events and calls kept in memory.
const letters = "abcdefghijklmnopqrstuvwxyz";
function meetCodeFor(n) {
  const at = (i) => letters[Math.floor(n / 26 ** i) % 26];
  return `aaa-bbb${at(2)}-c${at(1)}${at(0)}`;
}
const reply = (status, body) => new Response(body == null ? null : JSON.stringify(body), { status });
const failure = (status, reason) => reply(status, { error: { code: status, errors: [{ reason }] } });

export function pretendGoogle({ email = "links@example.test", scope = "openid email https://www.googleapis.com/auth/calendar.events.owned https://www.googleapis.com/auth/meetings.space.settings" } = {}) {
  const google = { events: new Map(), calls: new Map(), requests: [], failMeet: [], links: 0, failNext: [], slowLink: false, signedOut: false, revoked: false };

  google.fetch = async (input, options = {}) => {
    const url = new URL(input);
    const method = options.method || "GET";
    const sent = options.body ? (String(options.headers?.["content-type"]).includes("json") ? JSON.parse(options.body) : Object.fromEntries(new URLSearchParams(options.body))) : null;
    google.requests.push({ method, url, sent });
    if (url.href === "https://oauth2.googleapis.com/revoke") { google.revoked = true; return reply(200, {}); }
    if (url.href === "https://oauth2.googleapis.com/token") {
      if (google.signedOut) return reply(400, { error: "invalid_grant" });
      const idToken = `x.${Buffer.from(JSON.stringify({ email })).toString("base64url")}.x`;
      return reply(200, { access_token: "pass", expires_in: 3600, scope, ...(sent.grant_type === "authorization_code" ? { refresh_token: "lasting-secret", id_token: idToken } : {}) });
    }
    if (options.headers?.authorization !== "Bearer pass") return failure(401, "authError");
    const planned = google.failNext.shift();
    if (planned?.cutOff) {
      // Google did the work, but its answer never arrived.
      await answer(method, url, sent);
      throw new TypeError("connection lost");
    }
    if (planned) return failure(planned.status, planned.reason);
    return answer(method, url, sent);
  };

  // As Google does: a call is found by its code, and changed by its own name.
  function meet(method, url, sent) {
    const failed = google.failMeet.shift();
    if (failed) return reply(failed.status, { error: { code: failed.status, status: failed.reason, ...(failed.detail ? { details: [{ reason: failed.detail }] } : {}) } });
    const key = url.pathname.split("/spaces/")[1];
    const call = method === "GET" ? google.calls.get(key) : [...google.calls.values()].find((c) => c.name === `spaces/${key}`);
    if (!call) return reply(404, { error: { code: 404, status: "NOT_FOUND" } });
    if (method === "PATCH" && url.searchParams.get("updateMask") === "config.accessType") call.config.accessType = sent.config.accessType;
    return reply(200, call);
  }

  function answer(method, url, sent) {
    if (url.host === "meet.googleapis.com") return meet(method, url, sent);
    const id = url.pathname.split("/events")[1].slice(1);
    if (method === "POST") {
      if (google.events.has(sent.id)) return failure(409, "duplicate");
      const event = { ...sent, status: "confirmed" };
      event.conferenceData = { createRequest: { ...sent.conferenceData.createRequest, status: { statusCode: "pending" } } };
      if (!google.slowLink) addLink(event);
      google.events.set(sent.id, event);
      return reply(200, event);
    }
    const event = google.events.get(id);
    if (!event) return failure(404, "notFound");
    if (method === "GET") { if (!google.slowLink) addLink(event); return reply(200, event); }
    if (event.status === "cancelled") return failure(410, "deleted");
    if (method === "DELETE") { event.status = "cancelled"; return reply(204); }
    const { conferenceData, ...rest } = sent;
    Object.assign(event, rest);
    if (conferenceData) addLink(event);
    return reply(200, event);
  }
  function addLink(event) {
    if (event.conferenceData.entryPoints) return;
    event.conferenceData.createRequest.status.statusCode = "success";
    const code = meetCodeFor(google.links++);
    event.conferenceData.entryPoints = [{ entryPointType: "video", uri: `https://meet.google.com/${code}` }];
    // On a free account every new call starts like this: strangers must ask.
    google.calls.set(code, { name: `spaces/Id${google.links}xYz`, meetingCode: code, config: { accessType: "TRUSTED" } });
  }
  google.isOpen = (url) => google.calls.get(url.split("/").at(-1))?.config.accessType === "OPEN";
  google.liveEvents = () => [...google.events.values()].filter((event) => event.status !== "cancelled");
  return google;
}
