-- mod_speexify_access.lua
--
-- Speexify classroom: a learner the teacher removed cannot return to the
-- video with the token they already have.
--
-- A Jitsi token stays valid for up to two hours, and the server has no list
-- of who may use one. When a teacher removes a learner, the backend sends a
-- short-lived signed request here. This module then
--   1. removes that learner's connections from the call, and
--   2. refuses tokens for that learner and room issued up to that moment.
-- If the teacher lets them back in, the backend issues a newer token, which
-- works. Nothing has to be cleared.
--
-- Load on the MUC component: XMPP_MUC_MODULES=...,speexify_access
--
-- The request is signed with the same secret as participant tokens, so the
-- audience keeps the two apart: this endpoint accepts only
-- "speexify-access", and those requests have no "room" claim, so they cannot
-- be used to join a call.
--
-- Removals are kept in memory. A Prosody restart ends every call and forgets
-- them, so a token removed less than two hours before a restart works again.

local jid = require "util.jid";
local json = require "cjson.safe";
local basexx = require "basexx";
local jwt = module:require "luajwtjitsi";

local AUDIENCE = "speexify-access";
-- Longer than any participant token lives.
local KEEP_SECONDS = 24 * 60 * 60;
local full_sessions = prosody.full_sessions;

local parent_host = tostring(module.host):match("^[^.]+%.(.+)$");
local parent = parent_host and module:context(parent_host);
local app_id = parent and parent:get_option_string("app_id");
local app_secret = parent and parent:get_option_string("app_secret");
if not app_id or not app_secret or app_secret == "" then
    module:log("error", "No app_id/app_secret on %s: removals are disabled", tostring(parent_host));
    return;
end

-- "<room>/<user id>" -> tokens issued at or before this time are refused.
local removed = {};

local function removal_key(room_name, user_id)
    return string.lower(room_name) .. "/" .. tostring(user_id);
end

local function forget_old(now)
    for key, entry in pairs(removed) do
        if now - entry.at > KEEP_SECONDS then
            removed[key] = nil;
        end
    end
end

-- The signature was already checked when this connection signed in.
local function issued_at(session)
    local payload = tostring(session.auth_token or ""):match("^[^.]+%.([^.]+)%.");
    if not payload then
        return nil;
    end
    local ok, decoded = pcall(basexx.from_url64, payload);
    local claims = ok and decoded and json.decode(decoded);
    return type(claims) == "table" and tonumber(claims.iat) or nil;
end

local function is_refused(session, room_jid)
    local user = session and session.jitsi_meet_context_user;
    local room_name = jid.node(room_jid);
    if not user or user.id == nil or not room_name then
        return false;
    end
    local entry = removed[removal_key(room_name, user.id)];
    if not entry then
        return false;
    end
    -- A token that does not say when it was issued cannot prove it is newer.
    local iat = issued_at(session);
    return iat == nil or iat <= entry.cutoff;
end

local st = require "util.stanza";
local function check_join(event)
    local session, stanza = event.origin, event.stanza;
    if not is_refused(session, stanza.attr.to) then
        return;
    end
    module:log("info", "Refused a removed participant in %s", jid.bare(stanza.attr.to));
    session.send(st.error_reply(stanza, "cancel", "not-allowed", "Removed from this call"));
    return true;
end
-- Just after token_verification (99), before anyone is added to the room.
module:hook("muc-room-pre-create", check_join, 98);
module:hook("muc-occupant-pre-join", check_join, 98);

local function remove_connections(room_jid, user_id)
    local muc = prosody.hosts[module.host].modules.muc;
    local room = muc and muc.get_room_from_jid(room_jid);
    if not room then
        return 0;
    end
    local nicks = {};
    for _, occupant in room:each_occupant() do
        for real_jid in occupant:each_session() do
            local session = full_sessions[real_jid];
            local user = session and session.jitsi_meet_context_user;
            if user and tostring(user.id) == user_id then
                nicks[occupant.nick] = true;
            end
        end
    end
    local count = 0;
    for nick in pairs(nicks) do
        room:set_role(true, nick, nil);
        count = count + 1;
    end
    return count;
end

local function reply(status, body)
    return { status_code = status; headers = { content_type = "application/json" }; body = json.encode(body) };
end

local function handle_remove(event)
    local token = tostring(event.request.headers.authorization or ""):match("^Bearer%s+(%S+)$");
    if not token then
        return reply(401, { ok = false });
    end
    local claims, reason = jwt.verify(token, "HS256", app_secret, { app_id }, { AUDIENCE });
    if not claims then
        module:log("warn", "Refused a removal request: %s", tostring(reason));
        return reply(403, { ok = false });
    end

    local room_name, user_id, cutoff = claims.target_room, claims.target_user, tonumber(claims.cutoff);
    -- Requests must be short-lived and complete.
    if type(room_name) ~= "string" or not room_name:match("^[%w_-]+$") or #room_name > 128
        or type(user_id) ~= "string" or not user_id:match("^%d+$")
        or not cutoff or not claims.exp or not claims.iat or claims.exp - claims.iat > 120 then
        return reply(400, { ok = false });
    end

    local now = os.time();
    forget_old(now);
    local key = removal_key(room_name, user_id);
    local previous = removed[key];
    -- A late or repeated request never undoes a newer one.
    removed[key] = { cutoff = math.max(cutoff, previous and previous.cutoff or 0), at = now };

    local count = remove_connections(jid.join(string.lower(room_name), module.host), user_id);
    module:log("info", "Removed a participant from %s (%d connections)", room_name, count);
    return reply(200, { ok = true, connections = count });
end

module:depends("http");
module:provides("http", {
    default_path = "/speexify-access";
    route = { ["POST /remove"] = handle_remove };
});

module:log("info", "Speexify access module loaded");
