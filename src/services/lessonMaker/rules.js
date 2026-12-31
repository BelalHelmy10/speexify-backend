// The checks a planned lesson must pass, and how the AI's answers are read.
import { isAlike } from "./had.js";
import { lookPlanProblems } from "./look.js";
import { LENGTHS, lengthFor } from "./prompts.js";

const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const sum = (list, key) => list.reduce((total, item) => total + (Number(item[key]) || 0), 0);

/** The numbers shown to the admin. They come from the plan, so they are estimates. */
export function practiceNumbers(plan) {
  const slides = plan?.slides || [];
  const minutes = Math.round(sum(slides, "minutes"));
  return { minutes, speakingMinutes: Math.round(sum(slides, "speakingMinutes")), turns: Math.round(sum(slides, "turns")) };
}

/** Is there enough speaking in this plan? Returns what is missing, in words the AI can act on. */
export function planProblems(plan, wanted = {}) {
  const out = [];
  const slides = plan.slides;
  const minutes = Number(wanted.minutes) || plan.minutes;
  const [least, most] = LENGTHS[lengthFor(minutes)];
  if (wanted.level && plan.level !== wanted.level) out.push(`The coach asked for level ${wanted.level}, not ${plan.level}.`);
  if (plan.minutes !== minutes) out.push(`The coach asked for ${minutes} minutes, not ${plan.minutes}.`);
  if (slides.length < least || slides.length > most) out.push(`There are ${slides.length} slides. A ${minutes}-minute lesson needs ${least} to ${most}.`);
  const total = sum(slides, "minutes");
  if (Math.abs(total - minutes) > minutes * 0.15) out.push(`The slides add up to ${total} minutes, but the lesson is ${minutes}.`);
  const speaking = sum(slides, "speakingMinutes");
  if (speaking < total * 0.75) out.push(`The learner speaks for only ${speaking} of ${total} minutes. It must be at least three quarters.`);
  slides.forEach((s, i) => {
    const name = `Slide ${i + 1} (${s.title})`;
    if (s.speakingMinutes > s.minutes) out.push(`${name}: the speaking time is longer than the slide.`);
    if (s.rounds.length < 2 && !["cover", "fill"].includes(s.layout)) out.push(`${name} has no second, harder round.`);
    if (i > 0 && s.layout !== "fill" && s.turns < 4 && s.speakingMinutes < 3) out.push(`${name} gives the learner too little to say.`);
  });
  if (slides[0]?.minutes > 3) out.push("Slide 1 is too long. The learner should be speaking within a minute.");
  if (slides.filter((s) => s.kind === "text").length > 1) out.push("There is more than one reading text.");
  if (!slides.slice(-4).some((s) => s.kind === "real")) out.push("Nothing near the end has the learner do the real thing from start to finish.");
  if (plan.targets.length < 5 || plan.targets.length > 11) out.push(`There are ${plan.targets.length} phrases to practice. Choose 6 to 9 and one pattern.`);
  const rare = plan.targets.filter((t) => slides.filter((s) => s.uses.some((u) => same(u, t))).length < 3);
  if (rare.length) out.push(`These come back on fewer than three slides: ${rare.join("; ")}.`);
  out.push(...lookPlanProblems(plan));
  if (!plan.asked?.length) out.push('"asked" is empty. List what the coach asked for and the slides that practice each thing.');
  for (const { want, slides: at } of plan.asked || []) if (!at?.some((n) => slides[n - 1])) out.push(`The coach asked for this and no slide practices it: ${want}.`);
  for (const lesson of (wanted.had || []).filter((h) => isAlike(plan, h)).slice(0, 3)) out.push(`It's too close to a lesson this learner already had, “${lesson.title}”. Keep what the coach asked for, with new situations and mostly new phrases.`);
  return out;
}

const SLIDE = /===(SLIDE|NEW AFTER) (\d+)===\s*title:([^\n]*)\n\s*logo:\s*(tl|tr|bl|br)\s+(dark|light)[^\n]*\n\s*note:([\s\S]*?)\n\s*html:\s*(?:```(?:html)?\s*)?([\s\S]*?)(?:```\s*)?===END===/g;
const MAX_HTML = 60_000;

/** Every complete slide in an answer, also while the answer is still being written. */
export function readSlides(text) {
  return [...text.matchAll(SLIDE)]
    .map((m) => ({
      isNew: m[1] === "NEW AFTER",
      n: Number(m[2]),
      slide: { title: m[3].trim().slice(0, 160), logo: m[4], tone: m[5], note: m[6].trim().slice(0, 3000), html: m[7].trim() },
    }))
    .filter((x) => x.slide.html && x.slide.html.length <= MAX_HTML);
}
export const readRemovals = (text) => [...text.matchAll(/===REMOVE (\d+)===/g)].map((m) => Number(m[1]));
export const readReply = (text) => text.match(/reply:\s*([^\n]+)/i)?.[1].trim().slice(0, 600) || "";

/** Puts the changed, added and removed slides into the lesson. Returns null when nothing changes. */
export function applyChange(slides, found, removed) {
  if (!found.length && !removed.length) return null;
  const out = [];
  let at = null;
  const mark = () => { at ??= out.length; };
  slides.forEach((slide, i) => {
    const n = i + 1;
    if (!removed.includes(n)) {
      const changed = found.find((x) => !x.isNew && x.n === n);
      if (changed) mark();
      out.push(changed ? changed.slide : slide);
    }
    for (const added of found.filter((x) => x.isNew && x.n === n)) {
      mark();
      out.push(added.slide);
    }
  });
  if (!out.length) return null;
  return { slides: out, at: Math.min(at ?? 0, out.length - 1) };
}
