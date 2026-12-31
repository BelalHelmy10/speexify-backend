// The look of every lesson, the same as the Speaking Placement slides Belal
// chose on December 31, 2026. Six things make it:
//  1. soft backgrounds, one color for each stage, and navy only at the end
//  2. the logo, the page number and the title always in the same place
//  3. white rounded cards, one question or one idea in each
//  4. warm drawings, all from our own set, in one style, and real photos where
//     a real picture helps more (photos.js)
//  5. navy for role-plays: who you are, who I am, and four things to do
//  6. the coral line that grows along the bottom
// The website draws 1, 2 and 6 itself (lib/lessonLook.mjs), so they can't go
// wrong. The AI writes the rest in a few plain tags, and this file checks them:
// a slide that breaks a rule is sent back before anyone sees it.
import { randomBytes } from "node:crypto";

export const PEOPLE = { nour: "a woman with a teal hijab", maya: "a woman with curly hair", khaled: "a man with a beard, in a jacket", grace: "an older woman with glasses", daniel: "a young man", server: "a waiter" };
const DRAWINGS = {
  people: { actors: "two people talking", meeting: "two people at a meeting table", chat: "speech bubbles", heart: "a heart" },
  health: { hospital: "", stethoscope: "", pills: "medicine", thermometer: "", clipboard: "a checklist" },
  work: { badge: "an ID badge", briefcase: "", laptop: "", report: "a report with a deadline", chart: "", calendar: "", clock: "", pencil: "paper and pencil", envelope: "an urgent email", headset: "", mic: "", certificate: "", target: "a goal", medal: "", gears: "how it works", helmet: "safety helmet", factory: "", crane: "building work", truck: "delivery", robot: "AI", scale: "fairness, a decision", megaphone: "", bulb: "an idea", lock: "security", barrier: "not allowed", bell: "" },
  money: { money: "", bankcard: "", price: "a price tag", check: "a restaurant bill", bag: "shopping" },
  travel: { plane: "", passport: "", suitcase: "", taxi: "", car: "", bus: "", train: "", boat: "", map: "", signpost: "directions", hotel: "a noisy hotel room", globe: "", camera: "", museum: "", city: "", umbrella: "rain", sun: "good weather", storm: "" },
  home: { house: "", door: "", keys: "", phone: "", dead: "a broken phone", picture: "a framed picture", book: "", dice: "luck" },
  food: { coffee: "", tea: "", water: "", juice: "", bread: "", rice: "", chicken: "", fish: "", eggs: "", cheese: "", soup: "", salad: "", vegetables: "", sandwich: "", fries: "", cake: "", menu: "", pot: "cooking" },
};
export const ART = Object.values(DRAWINGS).flatMap((group) => Object.keys(group));
// Words an AI is likely to use for the same thing.
const ALSO = { doctor: "stethoscope", nurse: "stethoscope", medicine: "pills", medication: "pills", id: "badge", email: "envelope", mail: "envelope", letter: "envelope", computer: "laptop", idea: "bulb", lightbulb: "bulb", goal: "target", trophy: "medal", award: "medal", bill: "check", receipt: "check", card: "bankcard", creditcard: "bankcard", airplane: "plane", flight: "plane", luggage: "suitcase", weather: "sun", rain: "umbrella", world: "globe", earth: "globe", home: "house", office: "briefcase", work: "briefcase", list: "clipboard", checklist: "clipboard", graph: "chart", document: "report", time: "clock", alarm: "clock", date: "calendar", microphone: "mic", chatbubbles: "chat", conversation: "chat", talk: "chat", team: "meeting", people: "actors", interview: "meeting", safety: "helmet", shopping: "bag", tools: "gears", settings: "gears", key: "keys", food: "salad", restaurant: "menu", building: "city", bed: "hotel", security: "lock", tag: "price" };

