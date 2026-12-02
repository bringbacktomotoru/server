import { describe, expect, it } from "vitest";
import { handleRequest } from "../src/app.js";
import { ENTRANCE_CMD, MAIN_CMD } from "../src/constants.js";
import { decryptPayload, encryptPayload } from "../src/crypto/sakanaWire.js";
import { createDefaultUser } from "../src/domain/userData.js";

class Store {
  players = new Map();
  async getPlayer(id) { return this.players.has(id) ? JSON.parse(this.players.get(id)) : null; }
  async getPlayerWithRevision(id) {
    return this.players.has(id) ? { userData: await this.getPlayer(id), revision: this.players.get(id) } : null;
  }
  async compareAndSwapPlayer(id, revision, data) {
    if (this.players.get(id) !== revision) return false;
    this.players.set(id, JSON.stringify(data));
    return true;
  }
  async savePlayer(id, data) { this.players.set(id, JSON.stringify(data)); }
  async insertPlayerIfAbsent(id, data) {
    if (this.players.has(id)) return false;
    await this.savePlayer(id, data);
    return true;
  }
  async getConfig() { return null; }
  async setConfig() {}
}

const env = {
  SESSION_SECRET: "test-secret-key-0123456789abcdef0123456789",
  BLOWFISH_KEY: "test", DEBUG_MODE: "false", ALLOW_PLAINTEXT_REQUESTS: "false", LOG_LEVEL: "error",
};
async function request(store, path, payload) {
  const response = await handleRequest(new Request(`https://example.invalid${path}`, {
    method: "POST", headers: { "Content-Type": "text/plain" }, body: encryptPayload(payload),
  }), env, { store });
  return decryptPayload(await response.text())[0];
}

