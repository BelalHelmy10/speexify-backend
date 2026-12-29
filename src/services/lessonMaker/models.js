// The AI models the lesson maker can use, in the order they are preferred.
// A model is offered only when its company's key is set.

export class LessonMakerError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// Claude prices are US dollars for a million tokens: input, output, written to
// the cache, read from it. The Gemini models are used on Google's free tier,
// which counts requests in a day, so they make more slides in one request.
export const MODELS = {
  "gemini-helium": { name: "Gemini Helium", company: "google", free: true, slidesPerRequest: 4 },
  "gemini-4-hydrogen": { name: "Gemini 4 Hydrogen", company: "google", free: true, slidesPerRequest: 4 },
  "gemini-3.8-flash": { name: "Gemini 3.8 Flash", company: "google", free: true, slidesPerRequest: 4 },
  "claude-opus-5-6": { name: "Claude Opus 5.6", company: "anthropic", slidesPerRequest: 2, input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  "claude-sonnet-5-6": { name: "Claude Sonnet 5.6", company: "anthropic", slidesPerRequest: 2, input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
};

const KEYS = { google: "GEMINI_API_KEY", anthropic: "ANTHROPIC_API_KEY" };
export const keyOf = (company) => process.env[KEYS[company]]?.trim() || "";
export const isReady = (model) => Boolean(MODELS[model] && keyOf(MODELS[model].company));

/** Free models have separate daily limits, so another one can take over when one runs out. */
export const standIns = (model) => (MODELS[model]?.free ? Object.keys(MODELS).filter((id) => id !== model && MODELS[id].free) : []);