/** Each layout: what is in it, how many, and how long each text may be so it fits at a size people can read. */
const LAYOUTS = {
  cover: { for: "slide 1 only: a warm welcome and the first question", kids: { p: [1, 1, 130], point: [2, 3, 46], first: [1, 1, 80] }, scene: true },
  cards: { for: "2 to 6 questions or ideas, one in each white card", kids: { card: [2, 6, 92] }, art: "card" },
  drill: { for: "one sentence pattern said many times with changing cues", kids: { say: [1, 2, 74], cue: [6, 10, 30] }, art: "cue" },
  look: { for: "a scene to describe and talk about", kids: { ask: [3, 4, 72] }, scene: true },
  story: { for: "a story told from four pictures", kids: { step: [4, 4, 46], ask: [0, 1, 80] }, art: "step" },
  talk: { for: "a short dialogue to act, then change", kids: { line: [3, 5, 84] }, who: "line" },
  reading: { for: "the one short text or message, with questions", kids: { from: [1, 1, 50], p: [1, 3, 420], ask: [3, 4, 62] }, art: "self" },
  bars: { for: "simple numbers to describe and discuss", kids: { bar: [2, 4, 46], think: [2, 4, 44] } },
  role: { for: "a role-play: who you are, who I am, and four things to do", kids: { you: [1, 1, 96], me: [1, 1, 96], do: [4, 4, 58] }, art: "self" },
  fill: { for: "the last slide only: three things to say and note in a few words", kids: { line: [3, 3, 40] }, art: "line" },
};
export const LAYOUT_NAMES = Object.keys(LAYOUTS);
const NO_ROUNDS = ["cover", "fill"];
const ATTRS = ["art", "who", "scene", "photo", "cols", "value", "unit"];
// Where a photo is large enough to be useful. In a row of cards or pictures, all of them or none.
const PHOTO_SELF = ["cover", "look", "role"];
const PHOTO_ROW = { cards: "card", story: "step" };
const photoWords = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9 '-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 70);

