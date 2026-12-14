import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import bcrypt from "bcryptjs";
import express from "express";
import request from "supertest";

const accounts = new Map();
const trialRequests = new Map();
const sent = [];
const session = {};
let failNextTrial = false;

const hash = (value) => createHash("sha256").update(value).digest("hex");
const prisma = {
  user: {
    findUnique: async ({ where }) => accounts.get(where.email) ??
      [...accounts.values()].find((user) =>
        (where.id && user.id === where.id) ||
        (where.emailConfirmTokenHash && user.emailConfirmTokenHash === where.emailConfirmTokenHash)) ?? null,
    update: async ({ where, data }) => {
      const user = [...accounts.values()].find((entry) => entry.id === where.id);
      Object.assign(user, data);
      return user;
    },
    findMany: async () => [],
    create: async ({ data }) => {
      if (accounts.has(data.email)) throw Object.assign(new Error("Unique email"), { code: "P2002" });
      const user = { ...data, id: accounts.size + 1 };
      accounts.set(data.email, user);
      const { hashedPassword: _password, ...publicUser } = user;
      return publicUser;
    },
  },
  freeSessionRequest: {
    findUnique: async ({ where }) => trialRequests.get(where.userId),
    create: async ({ data }) => {
      if (failNextTrial) {
        failNextTrial = false;
        throw new Error("Trial write failed");
      }
      if (trialRequests.has(data.userId)) throw Object.assign(new Error("Unique trial owner"), { code: "P2002" });
      const trial = { ...data, id: trialRequests.size + 100 };
      trialRequests.set(data.userId, trial);
      return trial;
    },
  },
  notificationDelivery: {
    create: async ({ data }) => {
      sent.push(data.eventType);
      return { ...data, id: sent.length };
    },
  },
  $transaction: async (work) => {
    const maps = [accounts, trialRequests];
    const snapshots = maps.map((map) => new Map(map));
    try {
      return await work(prisma);
    } catch (error) {
      maps.forEach((map, index) => {
        map.clear();
        for (const [key, value] of snapshots[index]) map.set(key, value);
      });
      throw error;
    }
  },
};
globalThis.prisma = prisma;
const { default: authRoutes } = await import("../../src/routes/auth.js");
const { default: freeSessionRoutes } = await import("../../src/routes/free-session.js");

