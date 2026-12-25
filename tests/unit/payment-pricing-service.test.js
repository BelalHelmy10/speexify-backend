import assert from "node:assert/strict";
import test from "node:test";
import { REGIONAL_PRICES } from "../../src/config/regionalPrices.js";
import {
  buildDisplayPrice,
  buildPaymentQuote,
  getTrustedCountryFromHeaders,
  normalizeDiscountCode,
  resolvePaymentCountry,
  validateDiscount,
} from "../../src/services/paymentPricingService.js";

test("buildPaymentQuote computes EGP amount from server package and discount data", async () => {
  const quote = await buildPaymentQuote({
    pkg: {
      id: 7,
      active: true,
      priceType: "BUNDLE",
      priceUSD: 1000,
    },
    discount: {
      id: 3,
      code: "SAVE20",
      active: true,
      percentage: 20,
      expiresAt: null,
      maxUses: null,
      usedCount: 0,
    },
    countryCode: "EG",
  });

  assert.equal(quote.packageId, 7);
  assert.equal(quote.discountCodeId, 3);
  assert.equal(quote.discountPercentage, 20);
  assert.equal(quote.displayCurrency, "EGP");
  assert.equal(quote.displayAmountCents, 80000);
  assert.equal(quote.egpAmountCents, 80000);
});

test("buildPaymentQuote rejects packages that cannot be bought online", async () => {
  await assert.rejects(
    () =>
      buildPaymentQuote({
        pkg: {
          id: 8,
          active: true,
          priceType: "CUSTOM",
          priceUSD: 1000,
        },
        discount: null,
        countryCode: "EG",
      }),
    {
      code: "CUSTOM_PACKAGE",
      status: 400,
    }
  );
});

test("discount helpers normalize codes and reject exhausted discounts", () => {
  assert.equal(normalizeDiscountCode(" save20 "), "SAVE20");
  assert.equal(
    validateDiscount({
      id: 1,
      code: "USED",
      active: true,
      percentage: 10,
      expiresAt: null,
      maxUses: 5,
      usedCount: 5,
    }),
    null
  );
});

test("trusted payment country ignores generic client-controlled country headers", () => {
  assert.equal(
    getTrustedCountryFromHeaders({
      headers: {
        "x-country-code": "EG",
      },
    }),
    null
  );

  assert.equal(
    getTrustedCountryFromHeaders({
      headers: {
        "cf-ipcountry": "US",
      },
    }),
    "US"
  );
});

test("a website visitor is placed by Vercel's header, not by Vercel's own server location", async () => {
  const website = {"cf-ipcountry": "DE", "x-vercel-id": "fra1::x", "x-vercel-ip-country": "SA"};
  assert.equal(getTrustedCountryFromHeaders({headers: website}), "SA");
  // A server in Dubai must not make an Egyptian visitor look Emirati.
  const noCountry = {"cf-ipcountry": "AE", "cf-connecting-ip": "76.76.21.21", "x-vercel-ip-country": "XX", "x-vercel-forwarded-for": "127.0.0.1"};
  assert.equal(getTrustedCountryFromHeaders({headers: noCountry}), null);
  assert.equal((await resolvePaymentCountry({headers: noCountry})).countryCode, "EG");
  // Render adds x-forwarded-host to direct calls too; they keep Cloudflare's country.
  assert.equal(getTrustedCountryFromHeaders({headers: {"cf-ipcountry": "SA", "x-forwarded-host": "api"}}), "SA");
});

test("every Gulf country prices all eight packs, and bigger packs cost less per session", () => {
  for (const [country, region] of Object.entries(REGIONAL_PRICES)) {
    for (const format of ["1on1", "group"]) {
      const rates = [4, 12, 24, 48].map((sessions) => {
        const price = buildDisplayPrice({catalogKey: `${format}-${sessions}`, active: true, priceUSD: 1000}, country);
        assert.equal(price.displayCurrency, region.currency);
        return price.displayAmount / sessions;
      });
      assert.deepEqual(rates, [...rates].sort((a, b) => b - a), `${country} ${format}`);
    }
  }
});