// ─── Reading the AI's tags ──────────────────────────────────────────────────
const TOKEN = /<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)|</gi;
function parse(html) {
  const root = { tag: "", attrs: {}, kids: [], text: "" };
  const open = [root];
  for (const [whole, closing, name, attrs, alone, text] of String(html).replace(/<!--[\s\S]*?-->/g, "").matchAll(TOKEN)) {
    const at = open.at(-1);
    if (name && !closing) {
      const node = { tag: name.toLowerCase(), attrs: Object.fromEntries([...attrs.matchAll(/([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((m) => [m[1].toLowerCase(), (m[2] ?? m[3]).trim()])), kids: [], text: "" };
      at.kids.push(node);
      if (!alone) open.push(node);
    } else if (name) {
      const i = open.findLastIndex((n) => n.tag === name.toLowerCase());
      if (i > 0) open.length = i;
    } else if (text ?? whole) {
      // Words in bold belong to the sentence around them.
      open.forEach((n) => { n.text += text ?? whole; });
      at.own = (at.own || "") + (text ?? whole);
    }
  }
  return root;
}
const drawingOf = (name) => { const n = String(name || "").toLowerCase().replace(/[^a-z]/g, ""); return ART.includes(n) ? n : ALSO[n] || ALSO[n.replace(/s$/, "")] || (ART.includes(n.replace(/s$/, "")) ? n.replace(/s$/, "") : null); };
const peopleOf = (who) => String(who || "").toLowerCase().split(/[\s,]+/).filter(Boolean);
const esc = (t) => t.replace(/&(?!(?:amp|lt|gt|quot|#\d+);)/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const write = (node) => `<${node.tag}${ATTRS.filter((a) => node.attrs[a]).map((a) => ` ${a}="${node.attrs[a].replace(/["<>&]/g, "")}"`).join("")}>${node.kids.length && node.tag !== "b" ? inner(node) : esc(node.text.trim())}</${node.tag}>`;
// Bold words and small print keep their place inside a sentence.
function inner(node) {
  const mixed = node.kids.every((k) => ["b", "small"].includes(k.tag));
  if (!mixed) return node.kids.map(write).join("");
  let rest = node.text;
  return node.kids.map((k) => { const i = rest.indexOf(k.text); const before = rest.slice(0, i); rest = rest.slice(i + k.text.length); return esc(before) + write(k); }).join("") + esc(rest);
}

/** Known drawings by their right names, no code of any other kind. Returns { html, layout, node }. */
export function tidy(html) {
  const root = parse(html);
  const node = root.kids.find((k) => LAYOUTS[k.tag]) || null;
  const rounds = [...root.kids, ...(node?.kids || [])].find((k) => k.tag === "rounds");
  if (node) node.kids = node.kids.filter((k) => k.tag !== "rounds" && (LAYOUTS[node.tag].kids[k.tag]));
  const fix = (n) => {
    if (n.attrs.art && drawingOf(n.attrs.art)) n.attrs.art = drawingOf(n.attrs.art);
    if (n.attrs.who) n.attrs.who = peopleOf(n.attrs.who).filter((w) => PEOPLE[w]).join(",");
    n.kids = n.kids.filter((k) => !["card"].includes(n.tag) || ["b", "small"].includes(k.tag));
    n.kids.forEach(fix);
  };
  if (node) {
    fix(node);
    const row = node.kids.filter((k) => k.tag === PHOTO_ROW[node.tag]);
    const inRow = row.length > 0 && !(node.tag === "cards" && row.length > 3) && row.every((k) => photoWords(k.attrs.photo)) && new Set(row.map((k) => photoWords(k.attrs.photo))).size === row.length;
    const clean = (n) => {
      if (n.attrs.photo && (n === node ? PHOTO_SELF.includes(n.tag) : inRow && row.includes(n)) && photoWords(n.attrs.photo)) n.attrs.photo = photoWords(n.attrs.photo);
      else delete n.attrs.photo;
      n.kids.forEach(clean);
    };
    clean(node);
  }
  if (rounds) rounds.kids = rounds.kids.filter((k) => k.tag === "round");
  return { node, rounds, layout: node?.tag || null, html: node ? write(node) + (rounds?.kids.length && !NO_ROUNDS.includes(node.tag) ? write(rounds) : "") : "" };
}

/** The photos a slide asks for: { query, beside }, where `beside` is the text next to it. */
export function photosIn(html) {
  const { node } = tidy(html);
  return node ? [node, ...node.kids].filter((n) => n.attrs.photo).map((n) => ({ query: n.attrs.photo, beside: n.text.replace(/\s+/g, " ").trim().slice(0, 160) })) : [];
}

// ─── The checks ─────────────────────────────────────────────────────────────
const long = (text, most) => text.trim().length > most * 1.12;
/** What is wrong with one slide's look, in words the AI can act on. Empty when it follows every rule. */
export function lookProblems(slide, { n = 0, total = 0 } = {}) {
  const out = [];
  const { node, rounds, layout } = tidy(slide.html);
  if (!node) return [`It needs one layout: ${LAYOUT_NAMES.join(", ")}.`];
  const rule = LAYOUTS[layout];
  if (n === 1 && layout !== "cover") out.push('Slide 1 must use the "cover" layout.');
  if (n > 1 && layout === "cover") out.push('Only slide 1 uses "cover".');
  if (total && n === total && layout !== "fill") out.push('The last slide must use the "fill" layout.');
  if (n && total && n < total && layout === "fill") out.push('Only the last slide uses "fill".');
  if (!slide.title?.trim() || long(slide.title, 44)) out.push("The title must have at most 44 letters.");
  if (long(slide.sub || "", 124)) out.push("The line under the title must have at most 124 letters.");
  for (const [tag, [least, most, letters]] of Object.entries(rule.kids)) {
    const found = node.kids.filter((k) => k.tag === tag);
    if (found.length < least || found.length > most) out.push(`"${layout}" needs ${least === most ? least : `${least} to ${most}`} <${tag}>, not ${found.length}.`);
    for (const k of found) {
      if (!k.text.trim()) out.push(`A <${tag}> is empty.`);
      else if (long(k.text, letters)) out.push(`Too long for one <${tag}>, at most ${letters} letters: "${k.text.trim().slice(0, 60)}…"`);
    }
  }
  const drawn = rule.art === "self" ? [node] : rule.art ? node.kids.filter((k) => k.tag === rule.art) : [];
  for (const k of drawn) {
    if (k.attrs.art && !drawingOf(k.attrs.art)) out.push(`There is no drawing called "${k.attrs.art}". Choose one from the list.`);
    else if (!k.attrs.art && !k.attrs.who) out.push(`Every <${k.tag}> needs a drawing: art="…" from the list.`);
  }
  const names = drawn.map((k) => k.attrs.art).filter(Boolean).map(drawingOf);
  if (new Set(names).size < names.length) out.push("The same drawing is used twice on one slide.");
  if (rule.scene && !["call", "diner"].includes(node.attrs.scene) && !(node.attrs.who && drawingOf(node.attrs.art))) out.push(`"${layout}" needs scene="call" or scene="diner", or who="…" and art="…" together.`);
  if (rule.who) {
    const speakers = new Set(node.kids.map((k) => k.attrs.who));
    if (node.kids.some((k) => !PEOPLE[k.attrs.who]) || speakers.size !== 2) out.push(`A dialogue has exactly two people from the list: ${Object.keys(PEOPLE).join(", ")}.`);
  }
  if (layout === "bars" && node.kids.some((k) => k.tag === "bar" && !(Number(k.attrs.value) > 0))) out.push('Every <bar> needs value="…", a number.');
  if (!NO_ROUNDS.includes(layout)) {
    if (!rounds || rounds.kids.length < 2 || rounds.kids.length > 3) out.push("It needs <rounds> with two or three <round>, each harder.");
    else if (rounds.kids.some((r) => long(r.text, 30))) out.push("Each <round> has at most 30 letters.");
  }
  return out;
}
/** Good enough to be shown: everything has its place, even if a rule is bent a little. */
export const isDrawable = (slide) => {
  const { node, layout } = tidy(slide.html);
  return Boolean(node) && Object.entries(LAYOUTS[layout].kids).every(([tag, [least, most]]) => { const found = node.kids.filter((k) => k.tag === tag && k.text.trim()).length; return found >= Math.min(least, 2) && found <= most + 2; });
};

/** The plan must use the look well: stages in order, a role-play, and no long run of one layout. */
export function lookPlanProblems(plan) {
  const out = [];
  const { slides, stages = [] } = plan;
  if (stages.length < 3 || stages.length > 4 || stages.some((s) => !s?.trim() || s.length > 26)) out.push('"stages" needs three or four short names, at most 26 letters each.');
  if (slides[0]?.layout !== "cover") out.push('Slide 1 uses the "cover" layout.');
  if (slides.at(-1)?.layout !== "fill") out.push('The last slide uses the "fill" layout.');
  if (slides.slice(1, -1).some((s) => ["cover", "fill"].includes(s.layout))) out.push('"cover" and "fill" are only for the first and the last slide.');
  if (!slides.some((s) => s.layout === "role")) out.push('There is no "role" slide. Every lesson has at least one role-play.');
  if (slides.some((s, i) => !(s.stage >= 1 && s.stage <= stages.length) || (i && s.stage < slides[i - 1].stage))) out.push('"stage" goes from 1 upwards and never back.');
  if (slides.some((s, i) => i > 1 && s.layout === slides[i - 1].layout && s.layout === slides[i - 2].layout)) out.push("Three slides in a row have the same layout.");
  if (new Set(slides.slice(1, -1).map((s) => s.layout)).size < 4) out.push("Use at least four different layouts between the first and the last slide.");
  if (slides.filter((s) => s.layout === "reading").length > 1) out.push('Only one slide uses "reading".');
  return out;
}

// ─── What the AI is told ────────────────────────────────────────────────────
export const LOOK_PLAN = `How a lesson looks
- Every lesson has the same calm, warm look: soft backgrounds, white cards, friendly drawings. We draw the page, the logo, the title and the page number. You choose the layout and the words.
- "stages": three or four short names that tell the learner where they are, such as "Warm up", "Build it", "Use it", "The real interview". Each slide has its "stage". Each stage has one background color, which we choose.
- "layout" for each slide:
${LAYOUT_NAMES.map((l) => `  - ${l}: ${LAYOUTS[l].for}`).join("\n")}
- Slide 1 is "cover" and the last is "fill". Use at least four different layouts in between, never the same one three times in a row, and at least one "role". The full real-life performance is a "role" slide.`;

const names = (group) => Object.entries(group).map(([n, what]) => (what ? `${n} (${what})` : n)).join(", ");
export const LOOK_CRAFT = `How to write a slide
Write only these tags. No styles, classes, colors, pictures or other code: we draw everything.
- <cover scene="call"><p>one or two warm sentences</p><point>what they can do at the end</point> two or three times <first>the first question, answered at once</first></cover>
- <cards cols="2"><card art="clock">one question or one idea<small>a short help, if needed</small></card> …</cards> cols="2" for 4 to 6 cards with a number, cols="3" for three cards to compare, with <b>a name</b> and <small>details</small> in each. Two cards are shown large.
- <drill><say>I noticed that ___, so I ___.</say><cue art="pills">the wrong dose</cue> 6 to 10 times</drill> Use ___ for a gap.
- <look who="nour,khaled" art="hospital"><ask>…</ask> three or four times</look> Or scene="diner" (two friends in a cafe) or scene="call" (an online lesson).
- <story><step art="hospital">short caption</step> exactly four times <ask>one question about the end</ask></story>
- <talk><line who="grace">…</line> three to five lines between two people</talk>
- <reading who="nour"><from>who wrote it</from><p>…</p><ask>…</ask> three or four times</reading> 110 words at most.
- <bars unit="people"><bar value="46">Too tired</bar> two to four times <think>what to talk about</think> two to four times</bars> Invented example numbers, and the line under the title says who was asked.
- <role art="meeting"><you>who the learner is</you><me>who the coach is</me><do>one thing to do</do> exactly four times</role> The slide promises a small surprise: put it in the coach note.
- <fill><line art="medal">What went really well</line> exactly three times</fill>
After the layout, on every slide but the first and the last: <rounds><round>With the words</round><round>Faster</round><round>Cover the words</round></rounds> Two or three, each harder, at most 30 letters each.

Rules
- One question or one idea in each card, in a few words. Titles: at most 44 letters. The line under the title: at most 124 letters.
- Most letters in one place: ${LAYOUT_NAMES.map((l) => `${l}: ${Object.entries(LAYOUTS[l].kids).map(([tag, [, , most]]) => `${tag} ${most}`).join(", ")}`).join("; ")}.
- art="…" is one of these drawings, by its exact name, the one closest to the meaning, and never the same twice on one slide:
${Object.entries(DRAWINGS).map(([group, list]) => `  ${group}: ${names(list)}`).join("\n")}
- who="…" is one of: ${names(PEOPLE)}. They can have any name in the text. Use who instead of art where a person fits better.`;

/** Added when photos can be found. */
export const PHOTO_CRAFT = `Photos
Real photos can take the place of a drawing. Use them only where seeing the real thing helps the learner speak: a real place, a job, a city, food, an object they need to name, people doing something to describe. Keep the drawings for ideas, feelings, questions and quick drills.
- Add photo="…" beside art, who or scene, never in place of them: when no good photo is found, the drawing is shown. In 2 to 4 plain English words, the most important first, say what the photo shows, such as photo="hotel reception desk" or photo="nurse with patient". Common words find the best photos. No names, no brands, no words to be read in the photo.
- It works on <cover>, <look> and <role>, on every <card> when there are two or three cards, and on every <step> of a story. In one row, all have a photo or none, each a different one.
- Three to six photos in the whole lesson are enough, and "look" is the best place for one. Never use a photo of a person for something bad, such as a thief or a lazy worker.
- If the photo is what they talk about, write questions that fit any photo of it, because you don't see which one is chosen.`;

export const LOOK_FORMAT = `Reply with only the slides, each in exactly this form:
===SLIDE 3===
title: the title the learner sees
sub: one short line with the instruction, or empty
note:
Do: how to run it, in one or two short sentences
Rounds: what changes in round 2 and round 3
Listen for: the phrase or sound that matters
Answers: only if the slide has right answers
Surprise: one thing the coach can say or do to make them react
content:
<cards cols="2">...</cards><rounds>...</rounds>
===END===`;

const SLIDE = /===(SLIDE|NEW AFTER) (\d+)===\s*title:([^\n]*)\n(?:\s*sub:([^\n]*)\n)?\s*note:([\s\S]*?)\n\s*(?:content|html):\s*(?:```(?:html|xml)?\s*)?([\s\S]*?)(?:```\s*)?===END===/g;
/** Every complete slide in an answer, also while it is still being written. */
export const readLook = (text) => [...String(text).matchAll(SLIDE)].map((m) => ({
  isNew: m[1] === "NEW AFTER", n: Number(m[2]),
  slide: { look: true, title: m[3].trim().slice(0, 90), sub: (m[4] || "").trim().slice(0, 260), note: m[5].trim().slice(0, 3000), html: tidy(m[6]).html || m[6].trim().slice(0, 8000) },
})).filter((x) => x.slide.html);
export const lookBlock = (s, n) => `===SLIDE ${n}===\ntitle: ${s.title}\nsub: ${s.sub || ""}\nnote:\n${s.note}\ncontent:\n${s.html}\n===END===`;

/** `broken` is a list of { slide, n, problems }. */
export const mendPrompt = (broken) => `These slides break the rules of the look.

${broken.map(({ slide, n, problems }) => `Slide ${n}:\n${problems.map((p) => `- ${p}`).join("\n")}\n\n${lookBlock(slide, n)}`).join("\n\n")}

Send ${broken.map((b) => `slide ${b.n}`).join(", ")} again with these fixed. Keep the practice and what was good. Shorten sentences without losing their meaning.`;
export const newKey = () => randomBytes(5).toString("hex");
