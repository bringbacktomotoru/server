import { describe, expect, it, vi } from "vitest";
import { handleRequest } from "../src/app.js";
import { gameServerTime } from "../src/domain/userData.js";
import {
  ENTRANCE_CMD,
  MAIN_CMD,
  RESPONSE_ERROR_OTHERS,
  RESPONSE_INVALID_REQUEST,
  RESPONSE_NOT_ALLOWED,
  RESPONSE_SESSION_CLOSED,
  RESPONSE_SUCCEED,
  RESPONSE_TAKEOVER_EQUAL,
  RESPONSE_TAKEOVER_MISS,
  RESPONSE_UNAVAILABLE,
} from "../src/constants.js";
import { decryptPayload, encryptPayload } from "../src/crypto/sakanaWire.js";
import { ensureHandlersRegistered, listMainHandlers } from "../src/handlers/index.js";
import { MemoryStore } from "../src/storage/memoryStore.js";

/**
 * Exact JS mirror of 176.sk.bin UserData.load(ServerDataLoader).
 * Verifies every element is consumed and idx === datas.length at loader.close().
 */
function consumeUserdataArray(datas) {
  let idx = 0;
  const get = () => {
    expect(idx).toBeLessThan(datas.length);
    return datas[idx++];
  };

  const parsed = {
    friend_code: get(),
    name: get(),
    sex: get(),
    rank: get(),
    rankexp: get(),
    gmoney: get(),
    rmoney: get(),
    freerm: get(),
    capture_hapiness_time: get(),
  };

  // 1. FurnitureData (7 fields)
  const fNum = get();
  parsed.furnitures = [];
  for (let i = 0; i < fNum; i++) {
    const [fid, uid, _exp, lvl, _viewIdx, ptype] = Array.from({ length: 6 }, get);
    if (ptype > 0) {
      for (let j = 0; j < 5; j++) get(); // producer uid, type, product id, start, duration
      get(); // state
      const costumeCount = get();
      for (let j = 0; j < costumeCount; j++) get();
      get(); // room index
      get(); // motion reward flag
      const stateCount = get();
      for (let j = 0; j < stateCount; j++) get();
      get(); // tapped count
    }
    const roomId = get();
    parsed.furnitures.push({ furniture_id: fid, uid, level: lvl, room_id: roomId });
  }

  // 2. RoomSlotData
  const slotNum = get();
  for (let i = 0; i < slotNum; i++) {
    get(); // room_uid
    const resideLen = get();
    for (let j = 0; j < resideLen; j++) get();
  }

  // 3. Unlocked slots
  const unlockedNum = get();
  for (let i = 0; i < unlockedNum; i++) get();

  // 4. RoomEditData
  const roomNum = get();
  for (let i = 0; i < roomNum; i++) {
    get(); // uid
    get(); // room_id
    const flen = get();
    expect(flen).toBeGreaterThanOrEqual(0);
    for (let j = 0; j < flen; j++) {
      get(); // furniture uid
      get(); // x
      get(); // y
      get(); // z
      get(); // angle
    }
    get(); // panel_mission_id
    get(); // gmoney
  }

  // 5. room_layout 2D
  const rlSize = get();
  for (let i = 0; i < rlSize; i++) {
    const rowLen = get();
    for (let j = 0; j < rowLen; j++) get();
  }

  // 6. CostumeData
  const cosNum = get();
  parsed.costumes = [];
  for (let i = 0; i < cosNum; i++) {
    const [cid, _exp, lvl] = Array.from({ length: 8 }, get);
    const mNum = get();
    for (let j = 0; j < mNum; j++) get();
    const hasWork = get();
    expect(hasWork).toBe(0);
    parsed.costumes.push({ id: cid, level: lvl });
  }

  // 7. WorkRewardData
  expect(get()).toBe(0);

  // 8. Items
  const itemNum = get();
  for (let i = 0; i < itemNum; i++) {
    get();
    get();
  }

  // 9. Purchase records
  const prNum = get();
  for (let i = 0; i < prNum; i++) {
    get();
    get();
  }

  // 10. GachaData (6 ints per entry)
  const gachaNum = get();
  parsed.gacha_data = [];
  for (let i = 0; i < gachaNum; i++) {
    parsed.gacha_data.push({
      gacha_version: get(),
      id: get(),
      count: get(),
      limit_count: get(),
      limit_last_time: get(),
      step_last_time: get(),
    });
  }

  // 11. End tutorial IDs
  const tutNum = get();
  parsed.end_tutorial_ids = [];
  for (let i = 0; i < tutNum; i++) parsed.end_tutorial_ids.push(get());

  // 12. Costume requests (UserData.sk.sq:1712-1721, 6 ints per CostumeRequestData)
  const reqGroupNum = get();
  parsed.costume_requests = [];
  for (let i = 0; i < reqGroupNum; i++) {
    const crdLen = get();
    for (let j = 0; j < crdLen; j++) {
      parsed.costume_requests.push({
        id: get(),
        costume_id: get(),
        start_time: get(),
        target_id: get(),
        state: get(),
        event_index: get(),
      });
    }
  }

  // 13. Mails
  expect(get()).toBe(0);

  // 14. Characters
  const chNum = get();
  for (let i = 0; i < chNum; i++) {
    get(); // id
    const mlen = get();
    for (let j = 0; j < mlen; j++) get();
    get(); // received_motion_reward_index
    const rlen = get();
    for (let j = 0; j < rlen; j++) {
      get();
      get();
      get();
    }
  }

  // 15. Bonus happiness & ad video
  for (let i = 0; i < 4; i++) get();

  // 16. Panel missions
  const pmNum = get();
  parsed.panel_missions = [];
  for (let i = 0; i < pmNum; i++) {
    const id = get();
    const mLen = get();
    const missions = [];
    for (let j = 0; j < mLen; j++) {
      const missionId = get();
      get();
      get();
      get();
      missions.push(missionId);
    }
    get(); // all_cleared
    get(); // clear_date
    get(); // received_reward
    const prevLen = get();
    for (let j = 0; j < prevLen; j++) get();
    parsed.panel_missions.push({ id, missions });
  }

  // 17. Reply records
  const repNum = get();
  for (let i = 0; i < repNum; i++) {
    const k = get();
    const v = get();
    expect(typeof k).toBe("string");
    expect(typeof v).toBe("string");
  }

  expect(idx).toBe(datas.length);
  return parsed;
}

