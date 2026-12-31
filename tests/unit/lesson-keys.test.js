import test from "node:test";
import assert from "node:assert/strict";
import { checkKeys, keyStatus } from "../../src/services/lessonMaker/keys.js";

test("the keys are reported in one word each, and never shown", async (t) => {
  t.after(() => { process.env.GEMINI_API_KEY = ""; process.env.PIXABAY_API_KEY = ""; });
  let answer = 200;
  t.mock.method(globalThis, "fetch", async () => { if (answer === "down") throw new Error("https://x/?key=secret-photos"); return new Response("{}", { status: answer }); });
  process.env.GEMINI_API_KEY = "";
  process.env.PIXABAY_API_KEY = " secret-photos ";
  assert.deepEqual(await checkKeys(), { lessons: "none", photos: "ok" });
  process.env.GEMINI_API_KEY = "secret-lessons";
  answer = 400;
  assert.deepEqual(await checkKeys(), { lessons: "refused", photos: "refused" });
  answer = "down";
  await checkKeys();
  assert.equal(keyStatus(), "lessons=unknown, photos=unknown");
});
