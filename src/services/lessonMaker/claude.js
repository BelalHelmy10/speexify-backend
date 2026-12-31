// Talks to Claude for the lesson maker. Nothing about the learner is added to
// a request: only what the coach wrote is sent.
import Anthropic from "@anthropic-ai/sdk";
import { LessonMakerError, MODELS, keyOf } from "./models.js";

export function costOf(model, usage) {
  const price = MODELS[model];
  if (!price?.input || !usage) return 0;
  return ((usage.input_tokens || 0) * price.input + (usage.output_tokens || 0) * price.output
    + (usage.cache_creation_input_tokens || 0) * price.cacheWrite + (usage.cache_read_input_tokens || 0) * price.cacheRead) / 1e6;
}

/** A failure in words an admin can act on. */
export function explain(err) {
  if (err instanceof LessonMakerError) return err;
  if (err instanceof Anthropic.APIUserAbortError || err?.name === "AbortError") return new LessonMakerError("STOPPED", "Stopped.");
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return new LessonMakerError("KEY", "Anthropic didn’t accept the key. Check ANTHROPIC_API_KEY in Render.");
  if (/credit balance/i.test(err?.message || "")) return new LessonMakerError("CREDIT", "The Anthropic account has no credit left. Add some under Billing in the Claude Console.");
  if (err instanceof Anthropic.RateLimitError) return new LessonMakerError("BUSY", "Anthropic’s speed limit for this account was reached. Wait a minute, then press Finish it.");
  if (err instanceof Anthropic.APIConnectionError) return new LessonMakerError("CONNECTION", "The connection to Claude was lost.");
  if (err instanceof Anthropic.APIError && err.status >= 500) return new LessonMakerError("BUSY", "Claude is very busy right now. Please try again in a few minutes.");
  return new LessonMakerError("FAILED", "This couldn’t be finished. Please try again.");
}

let client;

/**
 * One request. `context` is the part several requests share, so it is cached.
 * `onText` gets the whole answer so far. Always reports what was spent.
 */
export async function askClaude({ model, system, context, prompt, schema, effort, onText, signal, onCost, parts = null }) {
  if (!keyOf("anthropic")) throw new LessonMakerError("NO_KEY", "The Anthropic key isn’t set up yet.", 503);
  client ??= new Anthropic({ maxRetries: 4 });
  const cached = { cache_control: { type: "ephemeral" } };
  const stream = client.beta.messages.stream({
    model,
    max_tokens: 64000,
    system: [{ type: "text", text: system, ...cached }],
    messages: [{ role: "user", content: [...(context ? [{ type: "text", text: context, ...cached }] : []), { type: "text", text: prompt }, ...(parts || []).map((p) => (p.image ? { type: "image", source: { type: "base64", media_type: "image/jpeg", data: p.image } } : { type: "text", text: p.text }))] }],
    thinking: { type: "adaptive" },
    output_config: { effort, ...(schema ? { format: { type: "json_schema", schema } } : {}) },
    // If a safety check declines by mistake, another Claude model answers.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  }, { signal });
  if (onText) stream.on("text", (_delta, all) => onText(all));
  let message;
  try {
    message = await stream.finalMessage();
  } catch (err) {
    onCost?.(costOf(model, stream.currentMessage?.usage));
    throw err;
  }
  onCost?.(costOf(model, message.usage));
  if (message.stop_reason === "refusal") throw new LessonMakerError("REFUSED", "Claude couldn’t make this one. Try describing it in another way.");
  if (message.stop_reason !== "end_turn") throw new LessonMakerError("CUT", "The answer came back incomplete. Please try again.");
  return message.content.filter((b) => b.type === "text").map((b) => b.text).join("");
}
