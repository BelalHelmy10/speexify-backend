// An in-memory stand-in for the Prisma models program payments use, so the
// routes can run end to end in tests without a database. Supports the query
// shapes the program service sends: equality, { in }, { not }, orderBy, take,
// select, and $transaction.

const MODELS = [
  "user",
  "package",
  "userPackage",
  "programEnrollment",
  "programInstallment",
  "programPayment",
  "creditDebit",
  "session",
  "audit",
];

function matches(row, where = {}) {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "AND") return cond.every((part) => matches(row, part));
    if (key === "OR") return cond.some((part) => matches(row, part));
    const value = row[key] ?? null;
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      if ("in" in cond) return cond.in.includes(value);
      if ("not" in cond) return value !== cond.not;
      if ("gt" in cond || "lte" in cond) {
        return (!("gt" in cond) || value > cond.gt) && (!("lte" in cond) || value <= cond.lte);
      }
    }
    if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime();
    return value === cond;
  });
}

function sorter(orderBy) {
  const keys = (Array.isArray(orderBy) ? orderBy : [orderBy]).filter(Boolean).flatMap((o) => Object.entries(o));
  return (a, b) => {
    for (const [key, dir] of keys) {
      const x = a[key] instanceof Date ? a[key].getTime() : a[key];
      const y = b[key] instanceof Date ? b[key].getTime() : b[key];
      if (x === y) continue;
      return (x > y ? 1 : -1) * (dir === "desc" ? -1 : 1);
    }
    return 0;
  };
}

function pick(row, select) {
  if (!row || !select) return row ? { ...row } : row;
  return Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, row[k] ?? null]));
}

const DEFAULTS = {
  package: () => ({ active: true, deletedAt: null }),
  userPackage: () => ({ sessionsUsed: 0, partialMinutesUsed: 0, status: "active", expiresAt: null }),
  programEnrollment: () => ({ kind: "stage", sessionsBefore: 0, perWeek: 2, currency: "EGP", status: "pending", activatedAt: null, endedAt: null, notes: null, userPackageId: null }),
  programInstallment: () => ({ waivedAt: null, waivedReason: null }),
  programPayment: () => ({ reference: null, note: null, voidedAt: null, voidReason: null, voidedById: null }),
  creditDebit: () => ({ reversedAt: null }),
};

export function createMemoryDb(seed = {}) {
  const tables = Object.fromEntries(MODELS.map((name) => [name, (seed[name] || []).map((row) => ({ ...row }))]));
  const nextId = Object.fromEntries(MODELS.map((name) => [name, Math.max(0, ...tables[name].map((r) => r.id || 0)) + 1]));

  const model = (name) => ({
    async findMany({ where, orderBy, take, select } = {}) {
      let rows = tables[name].filter((row) => matches(row, where));
      if (orderBy) rows = rows.sort(sorter(orderBy));
      if (take) rows = rows.slice(0, take);
      return rows.map((row) => pick(row, select));
    },
    async findUnique({ where, select } = {}) {
      return pick(tables[name].find((row) => matches(row, where)) || null, select);
    },
    async findFirst({ where, orderBy, select } = {}) {
      const rows = tables[name].filter((row) => matches(row, where));
      if (orderBy) rows.sort(sorter(orderBy));
      return pick(rows[0] || null, select);
    },
    async count({ where } = {}) {
      return tables[name].filter((row) => matches(row, where)).length;
    },
    async create({ data, select } = {}) {
      const now = new Date();
      const row = { ...(DEFAULTS[name]?.() || {}), createdAt: now, updatedAt: now, ...data, id: data.id ?? nextId[name]++ };
      tables[name].push(row);
      return pick(row, select);
    },
    async createMany({ data } = {}) {
      for (const item of data) await model(name).create({ data: item });
      return { count: data.length };
    },
    async update({ where, data, select } = {}) {
      const row = tables[name].find((r) => matches(r, where));
      if (!row) throw Object.assign(new Error(`${name} not found`), { code: "P2025" });
      Object.assign(row, data, { updatedAt: new Date() });
      return pick(row, select);
    },
  });

  const db = Object.fromEntries(MODELS.map((name) => [name, model(name)]));
  db.tables = tables;
  db.$transaction = async (fn) => fn(db);
  return db;
}

/** Point the app's shared Prisma client at an in-memory database. */
export function installMemoryDb(prisma, db) {
  for (const name of MODELS) {
    for (const [method, fn] of Object.entries(db[name])) prisma[name][method] = fn;
  }
  prisma.$transaction = async (fn) => fn(prisma);
}
