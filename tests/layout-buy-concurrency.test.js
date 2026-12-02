import { describe, expect, it } from "vitest";
import { MAIN_CMD, RESPONSE_ERROR_OTHERS, RESPONSE_UNAVAILABLE } from "../src/constants.js";
import { createDefaultUser } from "../src/domain/userData.js";
import { registerGameplayHandlers } from "../src/handlers/mainGameplay.js";
import { getMainHandler } from "../src/handlers/registry.js";
import { MemoryStore } from "../src/storage/memoryStore.js";

const config = { debugMode: false };
const commands = [MAIN_CMD.LAYOUT_BUY, MAIN_CMD.LAYOUT_BUY_NO_DELIVER];

async function setup(furnitures = []) {
  registerGameplayHandlers();
  const store = new MemoryStore();
  const uid = `layout-buy-${Math.random()}`;
  const user = await createDefaultUser(uid);
  user.next_uid = 500;
  user.furnitures = furnitures;
  await store.savePlayer(uid, user);
  const run = (cmd, params = [1, 0, 1.25, 0, 2.5, 90]) =>
    getMainHandler(cmd)({ store, uid, params, config });
  return { store, uid, run };
}

describe("layout buy CAS concurrency", () => {
  it.each(commands)("persists simultaneous %s purchases with distinct UIDs and wire fields", async (cmd) => {
    const { store, uid, run } = await setup([{ furniture_id: 1, uid: 499 }]);
    const results = await Promise.all([run(cmd), run(cmd, [2, 0, 3.5, 1, -2.25, -45])]);
    const buyUids = results.map((result) => result.buy_uid);
    expect(new Set(buyUids).size).toBe(2);
    expect(buyUids).toEqual(expect.arrayContaining([500, 501]));
    const player = await store.getPlayer(uid);
    expect(player.furnitures.slice(1).map((f) => f.uid).sort()).toEqual([500, 501]);
    expect(player.room_edits[0].layouts.slice(-2)).toEqual([
      [500, 1.25, 0, 2.5, 90],
      [501, 3.5, 1, -2.25, -45],
    ]);
    expect(player.gmoney).toBe(4250);
    for (const result of results) {
      if (cmd === MAIN_CMD.LAYOUT_BUY) {
        expect(result).toMatchObject({ deliver_start_time: expect.any(Number), product_time: 180 });
      } else {
        expect(result).not.toHaveProperty("deliver_start_time");
        expect(result).not.toHaveProperty("product_time");
      }
    }
  });

  it.each(commands)("does not allocate a UID when inventory is full (%s)", async (cmd) => {
    const furniture = Array.from({ length: 1000 }, (_, uid) => ({ uid }));
    const { store, uid, run } = await setup(furniture);
    const result = await run(cmd);
    expect(result.ret).toBe(RESPONSE_ERROR_OTHERS);
    expect((await store.getPlayer(uid)).next_uid).toBe(500);
    expect((await store.getPlayer(uid)).gmoney).toBe(5000);
  });

  it.each(commands)("does not allocate a UID after three CAS conflicts (%s)", async (cmd) => {
    const { store, uid, run } = await setup();
    let attempts = 0;
    store.compareAndSwapPlayer = async () => { attempts += 1; return false; };
    const result = await run(cmd);
    expect(result.ret).toBe(RESPONSE_UNAVAILABLE);
    expect(attempts).toBe(3);
    expect((await store.getPlayer(uid)).next_uid).toBe(500);
    expect((await store.getPlayer(uid)).gmoney).toBe(5000);
  });
});
