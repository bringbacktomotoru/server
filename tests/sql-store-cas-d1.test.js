import { describe, expect, it, vi } from "vitest";
import { SqlStore } from "../src/storage/sqlStore.js";

function createFakeD1(initialRaw) {
  let raw = initialRaw;
  const statements = [];

  const db = {
    prepare(sql) {
      return {
        bind(...values) {
          const statement = { sql, values };
          statements.push(statement);
          return {
            async first() {
              if (!sql.includes("SELECT data FROM players")) {
                throw new Error(`Unexpected query: ${sql}`);
              }
              return raw === null ? null : { data: raw };
            },
            async run() {
              if (!sql.includes("UPDATE players SET data = ?, version = ?, updated_at = ?")) {
                throw new Error(`Unexpected update: ${sql}`);
              }
              const [nextRaw, , , , expectedRaw] = values;
              if (raw !== expectedRaw) return { meta: { changes: 0 } };
              raw = nextRaw;
              return { meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };

  return { db, statements, readRaw: () => raw };
}

describe("SqlStore CAS against D1 semantics", () => {
  it("allows only one writer after two readers observe the same exact JSON revision", async () => {
    const original = '{ "version": 3, "name": "Mio", "coins": 4 }';
    const fake = createFakeD1(original);
    const store = new SqlStore(fake.db);

    const [readerA, readerB] = await Promise.all([
      store.getPlayerWithRevision("p1"),
      store.getPlayerWithRevision("p1"),
    ]);
    expect(readerA.revision).toBe(original);
    expect(readerB.revision).toBe(original);

    const [writeA, writeB] = await Promise.all([
      store.compareAndSwapPlayer("p1", readerA.revision, { version: 3, name: "A" }),
      store.compareAndSwapPlayer("p1", readerB.revision, { version: 3, name: "B" }),
    ]);

    expect([writeA, writeB].filter(Boolean)).toHaveLength(1);
    expect([writeA, writeB].filter((value) => !value)).toHaveLength(1);
    const update = fake.statements.find(({ sql }) => sql.startsWith("UPDATE"));
    expect(update.sql).toMatch(/WHERE uuid = \? AND data = \?/);
    expect(update.values.slice(-2)).toEqual(["p1", original]);
    expect(JSON.parse(fake.readRaw()).name).toBe(writeA ? "A" : "B");
  });

  it("serializes a user with active work and rewards as exact JSON for the CAS write", async () => {
    const fake = createFakeD1('{"version":3,"id":"p2"}');
    const store = new SqlStore(fake.db);
    const next = {
      version: 3,
      id: "p2",
      costumes: [{
        id: 109001,
        work_data: { state: 1, start_time: 1234, costume_id: 109001, work_id: 1, room_id: 1 },
      }],
      work_rewards: { "109001": { "1": [0, 2] } },
    };
    await store.compareAndSwapPlayer("p2", '{"version":3,"id":"p2"}', next);

    const update = fake.statements.find(({ sql }) => sql.startsWith("UPDATE"));
    expect(update.values[0]).toBe(JSON.stringify(next));
    expect(fake.readRaw()).toBe(JSON.stringify(next));
  });

  it("propagates D1 write failures rather than reporting a successful CAS", async () => {
    const d1Error = new Error("D1 unavailable");
    const run = vi.fn().mockRejectedValue(d1Error);
    const db = { prepare: vi.fn().mockReturnValue({ bind: vi.fn().mockReturnValue({ run }) }) };

    await expect(new SqlStore(db).compareAndSwapPlayer("p3", "{}", { version: 3 }))
      .rejects.toBe(d1Error);
    expect(run).toHaveBeenCalledOnce();
  });

  it("stores string report payloads without double JSON.stringify", async () => {
    const bound = [];
    const run = vi.fn().mockResolvedValue({ meta: { changes: 1 } });
    const db = {
      prepare: vi.fn().mockReturnValue({
        bind: (...values) => {
          bound.push(values);
          return { run };
        },
      }),
    };
    const store = new SqlStore(db);
    await store.saveReport("u1", 2, '{"msg":"hello"}');
    await store.saveReport("u1", 2, { msg: "obj" });

    expect(bound[0][2]).toBe('{"msg":"hello"}');
    expect(bound[1][2]).toBe('{"msg":"obj"}');
    expect(run).toHaveBeenCalledTimes(2);
  });
});
