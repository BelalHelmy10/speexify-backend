-- Unit checks for mod_speexify_access.lua, using Prosody's real JWT and JSON
-- libraries and stand-ins for the parts that touch live calls. Changes
-- nothing. Run from this folder:
--
--   { echo 'MODULE_SOURCE=[=['; cat mod_speexify_access.lua; echo ']=]';
--     cat mod_speexify_access.test.lua; } \
--     | ssh speexify-video docker exec -i jitsi-prosody-1 lua5.4 -

package.path = "/usr/lib/prosody/?.lua;" .. package.path;
package.cpath = "/usr/lib/prosody/?.so;" .. package.cpath;
local SECRET = "unit-test-secret-not-the-real-one";
local json = require "cjson.safe";

local lib = assert(loadfile("/prosody-plugins/luajwtjitsi.lib.lua"))();
local hooks, routes = {}, nil;
local ROOM = "speexify-abc@muc.meet.test";
local kicked = {};

-- Small stand-ins for Prosody's own libraries.
package.preload["util.jid"] = package.preload["util.jid"] or function()
    return {
        node = function (j) return j:match("^([^@]+)@"); end;
        bare = function (j) return (j:gsub("/.*$", "")); end;
        join = function (node, host) return node .. "@" .. host; end;
    };
end
package.preload["util.stanza"] = function()
    return { error_reply = function (_, kind, condition) return { kind = kind, condition = condition }; end };
end

local sessions = {};
local occupants = {};
local room = {
    each_occupant = function () return pairs(occupants); end;
    set_role = function (_, actor, nick, role)
        assert(actor == true and role == nil);
        kicked[#kicked + 1] = nick;
        occupants[nick] = nil;
    end;
};
prosody = {
    full_sessions = sessions;
    hosts = { ["muc.meet.test"] = { modules = { muc = {
        get_room_from_jid = function (j) return j == ROOM and room or nil; end;
    } } } };
};
module = {
    host = "muc.meet.test";
    require = function () return lib; end;
    context = function (_, host)
        assert(host == "meet.test");
        return { get_option_string = function (_, name) return ({ app_id = "speexify", app_secret = SECRET })[name]; end };
    end;
    log = function () end;
    hook = function (_, name, fn, priority) hooks[name] = { fn = fn, priority = priority }; end;
    depends = function () end;
    provides = function (_, kind, options) assert(kind == "http"); routes = options.route; end;
};
assert(load(MODULE_SOURCE, "mod_speexify_access"))();

local now = os.time();
local function participant_token(user_id, iat)
    return lib.encode({ aud = "jitsi", iss = "speexify", sub = "meet.test", room = "speexify-abc",
        iat = iat, exp = now + 7200, context = { user = { id = user_id } } }, SECRET, "HS256");
end
local function connection(user_id, iat)
    local replies = {};
    return {
        auth_token = participant_token(user_id, iat);
        jitsi_meet_context_user = { id = user_id };
        send = function (stanza) replies[#replies + 1] = stanza; end;
        replies = replies;
    };
end
local function try_join(session, to)
    return hooks["muc-occupant-pre-join"].fn({ origin = session, stanza = { attr = { to = to or (ROOM .. "/nick") } } });
end
local function request_remove(claims, options)
    options = options or {};
    local body = { aud = "speexify-access", iss = "speexify", iat = now, exp = now + 60,
        target_room = "speexify-abc", target_user = "7", cutoff = now };
    for key, value in pairs(claims or {}) do body[key] = value; end
    for _, key in ipairs(options.without or {}) do body[key] = nil; end
    local token = options.token or lib.encode(body, options.secret or SECRET, "HS256");
    return routes["POST /remove"]({ request = { headers = { authorization = "Bearer " .. token } } });
end

local passed = 0;
local function check(name, condition)
    if not condition then error("FAILED: " .. name, 0); end
    passed = passed + 1;
    print("ok - " .. name);
end

check("runs after token verification", hooks["muc-occupant-pre-join"].priority == 98 and hooks["muc-room-pre-create"].priority == 98);
check("anyone may join before a removal", try_join(connection("7", now - 600)) == nil);

-- Who may remove someone.
check("no token is refused", routes["POST /remove"]({ request = { headers = {} } }).status_code == 401);
check("a participant's own token cannot remove anyone", request_remove(nil, { token = participant_token("7", now) }).status_code == 403);
check("a wrong signature is refused", request_remove(nil, { secret = "another-secret" }).status_code == 403);
check("an expired request is refused", request_remove({ iat = now - 600, exp = now - 540 }).status_code == 403);
check("a long-lived request is refused", request_remove({ exp = now + 3600 }).status_code == 400);
check("another issuer is refused", request_remove({ iss = "someone-else" }).status_code == 403);
check("an incomplete request is refused", request_remove(nil, { without = { "target_user" } }).status_code == 400);
check("a malformed room is refused", request_remove({ target_room = "a@b/c" }).status_code == 400);
check("refused requests removed nobody", #kicked == 0 and try_join(connection("7", now - 600)) == nil);

-- A real removal, with the learner connected twice and someone else present.
sessions["l1"], sessions["l2"], sessions["t1"] = connection("7", now - 600), connection("7", now - 300), connection("70", now - 600);
for nick, real in pairs({ n1 = "l1", n2 = "l2", n3 = "t1" }) do
    occupants[nick] = { nick = nick, each_session = function () return pairs({ [real] = true }); end };
end
local result = request_remove();
check("the removal is accepted", result.status_code == 200 and json.decode(result.body).connections == 2);
table.sort(kicked);
check("both of their connections are removed, and nobody else's", #kicked == 2 and kicked[1] == "n1" and kicked[2] == "n2" and occupants.n3 ~= nil);

local old = connection("7", now - 600);
check("their old token is refused", try_join(old) == true and old.replies[1].condition == "not-allowed");
check("their old token is refused when the room is empty too",
    hooks["muc-room-pre-create"].fn({ origin = connection("7", now), stanza = { attr = { to = ROOM .. "/nick" } } }) == true);
check("a token issued after being let back in works", try_join(connection("7", now + 5)) == nil);
check("other people are not affected", try_join(connection("70", now - 600)) == nil);
check("other rooms are not affected", try_join(connection("7", now - 600), "speexify-other@muc.meet.test/n") == nil);
check("the video service's own connections are not affected", try_join({ send = function () end }) == nil);

request_remove({ cutoff = now - 1000 });
check("an older request never undoes a newer one", try_join(connection("7", now - 600)) == true);
request_remove({ target_user = "8", target_room = "speexify-empty" });
check("a removal works before anyone is in the room",
    try_join(connection("8", now - 1), "speexify-empty@muc.meet.test/n") == true);

print(passed .. " checks passed");
