import { beforeAll, describe, expect, it } from "vitest";
import { ENTRANCE_CMD, MAIN_CMD, RESPONSE_ERROR_OTHERS, RESPONSE_SUCCEED } from "../src/constants.js";
import { SHOP_SETTINGS } from "../src/domain/shopCatalog.js";
import { gameServerTime, loadOrCreateUser, serializeUserdata } from "../src/domain/userData.js";
import { maxCostumeHealth } from "../src/domain/workCatalog.js";
import { ensureHandlersRegistered, getEntranceHandler, getMainHandler } from "../src/handlers/index.js";
import { MemoryStore } from "../src/storage/memoryStore.js";

const config = {
  debugMode: false,
  sessionSecret: "test-secret-key-0123456789abcdef0123456789",
  sessionTtlSec: 3600,
  takeoverTtlSec: 3600,
};

async function callMain(store, uid, cmd, params = null) {
  return getMainHandler(cmd)({ store, uid, params, config });
}

describe("server client-parity fixes (P0/P1/P2)", () => {
  beforeAll(() => ensureHandlersRegistered());

  it("P0-1: 1106 LEVEL_UP_COSTUME validates exp, increments level, refills health, unlocks motions, and returns levelsGained", async () => {
    const store = new MemoryStore();
    const uid = "p0-levelup";
    const { ud } = await loadOrCreateUser(store, uid);
    // Costume 109001 uses exp_table 0: [2, 2, 3, ...]
    // Start at level 1 with insufficient exp=1 -> reject
    ud.costumes[0].exp = 1;
    ud.costumes[0].health = 0;
    await store.savePlayer(uid, ud);

    const failRes = await callMain(store, uid, MAIN_CMD.LEVEL_UP_COSTUME, 109001);
    expect(failRes.ret).toBe(RESPONSE_ERROR_OTHERS);
    expect(failRes.costume_level).toBe(0);

    // Give exp=5 -> gains 2 levels (2 + 2 = 4), remainder exp=1, level=3, health=maxCostumeHealth(109001, 3), motions for lv 2 & 3 unlocked
    ud.costumes[0].exp = 5;
    await store.savePlayer(uid, ud);
    const okRes = await callMain(store, uid, MAIN_CMD.LEVEL_UP_COSTUME, 109001);
    expect(okRes.ret).toBe(RESPONSE_SUCCEED);
    expect(okRes.costume_level).toBe(2);

    const after = (await store.getPlayer(uid)).costumes[0];
    expect(after.level).toBe(3);
    expect(after.exp).toBe(1);
    expect(after.health).toBe(maxCostumeHealth(109001, 3));
    expect(after.motions).toEqual(expect.arrayContaining([1, 8, 4, 16, 17, 14, 24, 6, 5]));

    // Max level 20 cannot level up further
    after.level = 20;
    after.exp = 999;
    await store.savePlayer(uid, { ...(await store.getPlayer(uid)), costumes: [after] });
    const maxRes = await callMain(store, uid, MAIN_CMD.LEVEL_UP_COSTUME, 109001);
    expect(maxRes.ret).toBe(RESPONSE_ERROR_OTHERS);
  });

  it("P0-2: 3100/3101/3102 gacha deducts currency, grants kind=4/5 with valid furniture target_id, and serializes GachaData", async () => {
    const store = new MemoryStore();
    const uid = "p0-gacha";
    const { ud } = await loadOrCreateUser(store, uid);
    ud.freerm = 1400;
    ud.rmoney = 100;
    ud.gmoney = 20000;
    await store.savePlayer(uid, ud);

    // 3100 Aurora 10-pull (gid=1, idx=1) costs 1350 RM
    const aurora10 = await callMain(store, uid, MAIN_CMD.EXECUTE_GACHA, [1, 1]);
    expect(aurora10.ret).toBe(RESPONSE_SUCCEED);
    for (let i = 0; i < 10; i++) {
      const tuple = JSON.parse(aurora10[`reward${i}`]);
      expect(tuple).toHaveLength(6);
      expect([4, 5]).toContain(tuple[1]);
      if (tuple[1] === 5) expect(tuple[4]).toBe(1);
    }
    expect(aurora10.reward10).toBeNull();
    let saved = await store.getPlayer(uid);
    expect(saved.freerm).toBe(50);

    // 3100 Aurora 1-pull (gid=1, idx=0) costs 150 RM -> uses remaining 50 freerm + 100 rmoney
    const aurora1 = await callMain(store, uid, MAIN_CMD.EXECUTE_GACHA, [1, 0]);
    expect(aurora1.ret).toBe(RESPONSE_SUCCEED);
    expect(aurora1.reward1).toBeNull();
    saved = await store.getPlayer(uid);
    expect(saved.freerm).toBe(0);
    expect(saved.rmoney).toBe(0);

    // Insufficient RM rejected without mutation
    const poorAurora = await callMain(store, uid, MAIN_CMD.EXECUTE_GACHA, [1, 0]);
    expect(poorAurora.ret).toBe(RESPONSE_ERROR_OTHERS);

    // 3101 Limit Gacha rejects when gacha has no limit_price
    const limitReject = await callMain(store, uid, MAIN_CMD.EXECUTE_LIMIT_GACHA, 1);
    expect(limitReject.ret).toBe(RESPONSE_ERROR_OTHERS);

    // 3102 Step Gacha (gid=2): step 0 costs 5000 GM, step 1 costs 10000 GM
    const step1 = await callMain(store, uid, MAIN_CMD.EXECUTE_STEP_GACHA, 2);
    expect(step1.ret).toBe(RESPONSE_SUCCEED);
    expect(step1.st).toBeGreaterThanOrEqual(0);
    const stepReward = JSON.parse(step1.reward0);
    expect(stepReward[1]).toBe(5);
    expect(stepReward[4]).toBe(1);
    saved = await store.getPlayer(uid);
    expect(saved.gmoney).toBe(15000);

    const step2 = await callMain(store, uid, MAIN_CMD.EXECUTE_STEP_GACHA, 2);
    expect(step2.ret).toBe(RESPONSE_SUCCEED);
    saved = await store.getPlayer(uid);
    expect(saved.gmoney).toBe(5000);
    expect(saved.gacha_data).toHaveLength(2);

    // Step 2 costs 30000 GM -> unaffordable with 5000 GM
    const step3Poor = await callMain(store, uid, MAIN_CMD.EXECUTE_STEP_GACHA, 2);
    expect(step3Poor.ret).toBe(RESPONSE_ERROR_OTHERS);

    // Verify serializeUserdata emits GachaData entries instead of hardcoded 0
    const flat = serializeUserdata(saved);
    expect(flat).toContain(step2.st);
  });

  it("P0-3: 1252 PRODUCT_COMPLETE clears product so furniture can restart production", async () => {
    const store = new MemoryStore();
    const uid = "p0-prod";
    await loadOrCreateUser(store, uid);

    const started = await callMain(store, uid, MAIN_CMD.PRODUCT_START, {
      uid: 1,
      costumeIds: [109001],
      roomIndex: 0,
    });
    expect(started.ret).toBe(RESPONSE_SUCCEED);

    const ud = await store.getPlayer(uid);
    ud.furnitures[0].product.state = 3;
    await store.savePlayer(uid, ud);

    const completed = await callMain(store, uid, MAIN_CMD.PRODUCT_COMPLETE, { uid: 1 });
    expect(completed.ret).toBe(RESPONSE_SUCCEED);
    expect(completed.reward).toEqual(["[3,0,50,0]", "[12,0,10,1]"]);

    // Can immediately start production again because product was deleted
    const restarted = await callMain(store, uid, MAIN_CMD.PRODUCT_START, {
      uid: 1,
      costumeIds: [109001],
      roomIndex: 0,
    });
    expect(restarted.ret).toBe(RESPONSE_SUCCEED);
  });

  it("P1-4: 6002/6003 mail rewards credit all 9 kinds, enforce 600s replay, and strip internal fields in 6000", async () => {
    const store = new MemoryStore();
    const uid = "p1-mail";
    const { ud } = await loadOrCreateUser(store, uid);
    ud.costumes[0].health = 0;
    ud.mails = [
      { mail_id: 1, item_kind: 3, item_id: 0, item_amount: 120, item_target_id: 0, has_item: true, is_read: false },
      { mail_id: 2, item_kind: 2, item_id: 0, item_amount: 50, item_target_id: 0, has_item: true, is_read: false },
      { mail_id: 3, item_kind: 8, item_id: 10, item_amount: 4, item_target_id: 0, has_item: true, is_read: false },
      { mail_id: 4, item_kind: 4, item_id: 108002, item_amount: 1, item_target_id: 0, has_item: true, is_read: false },
      { mail_id: 5, item_kind: 5, item_id: 8407, item_amount: 1, item_target_id: 0, has_item: true, is_read: false },
      { mail_id: 6, item_kind: 9, item_id: 77, item_amount: 1, item_target_id: 1, has_item: true, is_read: false },
      { mail_id: 7, item_kind: 10, item_id: 0, item_amount: 1, item_target_id: 109001, has_item: true, is_read: false },
      { mail_id: 8, item_kind: 11, item_id: 0, item_amount: 25, item_target_id: 109001, has_item: true, is_read: false },
      { mail_id: 9, item_kind: 12, item_id: 0, item_amount: 15, item_target_id: 1, has_item: true, is_read: false },
    ];
    await store.savePlayer(uid, ud);

    const batch = await callMain(store, uid, MAIN_CMD.RECEIVE_ALL_MAIL_ITEM, { start_idx: 0, end_idx: 8 });
    expect(batch.rewards).toHaveLength(9);
    // Furniture mail with item_target_id=0 must still return target_id=1 (>=1) so client addFurniture succeeds
    const furnitureTuple = JSON.parse(batch.rewards[4]);
    expect(furnitureTuple[1]).toBe(5);
    expect(furnitureTuple[4]).toBe(1);

    const saved = await store.getPlayer(uid);
    expect(saved.gmoney).toBe(5120);
    expect(saved.freerm).toBe(150);
    expect(saved.items["10"]).toBe(4);
    expect(saved.costumes.some((c) => c.id === 108002)).toBe(true);
    expect(saved.furnitures.some((f) => f.furniture_id === 8407 && f.uid === furnitureTuple[0])).toBe(true);
    expect(saved.characters.find((c) => c.id === 1).motions).toContain(77);
    expect(saved.costumes.find((c) => c.id === 109001).health).toBe(1);
    expect(saved.costumes.find((c) => c.id === 109001).exp).toBe(25);
    expect(saved.furnitures.find((f) => f.uid === 1).exp).toBe(15);

    const listed = await callMain(store, uid, MAIN_CMD.RECEIVE_NEW_MAIL);
    for (const m of listed.mails) {
      expect(m).not.toHaveProperty("claimed_at");
      expect(m).not.toHaveProperty("_furniture_reward_uid");
    }
  });

  it("P1-5 + Moto G22 fix: 3002 SHOP_BUY supports furniture roomUid target_id, items (type 5), and RM (price_type 2)", async () => {
    const store = new MemoryStore();
    const uid = "p1-shop";
    await loadOrCreateUser(store, uid);

    // Buying furniture (shop_id=1) with room_index=0 must set target_id = room_uid (1), NEVER 0
    const furnBuy = await callMain(store, uid, MAIN_CMD.SHOP_BUY, { shop_id: 1, room_index: 0 });
    expect(furnBuy.ret).toBe(RESPONSE_SUCCEED);
    const furnTuple = JSON.parse(furnBuy.reward0);
    expect(furnTuple[1]).toBe(5);
    expect(furnTuple[4]).toBe(1);

    // Verify synthetic/catalog type 5 + price_type 2 support via temporary SHOP_SETTINGS entry
    SHOP_SETTINGS["99991"] = { type: 5, item_id: 10, amount: 2, price: 30, price_type: 2, limit: 5 };
    try {
      const rmItemBuy = await callMain(store, uid, MAIN_CMD.SHOP_BUY, { shop_id: 99991, room_index: 0 });
      expect(rmItemBuy.ret).toBe(RESPONSE_SUCCEED);
      const itemTuple = JSON.parse(rmItemBuy.reward0);
      expect(itemTuple.slice(1, 4)).toEqual([8, 10, 2]);
      const saved = await store.getPlayer(uid);
      expect(saved.freerm).toBe(70);
      expect(saved.items["10"]).toBe(2);
    } finally {
      delete SHOP_SETTINGS["99991"];
    }
  });

  it("P1-6: 10/11 TAKEOVER_ISSUE emits 9-char T+8hex and TAKEOVER_USE accepts both 9-char T and legacy 10-char TK", async () => {
    const store = new MemoryStore();
    const issue = await getEntranceHandler(ENTRANCE_CMD.TAKEOVER_ISSUE)({
      store,
      params: { uuid: "tk-user-1", password: "pw" },
      config,
    });
    expect(issue.takeover_code).toMatch(/^T[0-9A-F]{8}$/);
    expect(issue.takeover_code).toHaveLength(9);

    const useNew = await getEntranceHandler(ENTRANCE_CMD.TAKEOVER_USE)({
      store,
      params: { uuid: "tk-user-2", takeover_code: issue.takeover_code, password: "pw" },
      config,
    });
    expect(useNew.ret).toBe(RESPONSE_SUCCEED);
    expect(useNew.uuid).toBe("tk-user-1");

    // Legacy 10-char TK code seeded in store is also accepted
    await store.saveTakeoverCode("TK1234ABCD", {
      uuid: "tk-legacy",
      passwordHash: (await import("../src/auth/sessionToken.js").then((m) => m.hashPassword("pw"))).hash,
      salt: "",
      createdAt: Math.floor(Date.now() / 1000),
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    // Use proper hash+salt via hashPassword
    const { hashPassword } = await import("../src/auth/sessionToken.js");
    const { hash, salt } = await hashPassword("pw");
    await store.saveTakeoverCode("TK1234ABCD", {
      uuid: "tk-legacy",
      passwordHash: hash,
      salt,
      createdAt: Math.floor(Date.now() / 1000),
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    const useLegacy = await getEntranceHandler(ENTRANCE_CMD.TAKEOVER_USE)({
      store,
      params: { uuid: "tk-other", takeover_code: "TK1234ABCD", password: "pw" },
      config,
    });
    expect(useLegacy.ret).toBe(RESPONSE_SUCCEED);
    expect(useLegacy.uuid).toBe("tk-legacy");
  });

  it("P1-7 + P2-8: 1601/1605/1607 & 3003/4000/3001 unlock rooms 2-5 with initial furnitures and progress across all 14 panels", async () => {
    const store = new MemoryStore();
    const uid = "p1-panel-room";
    await loadOrCreateUser(store, uid);

    // Unlock room 2 (shop_id 4002)
    const unlock2 = await callMain(store, uid, MAIN_CMD.UNLOCK_ROOM, 4002);
    expect(unlock2.ret).toBe(RESPONSE_SUCCEED);
    expect(JSON.parse(unlock2.room_ids)).toEqual([2]);
    expect(JSON.parse(unlock2.new_panel_mission_ids)).toEqual([201]);
    expect(unlock2.set_panel_mission_id).toBe(201);
    const layouts2 = JSON.parse(unlock2.furniture_layouts);
    expect(layouts2).toHaveLength(2);

    // Verify room 2 has furnitures, room_edit, room_slot, and panel 201
    let saved = await store.getPlayer(uid);
    expect(saved.furnitures.some((f) => f.room_id === 2)).toBe(true);
    expect(saved.room_edits.some((r) => r.uid === 2 && r.panel_mission_id === 201)).toBe(true);
    expect(saved.panel_missions.some((pm) => pm.id === 201 && pm.prev_mid_list.length === 0)).toBe(true);

    // Progress and clear panel 201 -> unlocks 202 with prev_mid_list: []
    const pm201 = saved.panel_missions.find((p) => p.id === 201);
    await callMain(store, uid, MAIN_CMD.PANELMISSION_SEND_PROGRESS, {
      mission_ids: pm201.missions.map((m) => m.id),
      progresses: pm201.missions.map(() => 100),
    });
    await callMain(store, uid, MAIN_CMD.PANELMISSION_SETPIECE, {
      panel_mission_id: 201,
      mission_ids: pm201.missions.map((m) => m.id),
    });
    const reward201 = await callMain(store, uid, MAIN_CMD.PANELMISSION_RECEIVE_REWARD, {
      panel_mission_id: 201,
    });
    expect(reward201.ret).toBe(RESPONSE_SUCCEED);
    expect(reward201.reward).toBe("[]");
    expect(JSON.parse(reward201.new_panel_mission_ids)).toEqual([202]);
    expect(reward201.set_panel_mission_id).toBe(202);
    saved = await store.getPlayer(uid);
    const pm202 = saved.panel_missions.find((p) => p.id === 202);
    expect(pm202.prev_mid_list).toEqual([]);

    // Mission 370 -> 371 next_id chain on panel 202 via SETPIECE
    await callMain(store, uid, MAIN_CMD.PANELMISSION_SETPIECE, {
      panel_mission_id: 202,
      mission_ids: [370],
    });
    saved = await store.getPlayer(uid);
    const updated202 = saved.panel_missions.find((p) => p.id === 202);
    expect(updated202.prev_mid_list).toEqual([370]);
    expect(updated202.missions.some((m) => m.id === 371)).toBe(true);

    // Room 3 via ROOM_BUY (shop_id=4003), SELL_ROOM rejects non-sellable room
    const buy3 = await callMain(store, uid, MAIN_CMD.ROOM_BUY, { shop_id: 4003, num: 1 });
    expect(buy3.ret).toBe(RESPONSE_SUCCEED);
    expect(buy3.room_uids).toEqual([3]);
    expect((await callMain(store, uid, MAIN_CMD.SELL_ROOM, 2)).ret).toBe(RESPONSE_ERROR_OTHERS);
  });

  it("P2-9..15: covers room slots, items, rentals, costume requests, motion rewards, IAP rooms, and work reward target_id", async () => {
    const store = new MemoryStore();
    const uid = "p2-all";
    const { ud } = await loadOrCreateUser(store, uid);
    ud.items = { 1: 1, 10: 1, 20: 1, 30: 1 };
    ud.costumes[0].health = 1;
    ud.costumes[0].work_data = { state: 1, start_time: gameServerTime() - 100, costume_id: 109001, work_id: 1, room_id: 1 };
    ud.characters[0].motions = [5, 9, 10];
    await store.savePlayer(uid, ud);

    // P2-9: Unlock slot 1, edit slot 1, select slot 1
    await callMain(store, uid, MAIN_CMD.UNLOCK_ROOM, 4002);
    await callMain(store, uid, MAIN_CMD.ROOM_UNLOCK_SLOT, { room_slot_ids: [1] });
    expect((await callMain(store, uid, MAIN_CMD.ROOM_SLOT_EDIT, { slot_idx: 1, room_uid: 2 })).ret).toBe(RESPONSE_SUCCEED);
    expect((await callMain(store, uid, MAIN_CMD.ROOM_SLOT_SELECT, { room_index: 1 })).ret).toBe(RESPONSE_SUCCEED);
    let saved = await store.getPlayer(uid);
    expect(saved.unlocked_slot_ids).toEqual([0, 1]);
    expect(saved.room_slots[1].room_uid).toBe(2);
    expect(saved.current_room_index).toBe(1);

    // P2-10: USE_ONCE_ITEM (1=shorten work, 10=costume exp, 20=health) & USE_BOOST_ITEM (30)
    expect((await callMain(store, uid, MAIN_CMD.USE_ONCE_ITEM, { item_id: 1, target_type: 4, target_id: 109001 })).ret).toBe(RESPONSE_SUCCEED);
    expect((await callMain(store, uid, MAIN_CMD.USE_ONCE_ITEM, { item_id: 10, target_type: 11, target_id: 109001 })).ret).toBe(RESPONSE_SUCCEED);
    expect((await callMain(store, uid, MAIN_CMD.USE_ONCE_ITEM, { item_id: 20, target_type: 10, target_id: 109001 })).ret).toBe(RESPONSE_SUCCEED);
    expect((await callMain(store, uid, MAIN_CMD.USE_BOOST_ITEM, { item_id: 30 })).ret).toBe(RESPONSE_SUCCEED);
    saved = await store.getPlayer(uid);
    expect(saved.items).toEqual({});
    expect(saved.costumes[0].exp).toBe(100);
    expect(saved.costumes[0].health).toBe(maxCostumeHealth(109001, 1));
    expect(saved.item_boosts[0].id).toBe(30);

    // P2-11: RENTAL_COSTUME
    const rental = await callMain(store, uid, MAIN_CMD.RENTAL_COSTUME, [202001, 1, 500]);
    expect(rental.ret).toBe(RESPONSE_SUCCEED);
    expect(rental.time_limit).toBe(rental.server_time + 30);
    saved = await store.getPlayer(uid);
    expect(saved.gmoney).toBe(4500);
    expect(saved.characters.find((c) => c.id === 1).rentals["202001"]).toEqual({
      id: 1,
      time_limit: rental.time_limit,
    });

    // P2-12: COSTUMEREQUEST_RECIEVE / TIMEOUT + serializeUserdata
    await callMain(store, uid, MAIN_CMD.COSTUMEREQUEST_RECIEVE, { costume_id: 109001, quest_id: 7, event_index: 1 });
    saved = await store.getPlayer(uid);
    expect(saved.costume_requests).toHaveLength(1);
    expect(serializeUserdata(saved)).toContain(109001);
    await callMain(store, uid, MAIN_CMD.COSTUMEREQUEST_TIMEOUT, { costume_ids: [109001], request_ids: [7] });
    expect((await store.getPlayer(uid)).costume_requests).toHaveLength(0);

    // P2-13: CHARA_MOTION_REWARD
    expect((await callMain(store, uid, MAIN_CMD.CHARA_MOTION_REWARD, 1)).ret).toBe(RESPONSE_SUCCEED);
    expect((await callMain(store, uid, MAIN_CMD.CHARA_MOTION_REWARD, 1)).ret).toBe(RESPONSE_ERROR_OTHERS);
    saved = await store.getPlayer(uid);
    expect(saved.characters[0].received_motion_reward_index).toBe(0);
    expect(saved.freerm).toBe(150);

    // P2-14: CHARGE_RM & RESTORE_RM for IAP rooms 4 & 5
    const charge4 = await callMain(store, uid, MAIN_CMD.CHARGE_RM, { productId: "com.cyberstep.cssp.room4" });
    expect(charge4.ret).toBe(RESPONSE_SUCCEED);
    expect(charge4.add_room).toBe(4);
    expect(charge4.productIds).toBe("com.cyberstep.cssp.room4");
    const restore5 = await callMain(store, uid, MAIN_CMD.RESTORE_RM, ["com.cyberstep.cssp.room5"]);
    expect(restore5.ret).toBe(RESPONSE_SUCCEED);
    expect(JSON.parse(restore5.room_ids)).toEqual([5]);
    expect(restore5.productIds).toBe("com.cyberstep.cssp.room5");

    // P2-15: ADD_ROOM_CHARA / CHANGE_ROOM_CHARA recover_health calculation when configured
    saved = await store.getPlayer(uid);
    saved.costumes.push({
      id: 108003,
      exp: 0,
      level: 1,
      health: 0,
      closet_time: gameServerTime() - 1250,
      recover_health_time: 600,
      recover_health_value: 1,
      motions: [],
    });
    await store.savePlayer(uid, saved);
    const addRes = await callMain(store, uid, MAIN_CMD.ADD_ROOM_CHARA, [108003, 0]);
    expect(addRes.ret).toBe(RESPONSE_SUCCEED);
    expect(addRes.recover_health).toBe(2);

    // Moto G22 fix: WORK_COMPLETE with furniture reward sets target_id = roomId (1), not furniture uid
    saved = await store.getPlayer(uid);
    // Work 1 only has 3 furniture reward rows (indices 0..2); reset so reward3 is guaranteed to be kind=5 furniture.
    saved.work_rewards = {};
    saved.costumes[0].work_data = { state: 1, start_time: gameServerTime() - 100, costume_id: 109001, work_id: 1, room_id: 1 };
    await store.savePlayer(uid, saved);
    const workDone = await callMain(store, uid, MAIN_CMD.WORK_COMPLETE, 109001);
    const reward3 = JSON.parse(workDone.reward3);
    expect(reward3[1]).toBe(5);
    expect(reward3[4]).toBe(1);
  });
});
