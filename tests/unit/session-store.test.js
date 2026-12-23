import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
import { fileURLToPath } from "node:url";

const backendRoot = fileURLToPath(new URL("../..", import.meta.url));
const sessionProbeScript = `
  import { sessionStoreInfo } from "./src/middleware/session.js";
  console.log("SESSION_STORE:" + JSON.stringify(sessionStoreInfo));
`;

function probeSessionStore(envOverrides) {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", sessionProbeScript],
    {
      cwd: backendRoot,
      env: {
        ...process.env,
        LOG_LEVEL: "fatal",
        ...envOverrides,
      },
      encoding: "utf8",
    }
  );

  const markerLine = String(result.stdout || "")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("SESSION_STORE:"));

  return {
    ...result,
    store: markerLine
      ? JSON.parse(markerLine.slice("SESSION_STORE:".length))
      : null,
  };
}

test("session store stays in memory mode during tests even with Redis configured", () => {
  const result = probeSessionStore({
    NODE_ENV: "test",
    REDIS_URL: "redis://127.0.0.1:6399",
    SESSION_REDIS_STRICT: "true",
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.store?.mode, "memory");
  assert.equal(result.store?.reason, "forced_memory_mode");
});

test("session store falls back to memory when Redis is unavailable", () => {
  const result = probeSessionStore({
    NODE_ENV: "development",
    REDIS_URL: "redis://127.0.0.1:6399",
    SESSION_REDIS_CONNECT_TIMEOUT_MS: "200",
    SESSION_REDIS_STRICT: "false",
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.store?.mode, "memory");
  assert.equal(result.store?.reason, "redis_connect_failed");
});

test("strict mode fails startup when Redis is unavailable", () => {
  const result = probeSessionStore({
    NODE_ENV: "development",
    REDIS_URL: "redis://127.0.0.1:6399",
    SESSION_REDIS_CONNECT_TIMEOUT_MS: "200",
    SESSION_REDIS_STRICT: "true",
  });

  assert.notEqual(result.status, 0);
  assert.match(
    `${result.stderr}\n${result.stdout}`,
    /Redis session store initialization failed in strict mode/
  );
});

test("production sessions fail startup when Redis is unavailable even if strict mode is disabled", () => {
  const result = probeSessionStore({
    NODE_ENV: "production",
    SESSION_SECRET: "speexify-production-session-secret-0001",
    OBS_METRICS_TOKEN: "speexify-production-metrics-token-0001",
    GOOGLE_CLIENT_ID: "production-client.apps.googleusercontent.com",
    UPLOAD_MALWARE_SCAN_COMMAND: "clamdscan",
    REDIS_URL: "redis://127.0.0.1:6399",
    SESSION_REDIS_CONNECT_TIMEOUT_MS: "200",
    SESSION_REDIS_STRICT: "false",
  });

  assert.notEqual(result.status, 0);
  assert.match(
    `${result.stderr}\n${result.stdout}`,
    /Redis session store initialization failed in strict mode/
  );
});

// Runs a startup against a pretend Redis on this machine. `answers` says, for
// each connection in turn, whether Redis replies to it.
async function startWithRedis(script, { answers = () => true, connectTimeout = "200" } = {}) {
  let connections = 0;
  const sockets = new Set();
  const redis = net.createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on("error", () => {});
    if (!answers(connections)) { socket.destroy(); return; }
    socket.on("data", (data) => {
      const commands = (data.toString().match(/(^|\r\n)\*\d+/g) || []).length;
      socket.write("+OK\r\n".repeat(commands || 1));
    });
  });
  await new Promise((resolve) => redis.listen(0, "127.0.0.1", resolve));
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    cwd: backendRoot,
    env: {
      ...process.env,
      LOG_LEVEL: "fatal",
      NODE_ENV: "development",
      REDIS_URL: `redis://127.0.0.1:${redis.address().port}`,
      SESSION_REDIS_CONNECT_TIMEOUT_MS: connectTimeout,
      SESSION_REDIS_STRICT: "true",
    },
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const status = await new Promise((resolve) => child.on("close", resolve));
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => redis.close(resolve));
  return { status, output, connections };
}

test("a server that is slow to load still connects to Redis", async () => {
  // The rest of the app loads right after the session store starts, and here
  // takes three times the connection limit.
  const busy = "data:text/javascript," + encodeURIComponent("const end = Date.now() + 600; while (Date.now() < end);");
  const result = await startWithRedis(`
    import { sessionStoreInfo } from "./src/middleware/session.js";
    import ${JSON.stringify(busy)};
    console.log("MODE:" + sessionStoreInfo.mode);
    process.exit(0);
  `);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /MODE:redis/);
  assert.equal(result.connections, 1);
});

test("strict mode tries Redis again before giving up", async () => {
  const script = `
    import { sessionStoreInfo } from "./src/middleware/session.js";
    console.log("MODE:" + sessionStoreInfo.mode);
    process.exit(0);
  `;
  const second = await startWithRedis(script, { answers: (n) => n > 1, connectTimeout: "1000" });
  assert.equal(second.status, 0, second.output);
  assert.match(second.output, /MODE:redis/);
  assert.equal(second.connections, 2);

  const never = await startWithRedis(script, { answers: () => false, connectTimeout: "1000" });
  assert.notEqual(never.status, 0);
  assert.match(never.output, /Redis session store initialization failed in strict mode/);
  assert.equal(never.connections, 3);
});
