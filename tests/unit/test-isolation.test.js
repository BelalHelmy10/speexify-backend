// The live addresses in a developer's .env must be out of reach of any test,
// however it is started, and production must be left exactly as it is.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isolateTests, runningTests } from "../../src/config/testIsolation.js";

const run = promisify(execFile);
const src = (file) => new URL(`../../src/${file}`, import.meta.url).href;
const LIVE = {
  NODE_ENV: "development", DATABASE_URL: "postgresql://u:p@db.live.example:6543/app", DIRECT_URL: "postgresql://u:p@db.live.example:5432/app",
  REDIS_URL: "rediss://default:p@redis.live.example:6379", RESEND_API_KEY: "live-email-key", VAPID_PRIVATE_KEY: "live-push-key", ADMIN_NOTIFICATION_EMAIL: "owner@live.example",
};

/** What a program started beside a "live" .env ends up with. */
async function settingsIn(t, env) {
  const folder = await mkdtemp(path.join(os.tmpdir(), "speexify-env-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(path.join(folder, ".env"), Object.entries(LIVE).map(([key, value]) => `${key}="${value}"`).join("\n"));
  const dotenv = import.meta.resolve("dotenv/config");
  const code = `await import(${JSON.stringify(src("config/testIsolation.js"))}); await import(${JSON.stringify(dotenv)});
    console.log("RESULT" + JSON.stringify(Object.fromEntries(${JSON.stringify(Object.keys(LIVE))}.map((key) => [key, process.env[key]]))));`;
  const { stdout } = await run(process.execPath, ["--input-type=module", "-e", code], { cwd: folder, env: { PATH: process.env.PATH, ...env } });
  return JSON.parse(stdout.split("RESULT")[1]);
}

test("under the test runner, nothing from a live .env is used", async (t) => {
  const settings = await settingsIn(t, { NODE_TEST_CONTEXT: "child-v8" });
  assert.equal(settings.NODE_ENV, "test");
  assert.doesNotMatch(JSON.stringify(settings), /live/);
  assert.equal(new URL(settings.DATABASE_URL).hostname, "127.0.0.1");
});

test("outside tests, the .env is used as it is", async (t) => {
  assert.deepEqual(await settingsIn(t, {}), LIVE);
});

test("GitHub's local database and Redis are kept, and so is a key a test sets itself", () => {
  const env = { NODE_ENV: "test", DATABASE_URL: "postgres://postgres:postgres@localhost:5432/speexify_test", REDIS_URL: "redis://localhost:6379", VAPID_PRIVATE_KEY: "made-up" };
  isolateTests(env);
  assert.equal(env.DATABASE_URL, "postgres://postgres:postgres@localhost:5432/speexify_test");
  assert.equal(env.REDIS_URL, "redis://localhost:6379");
  assert.equal(env.VAPID_PRIVATE_KEY, "made-up");
  assert.equal(new URL(env.DIRECT_URL).hostname, "127.0.0.1");
});

test("a live address that is already loaded is blocked too", () => {
  const env = { ...LIVE };
  isolateTests(env);
  for (const name of ["DATABASE_URL", "DIRECT_URL", "REDIS_URL"]) assert.doesNotMatch(env[name], /live/);
});

test("it knows a test from the real server", () => {
  assert.equal(runningTests({}, "/opt/render/project/src/index.js"), false);
  assert.equal(runningTests({}, "/opt/render/project/src/worker/sessionRemindersWorker.js"), false);
  assert.equal(runningTests({}, fileURLToPath(import.meta.url)), true);
  assert.equal(runningTests({ NODE_TEST_CONTEXT: "child-v8" }, ""), true);
});

test("the database client and the app load it before they read .env", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const file of ["app.js", "lib/prisma.js", "routes/admin/classroomMonitorRoutes.js", "services/paymentReconciliationService.js"]) {
    const text = await readFile(new URL(src(file)), "utf8");
    const first = text.search(/import .*testIsolation/);
    assert.ok(first >= 0 && first < text.search(/@prisma\/client|dotenv\/config/), file);
  }
});