function makeEnv(extra = {}) {
  return {
    SESSION_SECRET: "test-secret-key-0123456789abcdef0123456789",
    BLOWFISH_KEY: "test",
    DEBUG_MODE: "false",
    ALLOW_PLAINTEXT_REQUESTS: "false",
    LOG_LEVEL: "error",
    ...extra,
  };
}

async function postEnc(store, env, path, payload) {
  const enc = encryptPayload(payload);
  const req = new Request(`https://example.invalid${path}`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: enc,
  });
  const res = await handleRequest(req, env, { store });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-length")).toBeTruthy();
  expect(res.headers.get("cache-control")).toContain("no-transform");
  const text = await res.text();
  const decoded = decryptPayload(text);
  expect(Array.isArray(decoded)).toBe(true);
  expect(decoded.length).toBe(1);
  return decoded[0];
}

describe("Tomoserver E2E protocol & handlers", () => {
  it("serves health, setting.json, pkg.json, and conf endpoints", async () => {
    const store = new MemoryStore();
    const env = makeEnv();

    const h = await handleRequest(new Request("https://example.invalid/health"), env, {
      store,
    });
    expect(await h.json()).toEqual({ status: "healthy" });
    expect(h.headers.get("x-content-type-options")).toBe("nosniff");

    for (const p of ["/setting.json", "/dl/setting.json"]) {
      const r = await handleRequest(new Request(`https://example.invalid${p}`), env, {
        store,
      });
      const body = await r.json();
      expect(body.release_pkg_version).toBe(1027);
      expect(body.min_pkg_version).toBe(1027);
      expect(body.mode).toBe(0);
    }

    for (const p of ["/pkg.json", "/dl/pkg.json"]) {
      const r = await handleRequest(new Request(`https://example.invalid${p}`), env, {
        store,
      });
      const body = await r.json();
      expect(body.version).toBe(1027);
      expect(body.mainsxr.url).toBe("https://example.invalid/dl/main.sxr");
      expect(body.sxrlist.length).toBe(8);
    }
  });

  it("handles full auth + gameplay persistence + ServerDataLoader validation", async () => {
    const store = new MemoryStore();
    const env = makeEnv();

    // 1. Auth
    const auth = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "player-test-001",
      cmd: ENTRANCE_CMD.AUTH,
      platform_id: 1,
      sk_ver: 100,
    });
    expect(auth.ret).toBe(RESPONSE_SUCCEED);
    expect(auth.first_login).toBe(true);
    expect(auth.addr).toBeNull();
    expect(typeof auth.sessionId).toBe("string");
    expect(auth.sessionId.startsWith("v1.")).toBe(true);

    const sid = auth.sessionId;
    const ud = consumeUserdataArray(auth.userdata);
    expect(ud.name).toBe("Player");
    expect(ud.gmoney).toBe(5000);
    expect(ud.freerm).toBe(100);
    expect(ud.end_tutorial_ids).toEqual([]);

    // 2. Input player info
    let r = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.INPUT_PLAYERINFO,
      params: { name: "KittyFan", sex: 2 },
      seq: 1,
    });
    expect(r.ret).toBe(RESPONSE_SUCCEED);

    // 3. Select first costume
    r = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.SELECT_FIRST_COSTUME,
      params: 0,
      seq: 2,
    });
    expect(r.ret).toBe(RESPONSE_SUCCEED);
    expect(r.costume_id).toBe(109001);

    // 4. Buy furniture
    r = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.LAYOUT_BUY,
      params: [1, 0, 1.25, 0, 2.5, 90],
      seq: 3,
    });
    expect(r.ret).toBe(RESPONSE_SUCCEED);
    expect(r.buy_uid).toBeGreaterThanOrEqual(100);
    expect(r.product_time).toBe(180);

    // 5. Charge RM and execute Aurora gacha (6-element JSON array)
    r = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.CHARGE_RM,
      params: {},
      seq: 4,
    });
    expect(r.ret).toBe(RESPONSE_SUCCEED);
    expect(r.productIds).toBe("com.cyberstep.cssp.rm1");

    r = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.EXECUTE_GACHA,
      params: [1, 0],
      seq: 5,
    });
    expect(r.ret).toBe(RESPONSE_SUCCEED);
    const gachaReward = JSON.parse(r.reward0);
    expect(gachaReward.length).toBe(6);
    expect([4, 5]).toContain(gachaReward[1]);
    expect(r.reward1).toBeNull();

    // 6. End tutorial & communication tap
    r = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.END_TUTORIAL,
      params: { ids: [1] },
      seq: 5,
    });
    expect(r.ret).toBe(RESPONSE_SUCCEED);
    expect(JSON.parse(r.new_panel_mission_ids)).toEqual([]);

    r = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.COMUNICATION_TAP,
      params: {},
      seq: 6,
    });
    expect(r.ret).toBe(RESPONSE_SUCCEED);
    expect(r.add_gm).toBe(20);

    // 7. GET_ALL verifies all mutations & passes ServerDataLoader
    const allResp = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.GET_ALL,
      params: {},
      seq: 7,
    });
    expect(allResp.ret).toBe(RESPONSE_SUCCEED);
    const ud2 = consumeUserdataArray(allResp.userdata);
    expect(ud2.name).toBe("KittyFan");
    expect(ud2.sex).toBe(2);
    expect(ud2.gmoney).toBe(4870);
    expect(ud2.costumes.some((c) => c.id === 109001)).toBe(true);
    expect(ud2.furnitures.some((f) => f.furniture_id === 10806)).toBe(true);
    expect(ud2.end_tutorial_ids).toContain(1);

    // 8. LOAD_CONF, CAPTURE, REGISTER_TOKEN, DELETE_MAIL, REPORT
    const conf = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.LOAD_CONF,
      params: {},
      seq: 8,
    });
    expect(conf.ret).toBe(RESPONSE_SUCCEED);
    expect(typeof conf.conf.GameRule).toBe("string");

    const cap = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.EXECUTE_CAPTURE_HAPINESS,
      params: {},
      seq: 9,
    });
    expect(cap.ret).toBe(RESPONSE_SUCCEED);
    expect(typeof cap.reward).toBe("number");

    const regTok = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.REGISTER_TOKEN,
      params: {},
      seq: 10,
    });
    expect(regTok.cmd).toBe(MAIN_CMD.REGISTER_TOKEN);

    const delMail = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.DELETE_MAIL,
      params: {},
      seq: 11,
    });
    expect(delMail.cmd).toBe(MAIN_CMD.DELETE_MAIL);

    const rep = await postEnc(store, env, "/app_kitty/report", {
      uuid: "player-test-001",
      cmd: 0,
      params: { log: "test report" },
    });
    expect(rep.ret).toBe(RESPONSE_SUCCEED);
  });

  it("enforces session security, debug gate, and single-use takeover codes", async () => {
    const store = new MemoryStore();
    const prodEnv = makeEnv({ DEBUG_MODE: "false" });

    // Invalid sessionId -> RESPONSE_SESSION_CLOSED (-2)
    const badSid = await postEnc(store, prodEnv, "/app_kitty/main", {
      sid: "v1.tampered.token",
      cmd: MAIN_CMD.GET_ALL,
      params: {},
    });
    expect(badSid.ret).toBe(RESPONSE_SESSION_CLOSED);

    // Debug entrance command blocked in production
    const blockedDebug = await postEnc(store, prodEnv, "/app_kitty/entrance", {
      uuid: "someone",
      cmd: ENTRANCE_CMD.DEBUG_COMPLETE_DATA,
    });
    expect(blockedDebug.ret).toBe(RESPONSE_NOT_ALLOWED);

    // Takeover flow with hashed password + single-use revocation
    const issue = await postEnc(store, prodEnv, "/app_kitty/entrance", {
      uuid: "orig-uuid-999",
      cmd: ENTRANCE_CMD.TAKEOVER_ISSUE,
      password: "secret",
    });
    expect(issue.ret).toBe(RESPONSE_SUCCEED);
    const code = issue.takeover_code;
    expect(code).toMatch(/^T[0-9A-F]{8}$/);

    // Wrong password
    const badPw = await postEnc(store, prodEnv, "/app_kitty/entrance", {
      uuid: "new-dev",
      cmd: ENTRANCE_CMD.TAKEOVER_USE,
      takeover_code: code,
      password: "wrong",
    });
    expect(badPw.ret).toBe(RESPONSE_TAKEOVER_MISS);

    // Correct password succeeds
    const goodPw = await postEnc(store, prodEnv, "/app_kitty/entrance", {
      uuid: "new-dev",
      cmd: ENTRANCE_CMD.TAKEOVER_USE,
      takeover_code: code,
      password: "secret",
    });
    expect(goodPw.ret).toBe(RESPONSE_SUCCEED);
    expect(goodPw.uuid).toBe("orig-uuid-999");

    // Reusing the same code fails (single-use)
    const replay = await postEnc(store, prodEnv, "/app_kitty/entrance", {
      uuid: "third-dev",
      cmd: ENTRANCE_CMD.TAKEOVER_USE,
      takeover_code: code,
      password: "secret",
    });
    expect(replay.ret).toBe(RESPONSE_TAKEOVER_MISS);
  });

  it("supports debug mode saves with all 19 tutorials skipped", async () => {
    const store = new MemoryStore();
    const debugEnv = makeEnv({ DEBUG_MODE: "true" });

    const auth = await postEnc(store, debugEnv, "/app_kitty/entrance", {
      uuid: "debug-player",
      cmd: ENTRANCE_CMD.AUTH,
    });
    const ud = consumeUserdataArray(auth.userdata);
    expect(ud.end_tutorial_ids.length).toBe(19);
    expect(ud.gmoney).toBe(50000);
    expect(ud.freerm).toBe(1000);
  });

  it("executes every registered main handler without errors", async () => {
    ensureHandlersRegistered();
    const store = new MemoryStore();
    const env = makeEnv();
    const auth = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "sweep-player",
      cmd: ENTRANCE_CMD.AUTH,
    });
    const sid = auth.sessionId;
    const allCmds = listMainHandlers();
    expect(allCmds.length).toBeGreaterThanOrEqual(75);

    const expectedRejectCmds = new Set([
      MAIN_CMD.LEVEL_UP_COSTUME,
      MAIN_CMD.RENTAL_COSTUME,
      MAIN_CMD.COSTUMEREQUEST_RECIEVE,
      MAIN_CMD.PRODUCT_START,
      MAIN_CMD.PRODUCT_COMPLETE,
      MAIN_CMD.PRODUCT_SHORTEN,
      MAIN_CMD.PRODUCT_LEVELUP_START,
      MAIN_CMD.PRODUCT_LEVELUP_COMPLETE,
      MAIN_CMD.LAYOUT_EDIT,
      MAIN_CMD.LAYOUT_REMOVE,
      MAIN_CMD.LAYOUT_BUY,
      MAIN_CMD.LAYOUT_BUY_NO_DELIVER,
      MAIN_CMD.USE_ONCE_ITEM,
      MAIN_CMD.USE_BOOST_ITEM,
      MAIN_CMD.PANELMISSION_RECEIVE_REWARD,
      MAIN_CMD.ADD_ROOM_CHARA,
      MAIN_CMD.REMOVE_ROOM_CHARA,
      MAIN_CMD.CHANGE_ROOM_CHARA,
      MAIN_CMD.SELL_FURNITURE,
      MAIN_CMD.SELL_ROOM,
      MAIN_CMD.SHOP_BUY,
      MAIN_CMD.UNLOCK_ROOM,
      MAIN_CMD.EXECUTE_GACHA,
      MAIN_CMD.EXECUTE_LIMIT_GACHA,
      MAIN_CMD.EXECUTE_STEP_GACHA,
      MAIN_CMD.ROOM_BUY,
      MAIN_CMD.ROOM_SLOT_EDIT,
      MAIN_CMD.ROOM_SLOT_SELECT,
      MAIN_CMD.CHARA_MOTION_REWARD,
    ]);
    for (const cmd of allCmds) {
      const r = await postEnc(store, env, "/app_kitty/main", { sid, cmd, params: {}, seq: 1 });
      expect(r.ret, `unexpected ret for command ${cmd}`).toBe(
        expectedRejectCmds.has(cmd) ? -1 : RESPONSE_SUCCEED,
      );
      expect(r.cmd).toBe(cmd);
    }
  });

  it("persists, times and pays work once", async () => {
    const store = new MemoryStore();
    const env = makeEnv();
    const auth = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "work-player",
      cmd: ENTRANCE_CMD.AUTH,
    });
    const sid = auth.sessionId;
    const started = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.WORK_START,
      params: [109001, 0],
    });
    expect(started.work_id).toBe(1);
    const active = await store.getPlayer("work-player");
    expect(active.costumes[0].work_data).toMatchObject({ work_id: 1, costume_id: 109001 });

    const remaining = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.WORK_UPDATE,
      params: 109001,
    });
    expect(remaining.remaining_time).toBeGreaterThan(0);
    expect((await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.WORK_COMPLETE,
      params: 109001,
    })).reward_index).toBe(-1);

    active.costumes[0].work_data.start_time -= 31;
    await store.savePlayer("work-player", active);
    const complete = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.WORK_COMPLETE,
      params: 109001,
    });
    expect(complete.work_id).toBe(1);
    expect(complete.reward_index).toBeGreaterThanOrEqual(0);
    const afterFirstClaim = await store.getPlayer("work-player");
    expect(afterFirstClaim.costumes[0].work_data).toBeUndefined();
    const paidItems = afterFirstClaim.furnitures.filter((f) => [7001, 6903, 7105].includes(f.furniture_id));
    expect(paidItems).toHaveLength(1);

    const replay = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.WORK_COMPLETE,
      params: 109001,
    });
    expect(replay.reward_index).toBe(-1);
    expect((await store.getPlayer("work-player")).furnitures.filter((f) => [7001, 6903, 7105].includes(f.furniture_id))).toHaveLength(1);
  });

  it("applies catalog shop purchases and rejects unaffordable or limited buys without charging", async () => {
    const store = new MemoryStore();
    const env = makeEnv();
    const auth = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "shop-contract",
      cmd: ENTRANCE_CMD.AUTH,
    });
    const sid = auth.sessionId;
    const buy = async (shop_id) => postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.SHOP_BUY, params: { shop_id }, seq: 1,
    });

    const before = await store.getPlayer("shop-contract");
    const purchased = await buy(1); // furniture 10806, price 150 GM
    expect(purchased.ret).toBe(RESPONSE_SUCCEED);
    expect(JSON.parse(purchased.reward0).slice(1, 4)).toEqual([5, 10806, 1]);
    let saved = await store.getPlayer("shop-contract");
    expect(saved.gmoney).toBe(before.gmoney - 150);
    expect(saved.furnitures.some((f) => f.furniture_id === 10806)).toBe(true);

    const cash = await buy(1410); // cash-only costume
    expect(cash.ret).not.toBe(RESPONSE_SUCCEED);
    expect((await store.getPlayer("shop-contract")).gmoney).toBe(saved.gmoney);

    // Set up the exact catalog-limited item at the cap.
    saved.purchase_records["1000"] = 1;
    await store.savePlayer("shop-contract", saved);
    const limited = await buy(1000);
    expect(limited.ret).not.toBe(RESPONSE_SUCCEED);
    expect((await store.getPlayer("shop-contract")).gmoney).toBe(saved.gmoney);

    saved.gmoney = 100;
    await store.savePlayer("shop-contract", saved);
    const unaffordable = await buy(1);
    expect(unaffordable.ret).not.toBe(RESPONSE_SUCCEED);
    expect((await store.getPlayer("shop-contract")).gmoney).toBe(100);
  });

  it("rejects a stale concurrent shop write instead of charging twice", async () => {
    const store = new MemoryStore();
    await store.savePlayer("concurrent-shop", { version: 3, gmoney: 500, purchase_records: {}, items: {} });
    const [first, second] = await Promise.all([
      store.getPlayer("concurrent-shop"),
      store.getPlayer("concurrent-shop"),
    ]);
    for (const player of [first, second]) {
      player.gmoney -= 150;
      player.items[10806] = Number(player.items[10806] ?? 0) + 1;
      player.purchase_records["1"] = Number(player.purchase_records["1"] ?? 0) + 1;
    }

    const results = await Promise.allSettled([
      store.savePlayer("concurrent-shop", first),
      store.savePlayer("concurrent-shop", second),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(await store.getPlayer("concurrent-shop")).toMatchObject({
      gmoney: 350,
      items: { 10806: 1 },
      purchase_records: { 1: 1 },
    });
  });

  it("sells only catalog-enabled furniture for its configured sell price", async () => {
    const store = new MemoryStore();
    const env = makeEnv();
    const auth = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "sell-contract",
      cmd: ENTRANCE_CMD.AUTH,
    });
    const sid = auth.sessionId;
    const before = await store.getPlayer("sell-contract");
    const response = await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.SELL_FURNITURE, params: 1, seq: 1,
    });
    expect(response.ret).toBe(RESPONSE_SUCCEED);
    const saved = await store.getPlayer("sell-contract");
    expect(saved.furnitures.some((f) => f.uid === 1)).toBe(false);
    expect(saved.gmoney - before.gmoney).toBe(3); // furnitures.conf: 8401 sell_price

    const rejected = await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.SELL_FURNITURE, params: 999999, seq: 1,
    });
    expect(rejected.ret).not.toBe(RESPONSE_SUCCEED);
  });

  it("starts, persists, and reports production using furniture production settings", async () => {
    const store = new MemoryStore();
    const env = makeEnv();
    const auth = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "production-player",
      cmd: ENTRANCE_CMD.AUTH,
    });
    const sid = auth.sessionId;

    const started = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.PRODUCT_START,
      params: { uid: 1, costumeIds: [109001], roomIndex: 0 },
      seq: 1,
    });
    expect(started.ret).toBe(RESPONSE_SUCCEED);
    expect(started.product_time).toBe(300);
    expect(JSON.parse(started.reward_states)).toEqual([0, 1, 2, 3]);

    const update = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.PRODUCT_UPDATE,
      params: {},
      seq: 2,
    });
    expect(update.production_list).toHaveLength(1);
    expect(update.production_list[0]).toMatchObject({
      uid: 1,
      type: 1,
      id: 1,
      product_time: 300,
      state: 2,
      costume_id_list: "[109001]",
    });

    await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.PRODUCT_REWARDSTATE_CHANGE,
      params: { uids: [1], new_reward_states: [3] },
      seq: 3,
    });
    expect(
      (await store.getPlayer("production-player")).furnitures.find((f) => f.uid === 1).product.reward_states,
    ).toEqual([0, 1, 2, 3]);

    const waiting = await store.getPlayer("production-player");
    waiting.furnitures.find((f) => f.uid === 1).product.start_time -= 6;
    await store.savePlayer("production-player", waiting);
    await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.PRODUCT_REWARDSTATE_CHANGE,
      params: { uids: [1], new_reward_states: [1] },
      seq: 4,
    });
    const beforeProductTap = await store.getPlayer("production-player");
    const productTap = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.PRODUCT_TAP,
      params: { uid: 1 },
      seq: 5,
    });
    expect(productTap).toMatchObject({ add_gm: 20, bonus_hapiness: 0, bonus_recover_time: -1 });
    const saved = await store.getPlayer("production-player");
    expect(saved.gmoney).toBe(beforeProductTap.gmoney + 20);
    expect(saved.furnitures.find((f) => f.uid === 1).product.tapped_num).toBe(1);

    const product = saved.furnitures.find((f) => f.uid === 1).product;
    product.start_time -= product.product_time + 1;
    await store.savePlayer("production-player", saved);
    const completed = await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.PRODUCT_COMPLETE,
      params: { uid: 1 },
      seq: 6,
    });
    expect(completed.reward).toEqual(["[3,0,50,0]", "[12,0,10,1]"]);
    const afterComplete = await store.getPlayer("production-player");
    const f1 = afterComplete.furnitures.find((f) => f.uid === 1);
    expect(f1.product).toBeUndefined();
    expect(f1.exp).toBe(10);
    expect(afterComplete.gmoney).toBe(saved.gmoney + 50);
  });

  it("levels up furniture only after the Squirrel level-table time and charges its configured costs", async () => {
    const store = new MemoryStore();
    const env = makeEnv();
    const auth = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "furniture-levelup-player",
      cmd: ENTRANCE_CMD.AUTH,
    });
    const sid = auth.sessionId;
    const player = await store.getPlayer("furniture-levelup-player");
    player.furnitures[0].exp = 4;
    await store.savePlayer("furniture-levelup-player", player);
    const start = await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.PRODUCT_LEVELUP_START, params: { uid: 1 }, seq: 1,
    });
    expect(start).toMatchObject({ ret: RESPONSE_SUCCEED, product_time: 60 });
    let persisted = await store.getPlayer("furniture-levelup-player");
    expect(persisted.furnitures[0].product).toMatchObject({ type: 2, id: 1, level_expected: 1 });
    const update = await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.PRODUCT_UPDATE, params: {}, seq: 2,
    });
    expect(JSON.parse(update.production_list[0].costume_id_list)).toEqual([]);
    await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.PRODUCT_FINISH, params: { uids: [1] }, seq: 3,
    });
    persisted = await store.getPlayer("furniture-levelup-player");
    expect(persisted.furnitures[0].product.state).toBe(2);
    const early = await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.PRODUCT_LEVELUP_COMPLETE, params: { uid: 1 }, seq: 4,
    });
    expect(early.ret).toBe(RESPONSE_ERROR_OTHERS);
    const completing = await store.getPlayer("furniture-levelup-player");
    completing.furnitures[0].product.start_time -= 61;
    await store.savePlayer("furniture-levelup-player", completing);
    const complete = await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.PRODUCT_LEVELUP_COMPLETE, params: { uid: 1 }, seq: 5,
    });
    expect(complete.ret).toBe(RESPONSE_SUCCEED);
    const saved = await store.getPlayer("furniture-levelup-player");
    expect(saved.furnitures[0]).toMatchObject({ level: 2, exp: 0 });
    expect(saved.gmoney).toBe(player.gmoney - 1);
    expect(saved.furnitures[0].product).toBeUndefined();
    expect(saved.room_edits[0].gmoney).toBe(player.room_edits[0].gmoney - 1);
    const repeat = await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.PRODUCT_LEVELUP_COMPLETE, params: { uid: 1 }, seq: 6,
    });
    expect(repeat.ret).toBe(RESPONSE_ERROR_OTHERS);
    saved.furnitures[0].exp = 4;
    await store.savePlayer("furniture-levelup-player", saved);
    const levelThreeStart = await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.PRODUCT_LEVELUP_START, params: { uid: 1 }, seq: 7,
    });
    expect(levelThreeStart.product_time).toBe(60);
    persisted = await store.getPlayer("furniture-levelup-player");
    expect(persisted.furnitures[0].product.level_expected).toBe(2);
    persisted.furnitures[0].product.start_time -= 61;
    await store.savePlayer("furniture-levelup-player", persisted);
    const levelThreeComplete = await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.PRODUCT_LEVELUP_COMPLETE, params: { uid: 1 }, seq: 8,
    });
    expect(levelThreeComplete.ret).toBe(RESPONSE_SUCCEED);
    expect((await store.getPlayer("furniture-levelup-player")).furnitures[0])
      .toMatchObject({ level: 3, exp: 0 });
  });

  it("uses the first saved room amount for pool GM, matching FurnitureAmountData", async () => {
    const store = new MemoryStore();
    const env = makeEnv();
    const auth = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "production-pool",
      cmd: ENTRANCE_CMD.AUTH,
    });
    const sid = auth.sessionId;
    const before = await store.getPlayer("production-pool");
    // Java UserData.load / FurnitureAmountData parity fixture:
    // room 1 inventory has three each of 8401, 1703, and 8402; only the
    // first two are placed in layouts. 100004 is the explicit base_tap_gm=0
    // override. Room 2 has three 1704s and must not affect room 1's payout.
    before.furnitures.push(
      { furniture_id: 8401, uid: 3, room_id: 1 },
      { furniture_id: 1703, uid: 4, room_id: 1 },
      { furniture_id: 8401, uid: 12, room_id: 1 },
      { furniture_id: 1703, uid: 13, room_id: 1 },
      { furniture_id: 8402, uid: 5, room_id: 1 },
      { furniture_id: 8402, uid: 6, room_id: 1 },
      { furniture_id: 8402, uid: 7, room_id: 1 },
      { furniture_id: 100004, uid: 8, room_id: 1 },
      { furniture_id: 1704, uid: 9, room_id: 2 },
      { furniture_id: 1704, uid: 10, room_id: 2 },
      { furniture_id: 1704, uid: 11, room_id: 2 },
    );
    before.room_edits.push({
      uid: 2,
      room_id: 2,
      layouts: [],
      gmoney: 0,
    });
    await store.savePlayer("production-pool", before);

    await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.ADD_POOL_HAPINESS,
      params: { furniture_uids: [-1], tap_nums: [3] },
      seq: 1,
    });
    // Three furniture IDs contribute 9 each => int(27 / 10) = 2 GM/tap.
    // Layout-only calculation would pay 2; summing rooms would pay 9.
    expect((await store.getPlayer("production-pool")).gmoney).toBe(before.gmoney + 6);
  });

  it("does not credit PRODUCT_TAP without a documented payout", async () => {
    const store = new MemoryStore();
    const env = makeEnv();
    const auth = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "production-tap-fallback",
      cmd: ENTRANCE_CMD.AUTH,
    });
    const before = await store.getPlayer("production-tap-fallback");
    const result = await postEnc(store, env, "/app_kitty/main", {
      sid: auth.sessionId,
      cmd: MAIN_CMD.PRODUCT_TAP,
      params: { uid: 1 },
      seq: 1,
    });
    expect(result).toMatchObject({ add_gm: 0, bonus_hapiness: 0, bonus_recover_time: -1 });
    expect((await store.getPlayer("production-tap-fallback")).gmoney).toBe(before.gmoney);
  });

  it("charges floor(time / step) + 1 at the exact 180-second boundary and rejects repeats", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-28T12:30:00Z"));
    try {
    const store = new MemoryStore();
    const env = makeEnv();
    const auth = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "production-shorten",
      cmd: ENTRANCE_CMD.AUTH,
    });
    const sid = auth.sessionId;
    await postEnc(store, env, "/app_kitty/main", {
      sid,
      cmd: MAIN_CMD.PRODUCT_START,
      params: { uid: 1, costumeIds: [109001], roomIndex: 0 },
      seq: 1,
    });
    const before = await store.getPlayer("production-shorten");
    const product = before.furnitures.find((f) => f.uid === 1).product;
    product.start_time = gameServerTime();
    product.product_time = 180;
    before.freerm = 1;
    before.rmoney = 2;
    await store.savePlayer("production-shorten", before);

    const response = await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.PRODUCT_SHORTEN, params: { uid: 1 }, seq: 2,
    });
    expect(response.ret).toBe(RESPONSE_SUCCEED);
    const saved = await store.getPlayer("production-shorten");
    expect(saved.freerm).toBe(0);
    expect(saved.rmoney).toBe(1);
    expect(saved.furnitures.find((f) => f.uid === 1).product.start_time).toBe(gameServerTime() - 180);
    expect(saved.furnitures.find((f) => f.uid === 1).product.reward_states).toEqual([0, 1, 2, 3]);

    const repeated = await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.PRODUCT_SHORTEN, params: { uid: 1 }, seq: 3,
    });
    expect(repeated.ret).toBe(RESPONSE_ERROR_OTHERS);
    const afterRepeat = await store.getPlayer("production-shorten");
    expect(afterRepeat.freerm).toBe(0);
    expect(afterRepeat.rmoney).toBe(1);
    expect(afterRepeat.furnitures.find((f) => f.uid === 1).product.start_time).toBe(gameServerTime() - 180);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects unaffordable and missing-producer shortening without mutating state", async () => {
    const store = new MemoryStore();
    const env = makeEnv();
    const auth = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "production-shorten-invalid",
      cmd: ENTRANCE_CMD.AUTH,
    });
    const sid = auth.sessionId;
    await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.PRODUCT_START,
      params: { uid: 1, costumeIds: [109001], roomIndex: 0 }, seq: 1,
    });
    const before = await store.getPlayer("production-shorten-invalid");
    before.furnitures.find((f) => f.uid === 1).product.start_time = gameServerTime();
    before.furnitures.find((f) => f.uid === 1).product.product_time = 181;
    before.freerm = 0;
    before.rmoney = 0;
    await store.savePlayer("production-shorten-invalid", before);

    const unaffordable = await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.PRODUCT_SHORTEN, params: { uid: 1 }, seq: 2,
    });
    expect(unaffordable.ret).toBe(RESPONSE_ERROR_OTHERS);
    const after = await store.getPlayer("production-shorten-invalid");
    expect(after.freerm).toBe(0);
    expect(after.rmoney).toBe(0);
    expect(after.furnitures.find((f) => f.uid === 1).product.start_time).toBe(
      before.furnitures.find((f) => f.uid === 1).product.start_time,
    );

    const missing = await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.PRODUCT_SHORTEN, params: { uid: 99999 }, seq: 3,
    });
    expect(missing.ret).toBe(RESPONSE_ERROR_OTHERS);
    expect((await store.getPlayer("production-shorten-invalid")).furnitures.find((f) => f.uid === 1).product.start_time)
      .toBe(before.furnitures.find((f) => f.uid === 1).product.start_time);

    const completed = await store.getPlayer("production-shorten-invalid");
    completed.furnitures.find((f) => f.uid === 1).product.state = 3;
    await store.savePlayer("production-shorten-invalid", completed);
    const finished = await postEnc(store, env, "/app_kitty/main", {
      sid, cmd: MAIN_CMD.PRODUCT_SHORTEN, params: { uid: 1 }, seq: 4,
    });
    expect(finished.ret).toBe(RESPONSE_ERROR_OTHERS);
  });

  it("enforces fail-closed security controls against abuse and injection", async () => {
    const store = new MemoryStore();
    const env = makeEnv();

    // 1. Missing or weak SESSION_SECRET must fail closed
    const weakRes = await postEnc(store, makeEnv({ SESSION_SECRET: "short" }), "/app_kitty/entrance", {
      uuid: "u1",
      cmd: ENTRANCE_CMD.AUTH,
    });
    expect(weakRes.ret).toBe(RESPONSE_UNAVAILABLE);

    // 2. GET method rejected on /app_kitty/* endpoints
    for (const p of ["/app_kitty/entrance", "/app_kitty/main", "/app_kitty/report"]) {
      const getRes = await handleRequest(new Request(`https://example.invalid${p}`), env, { store });
      expect(getRes.status).toBe(405);
    }

    // 3. Unknown entrance command never mints a session
    const unknownEnt = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "attacker-uuid",
      cmd: 9999,
    });
    expect(unknownEnt.ret).toBe(RESPONSE_INVALID_REQUEST);
    expect(unknownEnt.sessionId).toBeUndefined();

    // 4. Plaintext JSON rejected when ALLOW_PLAINTEXT_REQUESTS=false
    const plainRes = await handleRequest(
      new Request("https://example.invalid/app_kitty/entrance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uuid: "u1", cmd: 0 }),
      }),
      env,
      { store },
    );
    const plainDecoded = decryptPayload(await plainRes.text());
    expect(plainDecoded[0].ret).toBe(RESPONSE_INVALID_REQUEST);

    // 5. Path traversal / malformed conf name rejected
    const badConf = await handleRequest(new Request("https://example.invalid/conf/..%2Fetc%2Fpasswd"), env, {
      store,
    });
    expect(badConf.status).toBe(400);

    // 6. Oversized takeover password rejected before PBKDF2
    const longPw = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "u1",
      cmd: ENTRANCE_CMD.TAKEOVER_ISSUE,
      password: "a".repeat(200),
    });
    expect(longPw.ret).toBe(RESPONSE_INVALID_REQUEST);

    // 7. Same-UUID takeover rejected with RESPONSE_TAKEOVER_EQUAL
    const tk = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "same-user",
      cmd: ENTRANCE_CMD.TAKEOVER_ISSUE,
      password: "pw",
    });
    const sameRes = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "same-user",
      cmd: ENTRANCE_CMD.TAKEOVER_USE,
      takeover_code: tk.takeover_code,
      password: "pw",
    });
    expect(sameRes.ret).toBe(RESPONSE_TAKEOVER_EQUAL);

    // 8. Prototype pollution keys ignored in SELECT_REPLYKEY & SHOP_BUY
    const auth = await postEnc(store, env, "/app_kitty/entrance", {
      uuid: "proto-test",
      cmd: ENTRANCE_CMD.AUTH,
    });
    await postEnc(store, env, "/app_kitty/main", {
      sid: auth.sessionId,
      cmd: MAIN_CMD.SELECT_REPLYKEY,
      params: { keys: ["__proto__", "constructor", "safe_key"], values: ["bad", "bad", "ok"] },
    });
    await postEnc(store, env, "/app_kitty/main", {
      sid: auth.sessionId,
      cmd: MAIN_CMD.SHOP_BUY,
      params: { shop_id: "__proto__" },
    });
    const saved = await store.getPlayer("proto-test");
    expect(Object.keys(saved.reply_records)).toEqual(["safe_key"]);
    expect(Object.keys(saved.purchase_records)).toEqual([]);
  });
});
