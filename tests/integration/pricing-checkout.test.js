import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { createPricingRouter } from "../../src/routes/pricing.js";
import { createPaymentsRouter } from "../../src/routes/payments.js";
import { clearRateCache } from "../../src/services/currencyService.js";
import { resolvePaymentCountry } from "../../src/services/paymentPricingService.js";
import { readPricingToken, signPricingToken } from "../../src/services/pricingQuoteService.js";

function setup(country = "EG") {
  const pkg = {id: 3, catalogKey: "1on1-24", title: "Intensive", active: true, deletedAt: null,
    priceUSD: 5040, priceType: "BUNDLE", sessionsPerPack: 24, durationMin: 60,
    pricingOverrides: null};
  const discount = {id: 9, code: "SAVE10", active: true, percentage: 10};
  const orders = new Map();
  const sent = [];
  let providerState = {status: "transaction_not_found"};
  let statusPollState = {status: "transaction_not_found"};
  const db = {package: {findMany: async () => [pkg], findUnique: async () => pkg},
    discountCode: {findUnique: async ({where}) => where.code === "SAVE10" ? discount : null}};
  const app = express(); app.use(express.json());
  app.use("/pricing", createPricingRouter({db, resolveCountry: async () => ({countryCode: country, source: "test"})}));
  app.use("/payments", createPaymentsRouter({prisma: db,
    requireAuth: (req, _res, next) => {req.user = {id: 1}; next();},
    orderExists: async id => orders.has(id), getOrderById: async id => orders.get(id),
    createPendingOrder: async data => {const order = {...data, id: data.orderId, status: "pending"}; orders.set(order.id, order); return order;},
    markOrderPendingForRetry: async () => {},
    reconcileOrderFromPaymob: async () => {
      if (providerState instanceof Error) throw providerState;
      return providerState;
    },
    reconcileOrderFromPaymobForStatusPoll: async id => {
      if (statusPollState.status === "paid") {
        orders.set(id, {...orders.get(id), status: "paid",
          userPackage: {id: 42, title: "Intensive", sessionsTotal: 24, sessionsUsed: 0, status: "active"}});
      }
      return statusPollState;
    },
    createPaymentIntention: async data => {sent.push(data); return {checkoutUrl: "https://example.test/payment", intentionId: "test"};},
  }));
  return {app, pkg, discount, orders, sent,
    setProviderState: state => {providerState = state;},
    setStatusPollState: state => {statusPollState = state;}};
}

test("catalog → signed quote → stored order → Paymob agree wherever the EGP price applies", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ok: false});
  clearRateCache();
  try {
    for (const country of ["EG", "US", "GB", "FR"]) {
      const {app, orders, sent} = setup(country);
      const catalog = (await request(app).get("/pricing/catalog").expect(200)).body;
      const quote = (await request(app).post("/pricing/quote").send({packageId: 3, regionToken: catalog.regionToken}).expect(200)).body;
      assert.equal(catalog.packages[0].pricing.displayAmount, quote.pricing.displayAmount);
      assert.equal(quote.pricing.countryCode, country);
      assert.equal(quote.pricing.displayAmount, 5040);
      assert.equal(quote.pricing.displayCurrency, "EGP");
      assert.equal(quote.pricing.amountCents, 504000);
      const paid = (await request(app).post("/payments/create-intent").send({orderId: "fresh", packageId: 3, quoteToken: quote.quoteToken}).expect(200)).body;
      assert.equal(paid.pricing.amountCents, quote.pricing.amountCents);
      assert.equal(paid.chargeAmountEGP * 100, sent[0].amountCents);
      assert.equal(orders.get("fresh").amountCents, sent[0].amountCents);
      assert.equal(orders.get("fresh").pricingSnapshot.displayCurrency, quote.pricing.displayCurrency);
      const discounted = (await request(app).post("/pricing/quote").send({packageId: 3, regionToken: catalog.regionToken, discountCode: " save10 "}).expect(200)).body;
      const discountedPayment = (await request(app).post("/payments/create-intent").send({orderId: "discounted", packageId: 3, quoteToken: discounted.quoteToken, discountCode: "SAVE10"}).expect(200)).body;
      assert.equal(discountedPayment.pricing.amountCents, discounted.pricing.amountCents);
      assert.equal(discounted.pricing.displayAmount, 4536);
      assert.equal(discounted.pricing.displayCurrency, "EGP");
    }
  } finally {globalThis.fetch = originalFetch; clearRateCache();}
});

