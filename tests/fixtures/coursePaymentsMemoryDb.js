// An in-memory stand-in for the Prisma models course payments use, so the
// routes can run end to end in tests without a database. Supports the query
// shapes the billing service sends: equality, { in }, { not }, { gt },
// orderBy, take, select, deleteMany and $transaction.

const MODELS = [
  "user",
  "package",
  "userPackage",
  "order",
  "packageBilling",
  "packageInstallment",
  "packagePayment",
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
        const v = value instanceof Date ? value.getTime() : value;
        const gt = cond.gt instanceof Date ? cond.gt.getTime() : cond.gt;
        const lte = cond.lte instanceof Date ? cond.lte.getTime() : cond.lte;
        return v !== null && (!("gt" in cond) || v > gt) && (!("lte" in cond) || v <= lte);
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
  userPackage: () => ({ sessionsUsed: 0, partialMinutesUsed: 0, status: "active", expiresAt: null, orderId: null, lessonType: null }),
  packageBilling: () => ({ priceCents: null, currency: "EGP", notes: null }),
  packageInstallment: () => ({ dueDate: null, note: null, waivedAt: null, waivedReason: null }),
  packagePayment: () => ({ reference: null, note: null, voidedAt: null, voidReason: null, voidedById: null }),
  creditDebit: () => ({ reversedAt: null }),
};

export function createMemoryDb(seed = {}) {
  const tables = Object.fromEntries(MODELS.map((name) => [name, (seed[name] || []).map((row) => ({ ...row }))]));
  const nextId = Object.fromEntries(MODELS.map((name) => [name, Math.max(0, ...tables[name].map((r) => (typeof r.id === "number" ? r.id : 0))) + 1]));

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
    async deleteMany({ where } = {}) {
      const before = tables[name].length;
      tables[name] = tables[name].filter((row) => !matches(row, where));
      return { count: before - tables[name].length };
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
