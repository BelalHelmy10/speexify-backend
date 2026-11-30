import test from "node:test";
import assert from "node:assert/strict";
import { createClassroomJoinAuthorizer } from "../../src/webrtcSignaling/classroomAuthorization.js";

function createFakePrisma({ user = null, session = null, lobbyEntry = null } = {}) {
  return {
    $transaction: async (queries) => Promise.all(queries),
    user: {
      findUnique: async () => user,
    },
    session: {
      findUnique: async () => session,
    },
    classroomLobbyEntry: {
      findUnique: async () => lobbyEntry,
    },
  };
}

function createSession(overrides = {}) {
  return {
    id: 42,
    userId: 10,
    teacherId: 20,
    status: "scheduled",
    endAt: null,
    classroomState: { moderation: { lobbyEnabled: false } },
    participants: [],
    ...overrides,
  };
}

test("classroom join authorizer allows teachers, legacy learners, participants, and admins", async () => {
  const cases = [
    {
      name: "teacher",
      user: { id: 20, role: "teacher", isDisabled: false },
      session: createSession(),
      userId: 20,
    },
    {
      name: "legacy learner",
      user: { id: 10, role: "learner", isDisabled: false },
      session: createSession(),
      userId: 10,
    },
    {
      name: "group participant",
      user: { id: 30, role: "learner", isDisabled: false },
      session: createSession({
        participants: [{ userId: 30, status: "booked" }],
        classroomState: { moderation: { lobbyEnabled: true } },
      }),
      lobbyEntry: { status: "ADMITTED" },
      userId: 30,
    },
    {
      name: "admin",
      user: { id: 99, role: "admin", isDisabled: false },
      session: createSession(),
      userId: 99,
    },
  ];

  for (const entry of cases) {
    const authorize = createClassroomJoinAuthorizer({
      prismaClient: createFakePrisma(entry),
      authEnabled: true,
    });

    const result = await authorize({
      roomId: "42",
      userId: String(entry.userId),
    });

    assert.equal(result.allowed, true, entry.name);
  }
});

test("classroom join authorizer rejects unrelated users and canceled seats", async () => {
  const unrelatedAuthorize = createClassroomJoinAuthorizer({
    prismaClient: createFakePrisma({
      user: { id: 40, role: "learner", isDisabled: false },
      session: createSession({
        participants: [{ userId: 30, status: "booked" }],
      }),
    }),
    authEnabled: true,
  });

  const canceledAuthorize = createClassroomJoinAuthorizer({
    prismaClient: createFakePrisma({
      user: { id: 30, role: "learner", isDisabled: false },
      session: createSession({
        participants: [{ userId: 30, status: "canceled" }],
      }),
    }),
    authEnabled: true,
  });

  assert.equal(
    (await unrelatedAuthorize({ roomId: "42", userId: "40" })).allowed,
    false
  );
  assert.equal(
    (await canceledAuthorize({ roomId: "42", userId: "30" })).allowed,
    false
  );
});

test("classroom join authorizer requires admission when lobby is enabled", async () => {
  const authorize = createClassroomJoinAuthorizer({
    prismaClient: createFakePrisma({
      user: { id: 30, role: "learner", isDisabled: false },
      session: createSession({
        participants: [{ userId: 30, status: "booked" }],
        classroomState: { moderation: { lobbyEnabled: true } },
      }),
    }),
    authEnabled: true,
  });

  const result = await authorize({ roomId: "42", userId: "30" });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, "classroom_admission_required");
});

test("classroom join authorizer keeps scheduled and completed rooms available", async () => {
  const authorize = createClassroomJoinAuthorizer({
    prismaClient: createFakePrisma({
      user: { id: 20, role: "teacher", isDisabled: false },
      session: createSession({
        status: "completed",
        endAt: new Date(Date.now() - 60_000).toISOString(),
      }),
    }),
    authEnabled: true,
  });

  const result = await authorize({ roomId: "42", userId: "20" });
  assert.equal(result.allowed, true);
});

test("classroom join authorizer still rejects canceled rooms", async () => {
  const authorize = createClassroomJoinAuthorizer({
    prismaClient: createFakePrisma({
      user: { id: 20, role: "teacher", isDisabled: false },
      session: createSession({ status: "canceled" }),
    }),
    authEnabled: true,
  });

  const result = await authorize({ roomId: "42", userId: "20" });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, "classroom_ended");
});

