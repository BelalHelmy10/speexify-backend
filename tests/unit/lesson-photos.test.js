import test from "node:test";
import assert from "node:assert/strict";
import { addPhotos, forgetSearches, otherPhoto, photoParts, photosReady, searchPhotos } from "../../src/services/lessonMaker/photos.js";
import { photosIn, tidy } from "../../src/services/lessonMaker/look.js";
import { slideSystem } from "../../src/services/lessonMaker/prompts.js";
import { askGemini } from "../../src/services/lessonMaker/gemini.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const photo = (id, host = "pixabay.com") => ({ id, user: `P${id}`, pageURL: `https://pixabay.com/photos/${id}/`, webformatURL: `https://${host}/get/${id}_640.jpg`, largeImageURL: `https://${host}/get/${id}_1280.jpg` });
const keep = async (jpeg) => { assert.ok(Buffer.isBuffer(jpeg)); return "local:x"; };
const slide = (query, extra = {}) => ({ look: true, title: "At the desk", html: `<look scene="diner" photo="${query}"><ask>Where are they?</ask></look>`, ...extra });
function withPixabay(t, found) {
  process.env.PIXABAY_API_KEY = "test-key";
  forgetSearches();
  t.after(() => { process.env.PIXABAY_API_KEY = ""; });
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    seen.push(String(url));
    if (/\/get\//.test(String(url))) return new Response(JPEG);
    const at = new URL(url).searchParams;
    assert.equal(at.get("safesearch"), "true");
    const list = at.get("id") ? [photo(Number(at.get("id")))] : found(at.get("q"));
    return list ? Response.json({ hits: list }) : new Response("no", { status: 500 });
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
  process.env.PIXABAY_API_KEY = "";
  assert.equal(photosReady(), false);
  const slides = [slide("hotel desk")];
  assert.equal(await addPhotos(slides, async () => { throw new Error("not asked"); }), slides);
  assert.ok(!slideSystem({ look: true }).includes("Real photos"));
});

test("the AI looks at every photo; only good ones are used, once in a lesson", async (t) => {
  const seen = withPixabay(t, (q) => (q === "nothing" ? [] : q === "broken" ? null : [photo(1), photo(2), photo(3), photo(9, "evil.example")]));
  assert.ok(slideSystem({ look: true }).includes("Real photos"));
  let shown;
  const look = async ({ parts, schema }) => { shown = parts; assert.ok(schema.properties.places); return { places: [{ place: 1, good: [2, 3, 7] }, { place: 2, good: [2, 1] }, { place: 9, good: [1] }] }; };
  const out = await addPhotos([slide("hotel desk"), slide("hotel lobby"), slide("nothing"), slide("broken"), { title: "old look", html: "<p>x</p>" }], look, keep);
  assert.ok(seen.some((u) => u.includes("key=test-key") && u.includes("q=hotel+desk") && u.includes("image_type=photo")));
  assert.ok(seen.some((u) => u.endsWith("/get/2_1280.jpg")), "the large one is copied");
  assert.equal(shown.filter((p) => p.image).length, 6, "three real Pixabay photos for each of two places");
  assert.match(shown[0].text, /Place 1\. It should show: hotel desk\. The slide is "At the desk"/);
  assert.equal(shown.find((p) => p.image).image, JPEG.toString("base64"));
  assert.deepEqual([out[0].photos["hotel desk"].id, out[0].photos["hotel desk"].by, out[0].photos["hotel desk"].file, out[0].photos["hotel desk"].others], [2, "P2", "local:x", [3]]);
  assert.equal(out[1].photos["hotel lobby"].id, 1, "photo 2 is already on another slide");
  assert.equal(out[2].photos.nothing, null);
  assert.equal(out[3].photos.broken, null);
  assert.equal(out[4].photos, undefined);
  // Nothing new to look for: nobody is asked again.
  const calls = seen.length;
  await addPhotos(out, async () => { throw new Error("not asked"); }, keep);
  assert.equal(seen.length, calls);
});

test("a photo nobody could look at isn't used", async (t) => {
  withPixabay(t, () => [photo(1)]);
  const [out] = await addPhotos([slide("hotel desk")], async () => { throw new Error("limit"); }, keep);
  assert.equal(out.photos, undefined);
});

test("a photo that can't be copied isn't used, and the others still are", async (t) => {
  withPixabay(t, (q) => (q === "one" ? [photo(1)] : [photo(2)]));
  let n = 0;
  const [a, b] = await addPhotos([slide("one"), slide("two")], async () => ({ places: [{ place: 1, good: [1] }, { place: 2, good: [1] }] }), async () => { n += 1; if (n === 1) throw new Error("full"); return "local:y"; });
  assert.deepEqual([a.photos.one, b.photos.two.file], [null, "local:y"]);
});

test("a long search gets shorter until it finds something, and is remembered for a day", async (t) => {
  const seen = withPixabay(t, (q) => (q === "nurse patient" ? [photo(1), photo(2), photo(3)] : []));
  assert.equal((await searchPhotos("nurse with a patient near window light")).length, 3);
  assert.deepEqual(seen.map((u) => new URL(u).searchParams.get("q")), ["nurse patient window light", "nurse patient window", "nurse patient"]);
  await searchPhotos("nurse with a patient near window light");
  assert.equal(seen.length, 3);
});

test("the coach takes another photo, or the drawing", async (t) => {
  withPixabay(t, () => []);
  const photos = { q: { id: 1, file: "local:a", by: "", page: "", others: [2, 3] } };
  const next = await otherPhoto(photos, "q", "next", keep);
  assert.deepEqual([next.q.id, next.q.file, next.q.others.map((o) => o.id ?? o)], [2, "local:x", [3, 1]]);
  const again = await otherPhoto(await otherPhoto(next, "q", "next", keep), "q", "next", async () => { throw new Error("we have it already"); });
  assert.deepEqual([again.q.id, again.q.file], [1, "local:a"]);
  assert.deepEqual(await otherPhoto(photos, "q", "remove"), { q: null });
  assert.equal(await otherPhoto({ q: { id: 1, others: [] } }, "q", "next", keep), null);
  assert.equal(await otherPhoto(undefined, "q", "next", keep), null);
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