test("trial signup creates the account at once, links the booking and emails a confirmation link", async (t) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = req.get("existing-session") ? session : {};
    next();
  });
  app.use("/api/auth", authRoutes);
  app.use("/api", freeSessionRoutes);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const client = request(server);
  const trial = {
    goal: "interviews",
    availabilitySlots: ["tuesday 19:00"],
    notes: "I need to handle job interviews.",
    locale: "ar",
  };
  const payload = {
    email: "Trial@Example.test",
    name: "Trial Learner",
    phone: "+20 10 1234 5678",
    password: "TrialExample123",
    trial,
  };
  const endpoint = "/api/auth/register/complete-trial";
  const existingEndpoint = "/api/free-session-requests/account";
  await client.post(endpoint).send({ ...payload, trial: { ...trial, availabilitySlots: [] } }).expect(400);
  assert.equal(accounts.size, 0);

  failNextTrial = true;
  await client.post(endpoint).send(payload).expect(500);
  assert.equal(accounts.size, 0);
  assert.equal(trialRequests.size, 0);
  assert.equal(sent.includes("email_confirmation"), false);

  const registration = await client.post(endpoint).set("existing-session", "yes").send(payload).expect(200);
  assert.equal(registration.body.user.language, "ar");
  assert.equal(registration.body.user.hashedPassword, undefined);
  assert.equal(session.user.email, "trial@example.test");
  assert.equal(session.user.id, registration.body.user.id);
  assert.equal(registration.body.user.emailVerifiedAt ?? null, null);
  assert.equal(sent.filter((kind) => kind === "email_confirmation").length, 1);
  assert.equal(await bcrypt.compare(payload.password, accounts.get("trial@example.test").hashedPassword), true);

  const saved = trialRequests.get(session.user.id);
  assert.equal(saved.id, registration.body.requestId);
  assert.equal(saved.email, session.user.email);
  assert.equal(saved.phone, "+201012345678");
  assert.deepEqual(saved.availabilitySlots, trial.availabilitySlots);
  assert.equal(saved.password, undefined);
  assert.equal(saved.code, undefined);

  await client.post(endpoint).send(payload).expect(409, /EMAIL_ALREADY_REGISTERED/);
  const loggedInBody = { ...trial, name: payload.name, phone: payload.phone, email: "different@example.test" };
  await client.post(existingEndpoint).send(loggedInBody).expect(401);
  const repeated = await client.post(existingEndpoint).set("existing-session", "yes").send(loggedInBody).expect(200);
  assert.equal(repeated.body.alreadyRequested, true);
  assert.equal(repeated.body.requestId, saved.id);
  assert.equal(trialRequests.size, 1);

  const standard = { ...payload, email: "regular@example.test" };
  delete standard.trial;
  standard.code = "000000"; // a page left open from before the change still sends a code
  const regular = await client.post("/api/auth/register/complete").set("existing-session", "yes").send(standard).expect(200);
  assert.equal(regular.body.requestId, undefined);
  assert.equal(trialRequests.size, 1);

  // The short form sends day/time preferences and leaves the note optional.
  const shortBody = {
    goal: "work", name: payload.name, phone: payload.phone, locale: "en",
    preferredDays: ["sunday", "tuesday"], preferredTimes: ["evening"],
  };
  await client.post(existingEndpoint).set("existing-session", "yes").send({ ...shortBody, preferredTimes: undefined }).expect(400);
  const requested = await client.post(existingEndpoint).set("existing-session", "yes").send(shortBody).expect(201);
  const secondTrial = trialRequests.get(regular.body.user.id);
  assert.deepEqual(secondTrial.preferredDays, shortBody.preferredDays);
  assert.deepEqual(secondTrial.preferredTimes, shortBody.preferredTimes);
  assert.equal(secondTrial.notes, "");
  assert.equal(secondTrial.email, standard.email);
  assert.equal(secondTrial.locale, "en");
  assert.equal(requested.body.requestId, secondTrial.id);
  assert.equal(sent.filter((kind) => kind === "free_session_request").length, 2);
});

test("the emailed link confirms the address once", async (t) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = {}; next(); });
  app.use("/api/auth", authRoutes);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const client = request(server);

  const raw = "a".repeat(64);
  accounts.set("confirm@example.test", {
    id: 900, email: "confirm@example.test", emailVerifiedAt: null, emailConfirmTokenHash: hash(raw),
  });

  await client.post("/api/auth/email/confirm").send({ token: "not-a-token" }).expect(400);
  await client.post("/api/auth/email/confirm").send({ token: "b".repeat(64) }).expect(400, /CONFIRM_LINK_INVALID/);
  const confirmed = await client.post("/api/auth/email/confirm").send({ token: raw }).expect(200);
  assert.equal(confirmed.body.email, "confirm@example.test");
  const account = accounts.get("confirm@example.test");
  assert.ok(account.emailVerifiedAt instanceof Date);
  assert.equal(account.emailConfirmTokenHash, null);
  await client.post("/api/auth/email/confirm").send({ token: raw }).expect(400, /CONFIRM_LINK_INVALID/);
});

test("a parent making their child's account records their consent; a learner's own sign-up doesn't", async (t) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = {};
    next();
  });
  app.use("/api/auth", authRoutes);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const client = request(server);
  const base = { phone: "+20 10 1234 5678", password: "ChildExample123", locale: "en" };

  await client.post("/api/auth/register/complete").send({ ...base, email: "parent@example.test", name: "Little Learner", guardianConsent: true }).expect(200);
  assert.ok(accounts.get("parent@example.test").guardianConsentAt instanceof Date);

  await client.post("/api/auth/register/complete").send({ ...base, email: "adult@example.test", name: "Grown Learner" }).expect(200);
  assert.equal(accounts.get("adult@example.test").guardianConsentAt, undefined);
});