test("classroom join authorizer rejects invalid room ids, missing users, and disabled users", async () => {
  const authorize = createClassroomJoinAuthorizer({
    prismaClient: createFakePrisma({
      user: { id: 10, role: "learner", isDisabled: false },
      session: createSession(),
    }),
    authEnabled: true,
  });

  assert.equal((await authorize({ roomId: "abc", userId: "10" })).allowed, false);
  assert.equal((await authorize({ roomId: "42", userId: "" })).allowed, false);

  const disabledAuthorize = createClassroomJoinAuthorizer({
    prismaClient: createFakePrisma({
      user: { id: 10, role: "learner", isDisabled: true },
      session: createSession(),
    }),
    authEnabled: true,
  });

  assert.equal(
    (await disabledAuthorize({ roomId: "42", userId: "10" })).allowed,
    false
  );
});

test("a learner the teacher removed stays out even when the lobby is off", async () => {
  const learner = { id: 10, role: "learner", isDisabled: false };
  for (const status of ["DENIED", "WAITING"]) {
    const authorize = createClassroomJoinAuthorizer({
      prismaClient: createFakePrisma({ user: learner, session: createSession(), lobbyEntry: { status } }),
      authEnabled: true,
    });
    const result = await authorize({ roomId: "42", userId: "10" });
    assert.equal(result.allowed, false, status);
  }

  const readmitted = createClassroomJoinAuthorizer({
    prismaClient: createFakePrisma({ user: learner, session: createSession(), lobbyEntry: { status: "ADMITTED" } }),
    authEnabled: true,
  });
  assert.equal((await readmitted({ roomId: "42", userId: "10" })).allowed, true);
});

test("a removed teacher-side entry never blocks the teacher", async () => {
  const authorize = createClassroomJoinAuthorizer({
    prismaClient: createFakePrisma({
      user: { id: 20, role: "teacher", isDisabled: false },
      session: createSession(),
      lobbyEntry: { status: "DENIED" },
    }),
    authEnabled: true,
  });
  const result = await authorize({ roomId: "42", userId: "20" });
  assert.equal(result.allowed, true);
  assert.equal(result.role, "teacher");
});

test("a locked room keeps out late joiners but lets admitted learners reconnect", async () => {
  const learner = { id: 10, role: "learner", isDisabled: false };
  const run = (lobbyEntry, lobbyEnabled) =>
    createClassroomJoinAuthorizer({
      prismaClient: createFakePrisma({
        user: learner,
        session: createSession({ classroomState: { moderation: { lobbyEnabled, locked: true } } }),
        lobbyEntry,
      }),
      authEnabled: true,
    })({ roomId: "42", userId: "10" });

  for (const lobbyEnabled of [true, false]) {
    assert.equal((await run({ status: "ADMITTED" }, lobbyEnabled)).allowed, true, `admitted, lobby ${lobbyEnabled}`);
    assert.equal((await run(null, lobbyEnabled)).reason, "classroom_locked", `late joiner, lobby ${lobbyEnabled}`);
    assert.equal((await run({ status: "DENIED" }, lobbyEnabled)).reason, "classroom_locked", `removed, lobby ${lobbyEnabled}`);
  }
});

test("with the lobby off, a learner's first join is recorded so a later lock lets them back", async () => {
  const created = [];
  const prismaClient = createFakePrisma({ user: { id: 10, role: "learner", isDisabled: false }, session: createSession() });
  prismaClient.classroomLobbyEntry.create = async ({ data }) => created.push(data);
  const authorize = createClassroomJoinAuthorizer({ prismaClient, authEnabled: true });

  assert.equal((await authorize({ roomId: "42", userId: "10" })).allowed, true);
  assert.equal(created.length, 1);
  assert.equal(created[0].status, "ADMITTED");
  assert.equal(created[0].userId, 10);

  // A failed write never blocks the join.
  prismaClient.classroomLobbyEntry.create = async () => {
    throw new Error("Database unavailable");
  };
  assert.equal((await authorize({ roomId: "42", userId: "10" })).allowed, true);
});

test("a learner joins straight away when the teacher never turned the waiting room on", async () => {
  for (const classroomState of [null, {}, { moderation: {} }, { moderation: { locked: false } }]) {
    const result = await createClassroomJoinAuthorizer({
      prismaClient: createFakePrisma({
        user: { id: 10, role: "learner", isDisabled: false },
        session: createSession({ classroomState }),
        lobbyEntry: null,
      }),
      authEnabled: true,
    })({ roomId: "42", userId: "10" });
    assert.equal(result.allowed, true, JSON.stringify(classroomState));
    assert.equal(result.role, "learner");
  }
});
