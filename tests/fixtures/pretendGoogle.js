// Google's sign-in and Calendar, as far as Speexify uses them: the same web
// addresses, answers and errors, with events kept in memory.
const letters = "abcdefghijklmnopqrstuvwxyz";
function meetCodeFor(n) {
  const at = (i) => letters[Math.floor(n / 26 ** i) % 26];
  return `aaa-bbb${at(2)}-c${at(1)}${at(0)}`;
}
const reply = (status, body) => new Response(body == null ? null : JSON.stringify(body), { status });
const failure = (status, reason) => reply(status, { error: { code: status, errors: [{ reason }] } });

export function pretendGoogle({ email = "links@example.test", scope = "openid email https://www.googleapis.com/auth/calendar.events.owned" } = {}) {
  const google = { events: new Map(), requests: [], links: 0, failNext: [], slowLink: false, signedOut: false, revoked: false };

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

  function answer(method, url, sent) {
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
    event.conferenceData.entryPoints = [{ entryPointType: "video", uri: `https://meet.google.com/${meetCodeFor(google.links++)}` }];
  }
  google.liveEvents = () => [...google.events.values()].filter((event) => event.status !== "cancelled");
  return google;
}
