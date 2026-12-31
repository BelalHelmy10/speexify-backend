import test from "node:test";
import assert from "node:assert/strict";
import { addPhotos, otherPhoto, photoParts, photosReady } from "../../src/services/lessonMaker/photos.js";
import { photosIn, tidy } from "../../src/services/lessonMaker/look.js";
import { slideSystem } from "../../src/services/lessonMaker/prompts.js";
import { askGemini } from "../../src/services/lessonMaker/gemini.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const photo = (id, host = "images.pexels.com") => ({ id, photographer: `P${id}`, url: `https://www.pexels.com/photo/${id}/`, alt: "", src: { large: `https://${host}/photos/${id}/l.jpeg`, medium: `https://${host}/photos/${id}/m.jpeg` } });
const slide = (query, extra = {}) => ({ look: true, title: "At the desk", html: `<look scene="diner" photo="${query}"><ask>Where are they?</ask></look>`, ...extra });
function withPexels(t, found) {
  process.env.PEXELS_API_KEY = "test-key";
  t.after(() => { process.env.PEXELS_API_KEY = ""; });
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    seen.push([String(url), options?.headers?.Authorization]);
    if (String(url).startsWith("https://images.")) return new Response(JPEG);
    const list = found(new URL(url).searchParams.get("query"));
    return list ? Response.json({ photos: list }) : new Response("no", { status: 500 });
  });
  return seen;
}

test("photos are only asked for where they are large enough, and all or none in a row", () => {
  const card = (q, art) => `<card art="${art}"${q ? ` photo="${q}"` : ""}>x</card>`;
  const words = (html) => photosIn(html).map((p) => p.query);
  assert.deepEqual(words('<look scene="diner" photo="Hotel  Reception! Desk"><ask>x</ask></look>'), ["hotel reception desk"]);
  assert.deepEqual(words(`<cards>${card("a pool", "sun")}${card("a beach", "boat")}</cards>`), ["a pool", "a beach"]);
  assert.deepEqual(words(`<cards>${card("a pool", "sun")}${card("", "boat")}</cards>`), []);
  assert.deepEqual(words(`<cards>${card("a pool", "sun")}${card("a pool", "boat")}</cards>`), [], "never the same one twice");
  assert.deepEqual(words(`<cards>${["a", "b", "c", "d"].map((q) => card(q, "sun")).join("")}</cards>`), [], "too small in four cards");
  assert.deepEqual(words('<drill><say>I ___.</say><cue art="sun" photo="sun">x</cue></drill>'), []);
  assert.match(tidy('<look scene="call" photo="a <b> desk"><ask>x</ask></look>').html, /photo="a b desk"/);
});

test("without a key nothing is asked for, and the AI isn't told about photos", async () => {
  process.env.PEXELS_API_KEY = "";
  assert.equal(photosReady(), false);
  const slides = [slide("hotel desk")];
  assert.equal(await addPhotos(slides, async () => { throw new Error("not asked"); }), slides);
  assert.ok(!slideSystem({ look: true }).includes("Real photos"));
});

test("the AI looks at every photo; only good ones are used, once in a lesson", async (t) => {
  const seen = withPexels(t, (q) => (q === "nothing" ? [] : q === "broken" ? null : [photo(1), photo(2), photo(3), photo(9, "evil.example")]));
  assert.ok(slideSystem({ look: true }).includes("Real photos"));
  let shown;
  const look = async ({ parts, schema }) => { shown = parts; assert.ok(schema.properties.places); return { places: [{ place: 1, good: [2, 3, 7] }, { place: 2, good: [2, 1] }, { place: 9, good: [1] }] }; };
  const out = await addPhotos([slide("hotel desk"), slide("hotel lobby"), slide("nothing"), slide("broken"), { title: "old look", html: "<p>x</p>" }], look);
  assert.deepEqual(seen.find(([u]) => u.includes("query=hotel+desk"))[1], "test-key");
  assert.equal(shown.filter((p) => p.image).length, 6, "three real Pexels photos for each of two places");
  assert.match(shown[0].text, /Place 1\. It should show: hotel desk\. The slide is "At the desk"/);
  assert.equal(shown.find((p) => p.image).image, JPEG.toString("base64"));
  assert.deepEqual([out[0].photos["hotel desk"].id, out[0].photos["hotel desk"].by, out[0].photos["hotel desk"].others.map((o) => o.id)], [2, "P2", [3]]);
  assert.equal(out[1].photos["hotel lobby"].id, 1, "photo 2 is already on another slide");
  assert.equal(out[2].photos.nothing, null);
  assert.equal(out[3].photos.broken, null);
  assert.equal(out[4].photos, undefined);
  // Nothing new to look for: nobody is asked again.
  const calls = seen.length;
  await addPhotos(out, async () => { throw new Error("not asked"); });
  assert.equal(seen.length, calls);
});

test("a photo nobody could look at isn't used", async (t) => {
  withPexels(t, () => [photo(1)]);
  const [out] = await addPhotos([slide("hotel desk")], async () => { throw new Error("limit"); });
  assert.equal(out.photos, undefined);
});

test("the coach takes another photo, or the drawing", () => {
  const p = (id, others) => ({ id, src: `s${id}`, by: "", page: "", ...(others ? { others } : {}) });
  const photos = { q: p(1, [p(2), p(3)]) };
  const next = otherPhoto(photos, "q", "next");
  assert.deepEqual([next.q.id, next.q.others.map((o) => o.id)], [2, [3, 1]]);
  assert.deepEqual(otherPhoto(photos, "q", "remove"), { q: null });
  assert.equal(otherPhoto({ q: p(1, []) }, "q", "next"), null);
  assert.equal(otherPhoto(undefined, "q", "next"), null);
  assert.equal(photoParts([{ query: "a", title: "b", beside: "c", found: [{ id: 1 }] }], new Map()).length, 1);
});

test("Gemini gets the pictures between the words", async (t) => {
  process.env.GEMINI_API_KEY = "test-key";
  t.after(() => { process.env.GEMINI_API_KEY = ""; });
  let body;
  t.mock.method(globalThis, "fetch", async (_, options) => { body = JSON.parse(options.body); return new Response(['{"event_type":"step.delta","delta":{"type":"text","text":"{}"}}', '{"event_type":"interaction.completed","interaction":{"status":"completed"}}'].map((d) => `data: ${d}\n\n`).join("")); });
  await askGemini({ model: "gemini-helium", system: "S", prompt: "P", effort: "low", parts: [{ text: "Photo 1:" }, { image: "QUJD" }] });
  assert.deepEqual(body.input, [{ type: "text", text: "P" }, { type: "text", text: "Photo 1:" }, { type: "image", data: "QUJD", mime_type: "image/jpeg" }]);
});
