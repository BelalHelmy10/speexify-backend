import test from "node:test";
import assert from "node:assert/strict";
import { internationalPhone, isValidPhone, normalizePhone } from "../../src/lib/phone.js";

test("normalizePhone stores international numbers in a compact format", () => {
  assert.equal(normalizePhone("+20 (10) 1234-5678"), "+201012345678");
  assert.equal(normalizePhone("010 1234 5678"), "01012345678");
});

test("normalizePhone treats blank values as no phone", () => {
  assert.equal(normalizePhone(""), null);
  assert.equal(normalizePhone(null), null);
  assert.equal(isValidPhone("   "), false);
});

test("normalizePhone rejects numbers outside the supported digit range", () => {
  assert.equal(isValidPhone("1234567"), false);
  assert.equal(isValidPhone("1234567890123456"), false);
  assert.throws(() => normalizePhone("1234567"), /8 to 15 digits/);
});

test("internationalPhone adds Egypt's code to local mobiles and never guesses another country", () => {
  assert.equal(internationalPhone("0100 123 4567"), "+201001234567");
  assert.equal(internationalPhone("٠١٠٠١٢٣٤٥٦٧"), "+201001234567");
  assert.equal(internationalPhone("00966 50 123 4567"), "+966501234567");
  assert.equal(internationalPhone("+971 50 123 4567"), "+971501234567");
  assert.equal(internationalPhone("0501234567"), null);
  assert.equal(internationalPhone("123"), null);
  assert.equal(internationalPhone(null), null);
});