test("each Gulf country sees its own price, and Paymob charges the EGP equivalent of it", async () => {
  const originalFetch = globalThis.fetch;
  const rates = {SAR: 14.37, AED: 14.67, KWD: 173.17, QAR: 14.8, OMR: 140.14, BHD: 143.31};
  globalThis.fetch = async url => ({ok: true, json: async () => ({rates: {EGP: rates[String(url).slice(-3)]}})});
  clearRateCache();
  try {
    for (const [country, currency, amount] of [
      ["SA", "SAR", 1190], ["AE", "AED", 1290], ["KW", "KWD", 99],
      ["QA", "QAR", 1250], ["OM", "OMR", 103], ["BH", "BHD", 103],
    ]) {
      const {app, orders, sent} = setup(country);
      const catalog = (await request(app).get("/pricing/catalog").expect(200)).body;
      assert.equal(catalog.packages[0].pricing.displayAmount, amount);
      assert.equal(catalog.packages[0].pricing.displayCurrency, currency);
      const quote = (await request(app).post("/pricing/quote").send({packageId: 3, regionToken: catalog.regionToken}).expect(200)).body;
      const cents = Math.round(amount * rates[currency]) * 100;
      assert.equal(quote.pricing.displayAmount, amount);
      assert.equal(quote.pricing.amountCents, cents);
      assert.equal(quote.pricing.currency, "EGP");
      await request(app).post("/payments/create-intent").send({orderId: "gulf", packageId: 3, quoteToken: quote.quoteToken}).expect(200);
      assert.deepEqual([sent[0].amountCents, sent[0].currency], [cents, "EGP"]);
      assert.equal(orders.get("gulf").displayCurrency, currency);
      assert.equal(orders.get("gulf").displayAmountCents, amount * 100);
      const discounted = (await request(app).post("/pricing/quote").send({packageId: 3, regionToken: catalog.regionToken, discountCode: "SAVE10"}).expect(200)).body;
      assert.equal(discounted.pricing.displayAmount, Math.round(amount * 0.9));
      assert.equal(discounted.pricing.originalAmount, amount);
    }
  } finally {globalThis.fetch = originalFetch; clearRateCache();}
});

test("a visitor whose country is known is not told it was a guess", async () => {
  const visitors = [{countryCode: "EG", source: "default"}, {countryCode: "EG", source: "trusted_header"}];
  const app = express();
  app.use("/pricing", createPricingRouter({db: {package: {findMany: async () => []}}, resolveCountry: async () => visitors.shift()}));
  assert.equal((await request(app).get("/pricing/catalog").expect(200)).body.countrySource, "default");
  assert.equal((await request(app).get("/pricing/catalog").expect(200)).body.countrySource, "trusted_header");
});

test("a Gulf price is never charged when the exchange rate is unavailable", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ok: false});
  clearRateCache();
  try {
    const {app, sent} = setup("SA");
    await request(app).post("/pricing/quote").send({packageId: 3}).expect(503);
    assert.equal(sent.length, 0);
  } finally {globalThis.fetch = originalFetch; clearRateCache();}
});

test("missing, modified, expired and changed-price quotes cannot create an order or call Paymob", async () => {
  const {app, pkg, orders, sent} = setup();
  const quote = (await request(app).post("/pricing/quote").send({packageId: 3}).expect(200)).body;
  const body = {orderId: "unsafe", packageId: 3};
  await request(app).post("/payments/create-intent").send(body).expect(409);
  await request(app).post("/payments/create-intent").send({...body, quoteToken: quote.quoteToken + "x"}).expect(409);
  const expired = signPricingToken("checkout", readPricingToken(quote.quoteToken, "checkout"), -1);
  await request(app).post("/payments/create-intent").send({...body, quoteToken: expired}).expect(409);
  pkg.priceUSD += 1;
  const changed = await request(app).post("/payments/create-intent").send({...body, quoteToken: quote.quoteToken}).expect(409);
  assert.equal(changed.body.code, "PRICE_CHANGED");
  assert.equal(orders.size, 0); assert.equal(sent.length, 0);
});

test("changed, expired and invalid discounts cannot bypass the quote", async () => {
  const {app, discount, sent} = setup();
  await request(app).post("/pricing/quote").send({packageId: 3, discountCode: "NOPE"}).expect(400);
  const quote = (await request(app).post("/pricing/quote").send({packageId: 3, discountCode: "SAVE10"}).expect(200)).body;
  const body = {orderId: "discount", packageId: 3, quoteToken: quote.quoteToken};
  await request(app).post("/payments/create-intent").send(body).expect(409);
  discount.active = false;
  await request(app).post("/payments/create-intent").send({...body, discountCode: "SAVE10"}).expect(400);
  assert.equal(sent.length, 0);
});

