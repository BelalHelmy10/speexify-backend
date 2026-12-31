// Records a Listening part with Google's voices: the narrator, the speakers, and
// the silences the test has for reading the questions and checking the answers.
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { createMp3Encoder } from "wasm-media-encoders";
import { logger } from "../../../lib/logger.js";
import { readFailure } from "../gemini.js";
import { LessonMakerError, keyOf } from "../models.js";
import { spoken } from "./format.js";

export const VOICE_MODELS = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"];
const RATE = 24000;
const LOOK_SECONDS = 30; // to read the questions, and to check the answers
const WORDS_AT_ONCE = 380; // about two and a half minutes of talk in one request
const PAUSES_MS = [15_000, 35_000, 65_000];
const DAY_MS = 24 * 60 * 60_000;
const REGIONS = { British: "GB", American: "US", Australian: "AU", "New Zealand": "NZ" };
// Google's own studio voices, for when a region has none.
const STUDIO = { female: ["Kore", "Aoede", "Leda", "Callirrhoe"], male: ["Charon", "Puck", "Orus", "Iapetus"] };
const base = () => (process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
const headers = () => ({ "Content-Type": "application/json", "Api-Revision": "2026-05-20", "x-goog-api-key": keyOf("google") });

// ─── The words of the recording, as the test says them ──────────────────────
const NAMES = ["", "one", "two", "three", "four"];
const span = (a, b) => (a === b ? `question ${a}` : `questions ${a} to ${b}`);
const bare = (s) => spoken(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The first line of the second half, or null when the part is heard in one go (always in Part 4). */
export function halfway(part) {
  if (part.n === 4 || part.groups.length < 2) return null;
  const proof = (n) => bare(part.answers.find((a) => a.n === n)?.proof);
  const lines = part.script.map((l) => bare(l.text));
  const where = (n) => { const p = proof(n); return p ? lines.findIndex((l) => l.includes(p) || (l && p.includes(l))) : -1; };
  // The break is between two groups, the one nearest the middle.
  const cuts = part.groups.slice(1).map((g) => ({ before: g.from - 1, from: g.from })).sort((a, b) => Math.abs(a.before - part.groups[0].from - 4.5) - Math.abs(b.before - part.groups[0].from - 4.5));
  for (const cut of cuts) {
    const end = where(cut.before);
    const start = where(cut.from);
    if (end >= 0 && start > end) return { line: end + 1 + Math.floor((start - end - 1) / 2), from: cut.from };
  }
  return null;
}

/** What is heard, in order: { say } by the narrator, { lines } by the speakers, { silence } in seconds. */
export function recordingPlan(part) {
  const first = part.groups[0].from;
  const last = part.groups.at(-1).to;
  const half = halfway(part);
  const until = half ? half.from - 1 : last;
  return [
    { say: `Part ${NAMES[part.n]}. You will hear ${part.context}.` },
    { say: `First, you have some time to look at ${span(first, until)}.`, fixed: true }, { silence: LOOK_SECONDS },
    { say: `Now listen carefully and answer ${span(first, until)}.`, fixed: true }, { silence: 1.5 },
    { lines: half ? part.script.slice(0, half.line) : part.script }, { silence: 1.5 },
    ...(half ? [
      { say: `Before you hear the rest, you have some time to look at ${span(half.from, last)}.`, fixed: true }, { silence: LOOK_SECONDS },
      { say: `Now listen and answer ${span(half.from, last)}.`, fixed: true }, { silence: 1.5 },
      { lines: part.script.slice(half.line) }, { silence: 1.5 },
    ] : []),
    { say: `That is the end of part ${NAMES[part.n]}. You now have half a minute to check your answers.`, fixed: true }, { silence: LOOK_SECONDS },
  ];
}

/** Google mixes two voices at most, so a talk between three is recorded in pieces. */
export function pieces(lines) {
  const out = [];
  let now = null;
  for (const line of lines) {
    const count = spoken(line.text).split(" ").length;
    const people = new Set([...(now?.people || []), line.speaker]);
    if (!now || people.size > 2 || now.words + count > WORDS_AT_ONCE) { now = { people: new Set([line.speaker]), words: 0, lines: [] }; out.push(now); } else now.people = people;
    now.lines.push(line);
    now.words += count;
  }
  return out.map((p) => p.lines);
}

// ─── Google ─────────────────────────────────────────────────────────────────
const library = new Map(); // region → { at, voices }
async function voicesOf(region) {
  const kept = library.get(region);
  if (kept && Date.now() - kept.at < DAY_MS) return kept.voices;
  let voices = [];
  try {
    const response = await fetch(`${base()}/v1beta/voices?region_code=${region}&language_code=en-${region}&type=prebuilt&page_size=200`, { headers: headers(), signal: AbortSignal.timeout(20_000) });
    if (response.ok) voices = ((await response.json()).voices || []).filter((v) => v?.id && /^en/i.test(v.language_code || "en"));
  } catch (err) {
    logger.warn({ err, region }, "voice library unavailable");
  }
  if (voices.length) library.set(region, { at: Date.now(), voices });
  return voices;
}
/** One voice for each speaker, all different. The same names always get the same voices. */
export async function castVoices(speakers, find = voicesOf) {
  const cast = {};
  const used = new Set();
  for (const s of speakers) {
    const fits = (await find(REGIONS[s.accent] || "GB")).filter((v) => String(v.gender).toLowerCase() === s.gender);
    const talkers = fits.filter((v) => /conversation|narrat|educat|news|audiobook/i.test(JSON.stringify([v.contexts, v.context, v.persona])));
    const free = (talkers.length ? talkers : fits).filter((v) => !used.has(v.id));
    const seed = createHash("sha1").update(`${s.id}${s.accent}`).digest().readUInt32BE(0);
    const voice = free.length ? free[seed % free.length].id : STUDIO[s.gender].find((v) => !used.has(v)) || STUDIO[s.gender][0];
    used.add(voice);
    cast[s.id] = { voice, accent: free.length ? s.accent : null };
  }
  return cast;
}

const samplesOf = (json) => {
  const chunks = (json.steps || []).flatMap((s) => s.content || []).filter((c) => c?.type === "audio" && c.data).map((c) => {
    const data = Buffer.from(c.data, "base64");
    if (data.toString("latin1", 0, 4) !== "RIFF") return data;
    const at = data.indexOf("data", 12, "latin1");
    return at > 0 ? data.subarray(at + 8) : data.subarray(44);
  });
  const pcm = Buffer.concat(chunks);
  const out = new Float32Array(Math.floor(pcm.length / 2));
  for (let i = 0; i < out.length; i += 1) out[i] = pcm.readInt16LE(i * 2) / 32768;
  return out;
};

/** Speaks some lines in one request. `usedUp` remembers the models without free requests left today. */
export async function speak(lines, cast, { signal, usedUp = new Map(), pauses = PAUSES_MS } = {}) {
  if (!keyOf("google")) throw new LessonMakerError("NO_KEY", "The Google key isn’t set up yet.", 503);
  const people = [...new Set(lines.map((l) => l.speaker))];
  const body = {
    input: [{ type: "user_input", content: lines.map((l) => ({ type: "text", text: l.text, ...(people.length > 1 ? { annotations: [{ type: "speech_metadata", speaker: `S${people.indexOf(l.speaker) + 1}` }] } : {}) })) }],
    response_format: { type: "audio", mime_type: "audio/l16", sample_rate: RATE },
    generation_config: { speech_config: people.length > 1 ? { speakers: people.map((p, i) => ({ speaker: `S${i + 1}`, voice: cast[p].voice })) } : [{ voice: cast[people[0]].voice }] },
    store: false,
  };
  const count = lines.reduce((sum, l) => sum + spoken(l.text).split(" ").length, 0);
  let failure = new LessonMakerError("DAILY", "Today’s free limit for voices is used up. It starts again around 10 in the morning, Cairo time.");
  for (const model of VOICE_MODELS) {
    if (Date.now() - (usedUp.get(model) || 0) < 60 * 60_000) continue;
    for (let tries = 0; ; tries += 1) {
      const limit = AbortSignal.timeout(6 * 60_000);
      let found;
      try {
        const response = await fetch(`${base()}/v1beta/interactions`, { method: "POST", headers: headers(), body: JSON.stringify({ model, ...body }), signal: signal ? AbortSignal.any([signal, limit]) : limit });
        if (response.ok) {
          const sound = samplesOf(await response.json());
          const seconds = sound.length / RATE;
          // Too short or too long for these words: something was left out, or repeated.
          if (seconds > count / 5 && seconds < count / 1.1 + 8) return sound;
          found = { error: new LessonMakerError("CUT", "A recording came back incomplete. Please try again."), again: true };
          logger.warn({ model, seconds, words: count }, "voice recording has the wrong length");
        } else found = readFailure(response.status, await response.text());
      } catch (err) {
        if (signal?.aborted) throw new LessonMakerError("STOPPED", "Stopped.");
        found = { error: new LessonMakerError("CONNECTION", "The connection to Google’s voices was lost."), again: true };
        logger.warn({ err, model }, "voice request failed");
      }
      failure = found.error;
      if (failure.code === "DAILY") { usedUp.set(model, Date.now()); break; }
      if (!found.again) throw failure;
      if (tries >= pauses.length) break;
      await wait(pauses[tries], undefined, { signal });
    }
  }
  throw failure;
}

// ─── One file ───────────────────────────────────────────────────────────────
/** Samples → MP3, a second at a time so the server can answer others meanwhile. */
export async function toMp3(sound) {
  const encoder = await createMp3Encoder();
  encoder.configure({ sampleRate: RATE, channels: 1, bitrate: 64 });
  const out = [];
  for (let i = 0; i < sound.length; i += RATE) {
    out.push(Buffer.from(encoder.encode([sound.subarray(i, i + RATE)])));
    if (i % (RATE * 10) === 0) await new Promise((done) => setImmediate(done));
  }
  out.push(Buffer.from(encoder.finalize()));
  return Buffer.concat(out);
}

/** Records a whole part. Lines the test always says the same way are kept in `memory`, to save requests. */
export async function recordPart(part, { memory, ...options } = {}) {
  const cast = await castVoices([{ id: "\u0000narrator", gender: "female", accent: "British" }, ...part.speakers], options.find);
  const narrator = cast["\u0000narrator"];
  const sounds = [];
  for (const step of recordingPlan(part)) {
    if (step.silence) { sounds.push(new Float32Array(Math.round(step.silence * RATE))); continue; }
    if (step.lines) {
      for (const lines of pieces(step.lines)) sounds.push(await speak(lines, cast, options));
      continue;
    }
    const key = createHash("sha256").update(`${narrator.voice}\n${step.say}`).digest("hex");
    const kept = step.fixed && (await memory?.get(key));
    const sound = kept || (await speak([{ speaker: "\u0000narrator", text: step.say }], cast, options));
    if (step.fixed && !kept) await memory?.set(key, sound);
    sounds.push(sound);
  }
  const whole = new Float32Array(sounds.reduce((sum, s) => sum + s.length, 0));
  let at = 0;
  for (const s of sounds) { whole.set(s, at); at += s.length; }
  return { mp3: await toMp3(whole), seconds: Math.round(whole.length / RATE), accents: [...new Set(part.speakers.map((s) => cast[s.id].accent).filter(Boolean))] };
}

/** The narrator's fixed lines, kept in the database as 16-bit sound. */
export const voiceMemory = (prisma) => ({
  async get(id) {
    const row = await prisma.voiceLine.findUnique({ where: { id } }).catch(() => null);
    if (!row) return null;
    const data = Buffer.from(row.sound);
    const out = new Float32Array(data.length / 2);
    for (let i = 0; i < out.length; i += 1) out[i] = data.readInt16LE(i * 2) / 32768;
    return out;
  },
  async set(id, sound) {
    const data = Buffer.alloc(sound.length * 2);
    for (let i = 0; i < sound.length; i += 1) data.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sound[i] * 32768))), i * 2);
    await prisma.voiceLine.upsert({ where: { id }, create: { id, sound: data }, update: {} }).catch((err) => logger.warn({ err }, "voice line not kept"));
  },
});