describe("furniture layout online journey", () => {
  it("buys, reloads, edits and removes placed furniture in room UID 2", async () => {
    const store = new Store();
    const uuid = "furniture-layout-purchase-journey";
    const initial = await createDefaultUser(uuid);
    Object.assign(initial, {
      gmoney: 400,
      freerm: 20,
      rmoney: 30,
      room_slots: [{ room_uid: 1 }, { room_uid: 2 }],
      room_edits: [
        { uid: 1, room_id: 1, layouts: [], gmoney: 5000 },
        { uid: 2, room_id: 2, layouts: [], gmoney: 400 },
      ],
      furnitures: [],
      next_uid: 10806,
    });
    await store.savePlayer(uuid, initial);
    const auth = await request(store, "/app_kitty/entrance", {
      uuid, cmd: ENTRANCE_CMD.AUTH, platform_id: 1, sk_ver: 100,
    });
    let sid = auth.sessionId;
    const buy = await request(store, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.LAYOUT_BUY_NO_DELIVER, params: [100, 1, 1.25, 0, 2.5, 90], seq: 1,
    });
    expect(buy.ret).toBe(1);
    const buyUid = buy.buy_uid;
    let saved = await store.getPlayer(uuid);
    expect(saved.furnitures).toContainEqual({
      furniture_id: 14205, uid: buyUid, exp: 0, level: 1,
      current_view_index: 0, product_type: 0, room_id: 2,
    });
    expect(saved.room_edits[1].layouts).toEqual([[buyUid, 1.25, 0, 2.5, 90]]);
    expect([saved.gmoney, saved.room_edits[0].gmoney, saved.room_edits[1].gmoney, saved.freerm, saved.rmoney])
      .toEqual([400, 5000, 0, 0, 0]);

    const reauth = await request(store, "/app_kitty/entrance", {
      uuid, cmd: ENTRANCE_CMD.AUTH, platform_id: 1, sk_ver: 100,
    });
    sid = reauth.sessionId;
    const all = await request(store, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.GET_ALL, params: {}, seq: 1,
    });
    expect(all.ret).toBe(1);
    expect((await store.getPlayer(uuid)).room_edits[1].layouts).toEqual([[buyUid, 1.25, 0, 2.5, 90]]);
    expect((await request(store, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.LAYOUT_EDIT, params: [buyUid, 1, 4.25, 5.5, -0.75, -30, 3], seq: 2,
    })).ret).toBe(1);
    saved = await store.getPlayer(uuid);
    expect(saved.room_edits[1].layouts).toEqual([[buyUid, 4.25, 5.5, -0.75, -30]]);
    expect([saved.gmoney, saved.room_edits[1].gmoney, saved.freerm, saved.rmoney]).toEqual([400, 0, 0, 0]);
    expect((await request(store, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.LAYOUT_REMOVE, params: [buyUid, 1], seq: 3,
    })).ret).toBe(1);
    expect((await store.getPlayer(uuid)).room_edits[1].layouts).toEqual([]);
    const finalAuth = await request(store, "/app_kitty/entrance", {
      uuid, cmd: ENTRANCE_CMD.AUTH, platform_id: 1, sk_ver: 100,
    });
    expect(finalAuth.ret).toBe(1);
    saved = await store.getPlayer(uuid);
    expect(saved.furnitures).toHaveLength(1);
    expect([saved.gmoney, saved.room_edits[1].gmoney, saved.freerm, saved.rmoney]).toEqual([400, 0, 0, 0]);
  });

  it("places, moves, reloads and removes an owned furniture layout by room UID", async () => {
    const store = new Store();
    const uuid = "furniture-layout-journey";
    // A deliberately non-matching slot index, room catalogue ID and room UID.
    const initial = await createDefaultUser(uuid);
    Object.assign(initial, {
      furnitures: [{ uid: 42, furniture_id: 10806, room_id: 77, current_view_index: 0 }],
      room_slots: [{ room_uid: 77 }, { room_uid: 11 }],
      room_edits: [{ uid: 11, room_id: 999, layouts: [] }, { uid: 77, room_id: 888, layouts: [] }],
      next_uid: 43,
    });
    await store.savePlayer(uuid, initial);
    const auth = await request(store, "/app_kitty/entrance", {
      uuid, cmd: ENTRANCE_CMD.AUTH, platform_id: 1, sk_ver: 100,
    });
    let sid = auth.sessionId;
    expect((await request(store, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.LAYOUT_EDIT, params: [42, 0, 1.25, -2.5, 0.75, -30, 3], seq: 1,
    })).ret).toBe(1);
    expect((await request(store, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.LAYOUT_EDIT, params: [42, 0, 4.25, 5.5, -0.75, 90, 4], seq: 2,
    })).ret).toBe(1);
    let data = await store.getPlayer(uuid);
    expect(data.room_edits[0].layouts).toEqual([]);
    expect(data.room_edits[1].layouts).toEqual([[42, 4.25, 5.5, -0.75, 90]]);
    expect(data.furnitures[0].current_view_index).toBe(4);

    const reauth = await request(store, "/app_kitty/entrance", {
      uuid, cmd: ENTRANCE_CMD.AUTH, platform_id: 1, sk_ver: 100,
    });
    sid = reauth.sessionId;
    const all = await request(store, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.GET_ALL, params: {}, seq: 1,
    });
    expect(all.ret).toBe(1);
    expect(data.room_edits[1].layouts[0]).toHaveLength(5);
    expect((await store.getPlayer(uuid)).furnitures[0].current_view_index).toBe(4);

    for (const params of [[42, 1, 0, 0, 0, 0, 0], [43, 0, 0, 0, 0, 0, 0]]) {
      expect((await request(store, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.LAYOUT_EDIT, params, seq: 2,
      })).ret).toBe(-1);
    }
    expect((await request(store, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.LAYOUT_REMOVE, params: [42, 0], seq: 3,
    })).ret).toBe(1);
    const afterRemove = await store.getPlayer(uuid);
    expect(afterRemove.furnitures[0]).toMatchObject({ uid: 42, current_view_index: 4 });
    expect(afterRemove.room_edits[1].layouts).toEqual([]);
    const finalAuth = await request(store, "/app_kitty/entrance", {
      uuid, cmd: ENTRANCE_CMD.AUTH, platform_id: 1, sk_ver: 100,
    });
    expect(finalAuth.ret).toBe(1);
    expect((await store.getPlayer(uuid)).furnitures).toHaveLength(1);
  });
});
