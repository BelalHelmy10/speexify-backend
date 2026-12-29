// Talks to Claude for the lesson maker. Nothing about the learner is added to
// a request: only what the coach wrote is sent.
import Anthropic from "@anthropic-ai/sdk";

// US dollars for a million tokens: input, output, written to the cache, read from it.
export const MODELS = {
  "claude-opus-5-6": { name: "Claude Opus 5.6", input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  "claude-sonnet-5-6": { name: "Claude Sonnet 5.6", input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
};
export const DEFAULT_MODEL = "claude-opus-5-6";

export class LessonMakerError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function costOf(model, usage) {
  const price = MODELS[model];
  if (!price || !usage) return 0;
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
  return new LessonMakerError("FAILED", "Claude couldn’t finish this. Please try again.");
}

let client;
export const hasKey = () => Boolean(process.env.ANTHROPIC_API_KEY?.trim());

/**
 * One request. `context` is the part several requests share, so it is cached.
 * `onText` gets the whole answer so far. Always reports what was spent.
 */
export async function askClaude({ model, system, context, prompt, schema, effort, onText, signal, onCost }) {
  if (!hasKey()) throw new LessonMakerError("NO_KEY", "The Anthropic key isn’t set up yet.", 503);
  client ??= new Anthropic({ maxRetries: 4 });
  const cached = { cache_control: { type: "ephemeral" } };
  const stream = client.beta.messages.stream({
    model,
    max_tokens: 64000,
    system: [{ type: "text", text: system, ...cached }],
    messages: [{ role: "user", content: [...(context ? [{ type: "text", text: context, ...cached }] : []), { type: "text", text: prompt }] }],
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