test("existing and recovered orders return the stored amount, including legacy orders without a snapshot", async () => {
  const {app, orders, sent} = setup();
  orders.set("old", {id: "old", packageId: 3, userId: 1, amountCents: 380000, currency: "EGP", status: "pending"});
  const quote = (await request(app).post("/pricing/quote").send({packageId: 3}).expect(200)).body;
  const repeated = (await request(app).post("/payments/create-intent").send({orderId: "old", packageId: 3, quoteToken: quote.quoteToken}).expect(200)).body;
  const recovered = (await request(app).post("/payments/orders/old/retry-intent").expect(200)).body;
  assert.equal(repeated.pricing.amountCents, 380000);
  assert.equal(recovered.chargeAmountEGP, 3800);
  assert.ok(sent.every(p => p.amountCents === 380000 && p.currency === "EGP"));
  orders.get("old").userId = 2;
  await request(app).post("/payments/orders/old/retry-intent").expect(403);
});

test("a verified payment or a pending provider transaction cannot be charged again", async () => {
  const {app, orders, sent, setProviderState} = setup();
  orders.set("old", {id: "old", packageId: 3, userId: 1, amountCents: 380000, currency: "EGP", status: "pending"});

  setProviderState({status: "paid"});
  await request(app).post("/payments/create-intent").send({orderId: "old", packageId: 3}).expect(409);
  await request(app).post("/payments/orders/old/retry-intent").expect(409);

  setProviderState({status: "payment_pending"});
  await request(app).post("/payments/create-intent").send({orderId: "old", packageId: 3}).expect(409);
  await request(app).post("/payments/orders/old/retry-intent").expect(409);

  setProviderState(new Error("provider unavailable"));
  await request(app).post("/payments/create-intent").send({orderId: "old", packageId: 3}).expect(500);
  await request(app).post("/payments/orders/old/retry-intent").expect(500);
  assert.equal(sent.length, 0);
});

test("a payment-status poll reflects provider-confirmed fulfillment", async () => {
  const {app, orders, setStatusPollState} = setup();
  orders.set("old", {id: "old", packageId: 3, userId: 1, amountCents: 380000, currency: "EGP", status: "pending"});
  setStatusPollState({status: "paid"});
  const response = await request(app).get("/payments/orders/old").expect(200);
  assert.equal(response.body.status, "paid");
  assert.equal(response.body.userPackage.status, "active");
});

test("unknown geography has the same Egypt fallback in production", async () => {
  const before = process.env.NODE_ENV;
  const allow = process.env.PAYMENT_ALLOW_CLIENT_REGION_HINT;
  process.env.NODE_ENV = "production";
  process.env.PAYMENT_ALLOW_CLIENT_REGION_HINT = "false";
  try {assert.equal((await resolvePaymentCountry({headers: {}, ip: "127.0.0.1"}, "US")).countryCode, "EG");}
  finally {process.env.NODE_ENV = before; if (allow == null) delete process.env.PAYMENT_ALLOW_CLIENT_REGION_HINT; else process.env.PAYMENT_ALLOW_CLIENT_REGION_HINT = allow;}
});

test("a one-on-one pack bought as 30-minute sessions keeps the price and doubles the sessions", async () => {
  const {app, orders, sent} = setup();
  const catalog = (await request(app).get("/pricing/catalog").expect(200)).body;
  assert.deepEqual(catalog.packages[0].sessionLengths, [60, 30]);
  const quote = (await request(app).post("/pricing/quote").send({packageId: 3, regionToken: catalog.regionToken}).expect(200)).body;
  await request(app).post("/payments/create-intent").send({orderId: "short", packageId: 3, quoteToken: quote.quoteToken, minutesPerSession: 30}).expect(200);
  assert.equal(sent[0].amountCents, 504000);
  assert.equal(orders.get("short").pricingSnapshot.entitlements.sessionsTotal, 48);
  assert.equal(orders.get("short").pricingSnapshot.entitlements.minutesPerSession, 30);
  // A retry of the same order cannot switch the length.
  await request(app).post("/payments/create-intent").send({orderId: "short", packageId: 3, minutesPerSession: 60}).expect(409);
  // Lengths the pack does not offer never create an order.
  const again = (await request(app).post("/pricing/quote").send({packageId: 3, regionToken: catalog.regionToken}).expect(200)).body;
  await request(app).post("/payments/create-intent").send({orderId: "odd", packageId: 3, quoteToken: again.quoteToken, minutesPerSession: 45}).expect(400);
  assert.equal(orders.has("odd"), false);
});
