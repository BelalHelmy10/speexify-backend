// A small in-memory stand-in for the tables the Google Meet links job uses. It
// understands the filters that job writes, so tests describe a timetable and
// look at what happened to it.
const RELATIONS = {
  session: {
    teacher: (tables, row) => tables.user.find((u) => u.id === row.teacherId) || null,
    user: (tables, row) => tables.user.find((u) => u.id === row.userId) || null,
    meeting: (tables, row) => tables.sessionMeeting.find((m) => m.sessionId === row.id) || null,
  },
  sessionMeeting: { session: (tables, row) => tables.session.find((s) => s.id === row.sessionId) || null },
  user: {},
};
const TABLE_OF = { teacher: "user", user: "user", meeting: "sessionMeeting", session: "session" };
const plain = (value) => (value instanceof Date ? value.getTime() : value ?? null);

export function meetLinksDb({ users = [], sessions = [], settings = null }) {
  const tables = { user: users, session: sessions, sessionMeeting: [], meetLinkSettings: settings ? [{ id: 1, ...settings }] : [] };
  let nextId = 1;

  function fits(value, rule) {
    if (rule === null || typeof rule !== "object" || rule instanceof Date) return plain(value) === plain(rule);
    return Object.entries(rule).every(([op, want]) => {
      if (op === "mode") return true;
      if (op === "endsWith") return String(value ?? "").toLowerCase().endsWith(want);
      if (op === "not") return !fits(value, want);
      if (op === "in") return want.includes(value);
      if (value == null) return false;
      if (op === "gt") return plain(value) > plain(want);
      if (op === "gte") return plain(value) >= plain(want);
      if (op === "lt") return plain(value) < plain(want);
      if (op === "lte") return plain(value) <= plain(want);
      throw new Error(`meetLinksDb: unknown filter ${op}`);
    });
  }
  function matches(table, row, where = {}) {
    return Object.entries(where).every(([key, rule]) => {
      if (key === "OR") return rule.some((part) => matches(table, row, part));
      if (key === "AND") return [rule].flat().every((part) => matches(table, row, part));
      if (key === "NOT") return !matches(table, row, rule);
      const relation = RELATIONS[table]?.[key];
      if (!relation) {
        if (!(key in row)) throw new Error(`meetLinksDb: ${table}.${key} does not exist`);
        return fits(row[key], rule);
      }
      const other = relation(tables, row);
      const wanted = "is" in rule ? rule.is : rule;
      return wanted === null ? other === null : other !== null && matches(TABLE_OF[key], other, wanted);
    });
  }
  function shape(table, row, args = {}) {
    if (!row) return null;
    const picked = args.select || args.include;
    const out = args.select ? {} : { ...row };
    for (const [key, want] of Object.entries(picked || {})) {
      const relation = RELATIONS[table]?.[key];
      out[key] = relation ? shape(TABLE_OF[key], relation(tables, row), want === true ? {} : want) : row[key];
    }
    return out;
  }
  function sortKey(table, row, order) {
    const [key, direction] = Object.entries(order)[0];
    return typeof direction === "string" ? plain(row[key]) : sortKey(TABLE_OF[key], RELATIONS[table][key](tables, row), direction);
  }
  const model = (table) => ({
    findUnique: async ({ where, ...args }) => shape(table, tables[table].find((row) => matches(table, row, where)), args),
    findMany: async ({ where, orderBy, take, ...args } = {}) => {
      const rows = tables[table].filter((row) => matches(table, row, where));
      const order = [orderBy || []].flat()[0];
      if (order) rows.sort((a, b) => sortKey(table, a, order) - sortKey(table, b, order));
      return rows.slice(0, take ?? rows.length).map((row) => shape(table, row, args));
    },
    create: async ({ data }) => {
      const row = { url: null, status: "pending", active: false, movedBackAt: null, attempts: 0, lastError: null, readyAt: null, sessionId: null, ...data, id: nextId++ };
      tables[table].push(row);
      return { ...row };
    },
    createMany: async ({ data }) => {
      for (const item of data) {
        if (!tables[table].some((row) => row.sessionId === item.sessionId)) await model(table).create({ data: item });
      }
    },
    update: async ({ where, data }) => Object.assign(tables[table].find((row) => matches(table, row, where)), data),
    updateMany: async ({ where, data }) => {
      const rows = tables[table].filter((row) => matches(table, row, where));
      rows.forEach((row) => Object.assign(row, data));
      return { count: rows.length };
    },
    delete: async ({ where }) => { tables[table] = tables[table].filter((row) => !matches(table, row, where)); },
    deleteMany: async ({ where }) => { tables[table] = tables[table].filter((row) => !matches(table, row, where)); },
  });
  const db = Object.fromEntries(Object.keys(tables).map((table) => [table, model(table)]));
  return {
    ...db,
    tables,
    linkOf: (sessionId) => tables.sessionMeeting.find((row) => row.sessionId === sessionId) || null,
    /** Like the database: the link's row outlives its lesson. */
    removeSession(id) {
      tables.session = tables.session.filter((row) => row.id !== id);
      tables.sessionMeeting.filter((row) => row.sessionId === id).forEach((row) => { row.sessionId = null; });
    },
  };
}
