// Talks to Google's Gemini on its free tier for the lesson maker, through the
// Interactions API. Google may read and use what is sent on the free tier, so
// the page asks coaches to leave out names and private details.
import { setTimeout as wait } from "node:timers/promises";
import { LessonMakerError, keyOf } from "./models.js";

const url = () => `${(process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com").replace(/\/+$/, "")}/v1beta/interactions?alt=sse`;
const TOTAL_MS = 10 * 60_000;
const PAUSES_MS = [4_000, 15_000, 35_000]; // before each new try

/** A failed answer from Google → { error, again }. `again` means the same request may work soon. */
export function readFailure(status, body) {
  const text = typeof body === "string" ? body : JSON.stringify(body ?? "");
  const has = (pattern) => pattern.test(text);
  const fail = (code, message, again = false) => ({ error: new LessonMakerError(code, message), again });
  if (has(/FREE_TIER_VERIFICATION_REQUIRED/)) return fail("VERIFY", "Google wants to check your project first. Open aistudio.google.com, find the project marked “Verification needed” and follow the steps on your phone.");
  if (status === 401 || has(/API_KEY_INVALID|API key not valid|reported as leaked|"code":\s*"authentication"/i)) return fail("KEY", "Google didn’t accept the key. Check GEMINI_API_KEY in Render.");
  if (status === 429 || has(/quota_exceeded|rate_limit_exceeded|too_many_requests|RESOURCE_EXHAUSTED/)) {
    if (has(/quota_exceeded|PerDay|per day|daily/i)) return fail("DAILY", "Today’s free limit from Google is used up. It starts again around 10 in the morning, Cairo time.");
    return fail("BUSY", "Google’s free limit for one minute was reached. Wait a minute, then press Finish it.", true);
  }
  if (status === 402 || has(/payment_required/)) return fail("CREDIT", "Google asks for payment on this project. Create the key in a project without billing to use the free version.");
  if (status === 403) return fail("KEY", "Google doesn’t allow this key to use Gemini. Check the project in aistudio.google.com.");
  if (has(/"(safety|recitation|prohibited_content|content_blocked|blocklist|spii)"/i)) return fail("REFUSED", "Gemini couldn’t make this one. Try describing it in another way.");
  if (status >= 500 || status === 408 || has(/service_unavailable|gateway_timeout|deadline_exceeded|api_error/)) return fail("BUSY", "Gemini is very busy right now. Please try again in a few minutes.", true);
  return fail("FAILED", "Gemini couldn’t finish this. Please try again.");
}

/** Reads a stream of server-sent events and hands over each one's data. */
export async function* readEvents(stream) {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true });
    const events = rest.split(/\r?\n\r?\n/);
    rest = events.pop();
    for (const event of events) {
      const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      if (data && data !== "[DONE]") yield JSON.parse(data);
    }
  }
}

async function once({ body, signal, onText }) {
  const response = await fetch(url(), {
    method: "POST",
    headers: { "Content-Type": "application/json", "Api-Revision": "2026-05-20", "x-goog-api-key": keyOf("google") },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw Object.assign(new Error(`Gemini answered ${response.status}`), { failure: readFailure(response.status, await response.text()) });
  let text = "";
  let status = "";
  for await (const event of readEvents(response.body)) {
    if (event.event_type === "step.delta" && event.delta?.type === "text") {
      text += event.delta.text || "";
      onText?.(text);
    } else if (event.event_type === "error") {
      throw Object.assign(new Error("Gemini stopped"), { failure: { ...readFailure(0, event), ...(text ? { again: false } : {}) } });
    } else if (event.interaction?.status) {
      status = event.interaction.status;
      if (status === "failed") throw Object.assign(new Error("Gemini failed"), { failure: readFailure(0, event) });
    }
  }
  if (status !== "completed" || !text.trim()) throw new LessonMakerError("CUT", "The answer came back incomplete. Please try again.");
  return text;
}

/** One request. The same options as askClaude; the free tier costs nothing. */
export async function askGemini({ model, system, context, prompt, schema, effort, onText, signal, parts = null, pauses = PAUSES_MS }) {
  if (!keyOf("google")) throw new LessonMakerError("NO_KEY", "The Google key isn’t set up yet.", 503);
  const body = {
    model,
    system_instruction: system,
    // `parts` are pictures to look at, with words between them.
    input: parts ? [{ type: "text", text: [context, prompt].filter(Boolean).join("\n\n") }, ...parts.map((p) => (p.image ? { type: "image", data: p.image, mime_type: "image/jpeg" } : { type: "text", text: p.text }))] : [context, prompt].filter(Boolean).join("\n\n"),
    generation_config: { max_output_tokens: 65536, thinking_level: effort },
    ...(schema ? { response_format: { type: "text", mime_type: "application/json", schema } } : {}),
    stream: true,
    store: false, // Google keeps nothing for later requests
  };
  const limit = AbortSignal.timeout(TOTAL_MS);
  const both = signal ? AbortSignal.any([signal, limit]) : limit;
  for (let tries = 0; ; tries += 1) {
    try {
      return await once({ body, signal: both, onText });
    } catch (err) {
      if (signal?.aborted) throw new LessonMakerError("STOPPED", "Stopped.");
      if (limit.aborted) throw new LessonMakerError("BUSY", "Gemini took too long. Press Finish it to go on.");
      if (err instanceof LessonMakerError) throw err;
      const { error, again } = err.failure || { error: new LessonMakerError("CONNECTION", "The connection to Gemini was lost."), again: true };
      if (!again || tries >= pauses.length) throw error;
      await wait(pauses[tries], undefined, { signal: both }).catch(() => {});
    }
  }
}
