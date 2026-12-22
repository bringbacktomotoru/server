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
    expect(reward201).not.toHaveProperty("reward");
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
    const rental = await callMain(store, uid, MAIN_CMD.RENTAL_COSTUME, [109001, 1, 500]);
    expect(rental.ret).toBe(RESPONSE_SUCCEED);
    expect(rental.time_limit).toBe(rental.server_time + 30);
    saved = await store.getPlayer(uid);
    expect(saved.gmoney).toBe(4500);
    expect(saved.characters.find((c) => c.id === 1).rentals["109001"]).toEqual({
      id: 202001,
      time_limit: rental.time_limit,
    });

    // P2-12: COSTUMEREQUEST_FIRST / RECIEVE / TIMEOUT + serializeUserdata
    const invalidReq = await callMain(store, uid, MAIN_CMD.COSTUMEREQUEST_RECIEVE, { costume_id: 0, quest_id: 7 });
    expect(invalidReq.ret).toBe(RESPONSE_ERROR_OTHERS);
    const firstReq = await callMain(store, uid, MAIN_CMD.COSTUMEREQUEST_FIRST, { costume_id: 109001, quest_id: 7 });
    expect(firstReq.ret).toBe(RESPONSE_SUCCEED);
    saved = await store.getPlayer(uid);
    expect(saved.costume_requests).toHaveLength(1);
    expect(saved.costume_requests[0]).toMatchObject({ id: 7, costume_id: 109001, state: 1, event_index: -1 });
    const origStartTime = saved.costume_requests[0].start_time;
    const origTargetId = saved.costume_requests[0].target_id;
    await callMain(store, uid, MAIN_CMD.COSTUMEREQUEST_RECIEVE, { costume_id: 109001, request_id: 7, event_index: 1 });
    saved = await store.getPlayer(uid);
    expect(saved.costume_requests).toHaveLength(1);
    expect(saved.costume_requests[0].state).toBe(2);
    expect(saved.costume_requests[0].event_index).toBe(1);
    expect(saved.costume_requests[0].start_time).toBe(origStartTime);
    expect(saved.costume_requests[0].target_id).toBe(origTargetId);
    expect(serializeUserdata(saved)).toContain(109001);
    await callMain(store, uid, MAIN_CMD.COSTUMEREQUEST_TIMEOUT, { costume_ids: [109001], request_ids: [7] });
    expect((await store.getPlayer(uid)).costume_requests).toHaveLength(0);

    // P2-12b: PAT_COSTUME updates pat_time, pat_power, pat_mood, health & enforces cooldown/power
    saved = await store.getPlayer(uid);
    const patTarget = saved.costumes.find((c) => c.id === 109001);
    patTarget.pat_time = 0;
    patTarget.pat_power = 2;
    patTarget.pat_mood = 0;
    patTarget.health = 0;
    await store.savePlayer(uid, saved);
    const pat1 = await callMain(store, uid, MAIN_CMD.PAT_COSTUME, 109001);
    expect(pat1.ret).toBe(RESPONSE_SUCCEED);
    expect(pat1.pat_power).toBe(1);
    expect(pat1.health).toBe(1);
    expect(pat1.pat_time).toBeGreaterThan(0);
    // Immediate repeat hits 1s cooldown without draining power further
    const patCooldown = await callMain(store, uid, MAIN_CMD.PAT_COSTUME, 109001);
    expect(patCooldown.ret).toBe(RESPONSE_SUCCEED);
    expect(patCooldown.pat_power).toBe(1);
    expect(patCooldown.health).toBe(1);
    // After 10s (< PAT_MOOD_UP), mood increments and power decrements to 0
    saved = await store.getPlayer(uid);
    const cAfter = saved.costumes.find((c) => c.id === 109001);
    cAfter.pat_time = pat1.pat_time - 10;
    await store.savePlayer(uid, saved);
    const pat2 = await callMain(store, uid, MAIN_CMD.PAT_COSTUME, 109001);
    expect(pat2.ret).toBe(RESPONSE_SUCCEED);
    expect(pat2.pat_power).toBe(0);
    expect(pat2.pat_mood).toBe(1);
    expect(pat2.health).toBe(2);
    // With 0 power (and past cooldown), returns error
    saved = await store.getPlayer(uid);
    saved.costumes.find((c) => c.id === 109001).pat_time = pat2.pat_time - 10;
    await store.savePlayer(uid, saved);
    const patEmpty = await callMain(store, uid, MAIN_CMD.PAT_COSTUME, 109001);
    expect(patEmpty.ret).toBe(RESPONSE_ERROR_OTHERS);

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

  it("END_TUTORIAL grants panel 101 on id 8 when missing and omits set_panel_mission_id otherwise", async () => {
    const store = new MemoryStore();
    const uid = "p2-end-tutorial";
    const { ud } = await loadOrCreateUser(store, uid);
    ud.panel_missions = [];
    ud.room_edits[0].panel_mission_id = -1;
    await store.savePlayer(uid, ud);

    const withoutLimit = await callMain(store, uid, MAIN_CMD.END_TUTORIAL, { ids: [1, 2] });
    expect(withoutLimit.ret).toBe(RESPONSE_SUCCEED);
    expect(withoutLimit.new_panel_mission_ids).toBe("[]");
    expect(withoutLimit).not.toHaveProperty("set_panel_mission_id");

    const withLimit = await callMain(store, uid, MAIN_CMD.END_TUTORIAL, { ids: [8] });
    expect(withLimit.ret).toBe(RESPONSE_SUCCEED);
    expect(withLimit.new_panel_mission_ids).toBe("[101]");
    expect(withLimit.set_panel_mission_id).toBe(101);
    const saved = await store.getPlayer(uid);
    expect(saved.panel_missions.some((pm) => pm.id === 101)).toBe(true);
    expect(saved.room_edits[0].panel_mission_id).toBe(101);

    const repeat = await callMain(store, uid, MAIN_CMD.END_TUTORIAL, { ids: [8] });
    expect(repeat.new_panel_mission_ids).toBe("[]");
    expect(repeat).not.toHaveProperty("set_panel_mission_id");
  });

  it("PRODUCT_UPDATE auto-transitions elapsed type-1 productions, PRODUCT_FINISH clears type-1 products even early, and PRODUCT_REWARDSTATE_CHANGE always includes finished_uids", async () => {
    const store = new MemoryStore();
    const uid = "p2-product-parity";
    const { ud } = await loadOrCreateUser(store, uid);
    const now = gameServerTime();
    ud.furnitures[0].product = {
      uid: 1,
      type: 1,
      id: 1,
      start_time: now,
      product_time: 300,
      state: 2,
      costume_id_list: [109001],
      room_index: 0,
      has_motion_reward: false,
      reward_states: [0, 1, 2, 3],
      tapped_num: 0,
      pool_tap_num: 0,
    };
    ud.furnitures[1].product = {
      uid: 2,
      type: 1,
      id: 1,
      start_time: now - 305,
      product_time: 300,
      state: 2,
      costume_id_list: [109001],
      room_index: 0,
      has_motion_reward: false,
      reward_states: [2, 3],
      tapped_num: 0,
      pool_tap_num: 0,
    };
    await store.savePlayer(uid, ud);

    // Early PRODUCT_FINISH (before start_time + product_time) succeeds and deletes furniture.product
    const finishRes = await callMain(store, uid, MAIN_CMD.PRODUCT_FINISH, {
      uids: [1],
      pool_taps: [17],
    });
    expect(finishRes.ret).toBe(RESPONSE_SUCCEED);
    let saved = await store.getPlayer(uid);
    expect(saved.furnitures[0].product).toBeUndefined();

    // PRODUCT_UPDATE auto-transitions remaining elapsed type-1 production (uid 2) and persists
    const updRes = await callMain(store, uid, MAIN_CMD.PRODUCT_UPDATE);
    expect(updRes.ret).toBe(RESPONSE_SUCCEED);
    expect(updRes.production_list.find((p) => p.uid === 2).state).toBe(3);
    saved = await store.getPlayer(uid);
    expect(saved.furnitures[1].product.state).toBe(3);

    // PRODUCT_REWARDSTATE_CHANGE always includes finished_uids (null when none finished, JSON array otherwise)
    const noAdvance = await callMain(store, uid, MAIN_CMD.PRODUCT_REWARDSTATE_CHANGE, {
      uids: [1],
      new_reward_states: [3],
    });
    expect(noAdvance).toHaveProperty("finished_uids", null);

    const advance = await callMain(store, uid, MAIN_CMD.PRODUCT_REWARDSTATE_CHANGE, {
      uids: [2],
      new_reward_states: [3],
    });
    expect(JSON.parse(advance.finished_uids)).toEqual([2]);
  });

  it("Tutorial 3 (uid=1) -> Tutorial 12 (uid=104) costume reuse succeeds via PRODUCT_FINISH clearing and PRODUCT_START eviction", async () => {
    const store = new MemoryStore();
    const uid = "tutorial-prod-reuse";
    const { ud } = await loadOrCreateUser(store, uid);
    ud.furnitures.push({
      furniture_id: 8407,
      uid: 104,
      exp: 0,
      level: 1,
      current_view_index: 0,
      product_type: 0,
      room_id: 1,
    });
    ud.costumes.push({
      id: 108002,
      exp: 0,
      level: 1,
      health: 100,
      pat_time: 0,
      pat_power: 3,
      pat_mood: 0,
      closet_time: -1,
      motions: [],
    });
    await store.savePlayer(uid, ud);

    // Tutorial 3: start production on furniture uid=1 with costume 109001
    const tut3Start = await callMain(store, uid, MAIN_CMD.PRODUCT_START, {
      uid: 1,
      costumeIds: [109001],
      roomIndex: 0,
    });
    expect(tut3Start.ret).toBe(RESPONSE_SUCCEED);

    // Early PRODUCT_FINISH (isRewardStateAllEnd / cancelProductList) frees uid=1 and costume 109001
    const tut3Finish = await callMain(store, uid, MAIN_CMD.PRODUCT_FINISH, {
      uids: [1],
      pool_taps: [0],
    });
    expect(tut3Finish.ret).toBe(RESPONSE_SUCCEED);
    let saved = await store.getPlayer(uid);
    expect(saved.furnitures.find((f) => f.uid === 1).product).toBeUndefined();

    // Tutorial 12: start production on uid=104 with costume 109001 succeeds
    const tut12Start = await callMain(store, uid, MAIN_CMD.PRODUCT_START, {
      uid: 104,
      costumeIds: [109001],
      roomIndex: 0,
    });
    expect(tut12Start.ret).toBe(RESPONSE_SUCCEED);

    // Even without PRODUCT_FINISH on uid=104, starting uid=1 with [109001] evicts 109001 from uid=104 and deletes empty product
    const evictSingle = await callMain(store, uid, MAIN_CMD.PRODUCT_START, {
      uid: 1,
      costumeIds: [109001],
      roomIndex: 0,
    });
    expect(evictSingle.ret).toBe(RESPONSE_SUCCEED);
    saved = await store.getPlayer(uid);
    expect(saved.furnitures.find((f) => f.uid === 104).product).toBeUndefined();
    expect(saved.furnitures.find((f) => f.uid === 1).product.costume_id_list).toEqual([109001]);

    // Overwriting a stale/state=3 type=1 product on the same target furniture succeeds cleanly
    saved.furnitures.find((f) => f.uid === 1).product.state = 3;
    saved.furnitures.find((f) => f.uid === 1).product.costume_id_list = [109001, 108002];
    await store.savePlayer(uid, saved);
    const overwriteSame = await callMain(store, uid, MAIN_CMD.PRODUCT_START, {
      uid: 1,
      costumeIds: [109001, 108002],
      roomIndex: 0,
    });
    expect(overwriteSame.ret).toBe(RESPONSE_SUCCEED);

    // Partial eviction: starting uid=104 with [109001] removes 109001 from uid=1 but keeps [108002]
    const evictPartial = await callMain(store, uid, MAIN_CMD.PRODUCT_START, {
      uid: 104,
      costumeIds: [109001],
      roomIndex: 0,
    });
    expect(evictPartial.ret).toBe(RESPONSE_SUCCEED);
    saved = await store.getPlayer(uid);
    expect(saved.furnitures.find((f) => f.uid === 1).product.costume_id_list).toEqual([108002]);
    expect(saved.furnitures.find((f) => f.uid === 104).product.costume_id_list).toEqual([109001]);

    // Unowned costume still rejects without evicting existing products
    const unowned = await callMain(store, uid, MAIN_CMD.PRODUCT_START, {
      uid: 1,
      costumeIds: [999999],
      roomIndex: 0,
    });
    expect(unowned.ret).toBe(-1);
    saved = await store.getPlayer(uid);
    expect(saved.furnitures.find((f) => f.uid === 104).product.costume_id_list).toEqual([109001]);

    // Type=2 levelup in progress on target furniture still rejects PRODUCT_START
    saved.furnitures.find((f) => f.uid === 104).product.type = 2;
    await store.savePlayer(uid, saved);
    const blockedByLevelup = await callMain(store, uid, MAIN_CMD.PRODUCT_START, {
      uid: 104,
      costumeIds: [109001],
      roomIndex: 0,
    });
    expect(blockedByLevelup.ret).toBe(-1);
  });

  it("ADD_POOL_HAPINESS pays both uid=-1 attract taps and uid>0 capped heart balloon taps", async () => {
    const store = new MemoryStore();
    const uid = "p2-pool-hapiness";
    const { ud } = await loadOrCreateUser(store, uid);
    // Default user has 8401 (uid=1, prod_id=1, cap=30) and 1703 (uid=2, no prod_id, default cap=30).
    // Add 909 (uid=3, prod_id=2, cap=40) and 8407 (uid=4, prod_id=4, cap=45) -> 4 distinct furniture IDs * 5 = 20 tap_hapiness.
    ud.furnitures.push(
      { furniture_id: 909, uid: 3, room_id: 1 },
      { furniture_id: 8407, uid: 4, room_id: 1 },
    );
    await store.savePlayer(uid, ud);
    const startGm = ud.gmoney;

    // uid=-1: max(1, floor(20/10)) = 2 GM/tap * 3 = 6
    // uid=1 (prod 1 cap 30): taps=50 capped to 30 * 20 = 600
    // uid=4 (prod 4 cap 45): taps=50 capped to 45 * 20 = 900
    // uid=999 (non-existent): ignored = 0
    const res = await callMain(store, uid, MAIN_CMD.ADD_POOL_HAPINESS, {
      furniture_uids: [-1, 1, 4, 999],
      tap_nums: [3, 50, 50, 10],
    });
    expect(res.ret).toBe(RESPONSE_SUCCEED);
    const saved = await store.getPlayer(uid);
    expect(saved.gmoney).toBe(startGm + 6 + 600 + 900);
  });

  it("RECIEVE_AD_VIDEO_REWARD awards 100 Free RM up to 5 times per UTC day and resets on next UTC day", async () => {
    const store = new MemoryStore();
    const uid = "p2-ad-video";
    const { ud } = await loadOrCreateUser(store, uid);
    const startFreerm = ud.freerm;
    const startGm = ud.gmoney;

    for (let i = 1; i <= 5; i++) {
      const r = await callMain(store, uid, MAIN_CMD.RECIEVE_AD_VIDEO_REWARD);
      expect(r.ret).toBe(RESPONSE_SUCCEED);
      expect(r.last_time).toBeGreaterThan(0);
    }
    let saved = await store.getPlayer(uid);
    expect(saved.freerm).toBe(startFreerm + 500);
    expect(saved.gmoney).toBe(startGm);
    expect(saved.ad_video_watch_count).toBe(5);

    // 6th watch on same UTC day rejected
    const sixth = await callMain(store, uid, MAIN_CMD.RECIEVE_AD_VIDEO_REWARD);
    expect(sixth.ret).toBe(RESPONSE_ERROR_OTHERS);
    expect((await store.getPlayer(uid)).freerm).toBe(startFreerm + 500);

    // Simulate previous watch on previous UTC day -> resets count to 1
    saved.last_ad_video_watch_time -= 86400;
    await store.savePlayer(uid, saved);
    const nextDay = await callMain(store, uid, MAIN_CMD.RECIEVE_AD_VIDEO_REWARD);
    expect(nextDay.ret).toBe(RESPONSE_SUCCEED);
    saved = await store.getPlayer(uid);
    expect(saved.freerm).toBe(startFreerm + 600);
    expect(saved.ad_video_watch_count).toBe(1);
  });

  it("CHARGE_RM supports full IAP catalog, bonus_rm, and idempotent room unlock", async () => {
    const store = new MemoryStore();
    const uid = "p2-charge-rm";
    const { ud } = await loadOrCreateUser(store, uid);
    const baseFreerm = ud.freerm;

    const rm36 = await callMain(store, uid, MAIN_CMD.CHARGE_RM, { productId: "rm36" });
    expect(rm36).toMatchObject({ ret: RESPONSE_SUCCEED, add_room: -1, add_rm: 240, bonus_rm: 120, productIds: "rm36" });
    expect((await store.getPlayer(uid)).freerm).toBe(baseFreerm + 360);

    const rm9800 = await callMain(store, uid, MAIN_CMD.CHARGE_RM, { productId: "cyberstep.cssp.rm9800" });
    expect(rm9800).toMatchObject({ ret: RESPONSE_SUCCEED, add_room: -1, add_rm: 7200000, bonus_rm: 0 });
    expect((await store.getPlayer(uid)).freerm).toBe(baseFreerm + 360 + 7200000);

    const room2First = await callMain(store, uid, MAIN_CMD.CHARGE_RM, { productId: "com.cyberstep.cssp.room2s" });
    expect(room2First).toMatchObject({ ret: RESPONSE_SUCCEED, add_room: 2 });

    const room2Second = await callMain(store, uid, MAIN_CMD.CHARGE_RM, { productId: "com.cyberstep.cssp.room2s" });
    expect(room2Second).toMatchObject({ ret: RESPONSE_SUCCEED, add_room: -1, add_rm: 0, bonus_rm: 0 });
  });
});
