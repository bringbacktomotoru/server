/**
 * Costumes, Work, Production, Furniture Layout, and Room Character handlers.
 */

import { FIRST_COSTUME_IDS, MAIN_CMD, RESPONSE_INCOMPLETE } from "../constants.js";
import {
  addGm,
  allocUid,
  ensureCostume,
  gameServerTime,
  loadOrCreateUser,
} from "../domain/userData.js";
import { extractIntParam, makeMainResponse } from "./mainSession.js";
import { registerMain } from "./registry.js";

// costume_action_settings[1..3] are the default Hello Kitty actions in the
// shipped costume settings. The repository does not currently load Squirrel
// settings at runtime; keep the supported server-side work table explicit.
const WORK_SETTINGS = {
  1: { time: 30, health: 1, gm: 3, costumeExp: 1, roomExp: 1, rewards: [[5, 7001, 1, 34], [5, 6903, 1, 33], [5, 7105, 1, 33]] },
  2: { time: 3600, health: 200, gm: 50, costumeExp: 10, roomExp: 5, rewards: [[3, 0, 100, 25], [2, 0, 3, 15], [9, 100, 1, 10], [5, 1706, 1, 16], [5, 6002, 1, 16], [5, 5603, 1, 17]] },
  3: { time: 10800, health: 500, gm: 120, costumeExp: 25, roomExp: 10, rewards: [[3, 0, 250, 25], [2, 0, 3, 10], [9, 101, 1, 10], [5, 3901, 1, 11], [5, 6401, 1, 11], [5, 1903, 1, 11], [5, 1901, 1, 11], [5, 1711, 1, 11]] },
};
const DEFAULT_COSTUME_ACTIONS = { 109001: [1, 2, 3] };

function workParams(params) {
  const values = Array.isArray(params) ? params : [];
  const costumeId = Number(values[0] ?? (typeof params === "number" ? params : params?.costume_id));
  const second = values[1] ?? params?.work_id ?? params?.action_index ?? 0;
  return { costumeId: Math.trunc(costumeId), selection: Math.trunc(Number(second)) };
}

function workCostume(ud, costumeId) {
  return Array.isArray(ud.costumes) ? ud.costumes.find((c) => Number(c.id) === costumeId) : null;
}

function pickWorkReward(setting, rewardData) {
  const known = new Set(rewardData?.[setting.id] ?? []);
  const available = setting.rewards.map((r, index) => ({ r, index })).filter(({ index }) => !known.has(index));
  if (!available.length) return null;
  const total = available.reduce((sum, { r }) => sum + r[3], 0);
  let roll = Math.random() * total;
  return available.find(({ r }) => (roll -= r[3]) < 0) ?? available[available.length - 1];
}

function extractFurnitureId(params) {
  if (params && typeof params === "object" && !Array.isArray(params)) {
    const raw = params.furniture_id ?? params.shop_id ?? 8401;
    const n = Math.trunc(Number(raw));
    return Number.isFinite(n) ? n : 8401;
  }
  if (Array.isArray(params) && params.length > 0) {
    const n = Math.trunc(Number(params[0]));
    return Number.isFinite(n) ? n : 8401;
  }
  return 8401;
}

export function registerGameplayHandlers() {
  // ---- Costumes & Work ----
  registerMain(MAIN_CMD.SELECT_FIRST_COSTUME, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const idx = extractIntParam(params, "idx", 0);
    const cosId =
      idx >= 0 && idx < FIRST_COSTUME_IDS.length ? FIRST_COSTUME_IDS[idx] : FIRST_COSTUME_IDS[0];
    ensureCostume(ud, cosId);
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.SELECT_FIRST_COSTUME, { costume_id: cosId });
  });

  registerMain(MAIN_CMD.WORK_START, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const { costumeId, selection } = workParams(params);
    const actions = DEFAULT_COSTUME_ACTIONS[costumeId];
    const costume = workCostume(ud, costumeId);
    const workId = actions?.[selection] ?? -1;
    const setting = WORK_SETTINGS[workId];
    if (costume && setting && !costume.work_data && Number(costume.health ?? 100) >= setting.health) {
      const start = gameServerTime();
      costume.health = Math.max(0, Number(costume.health ?? 100) - setting.health);
      costume.work_data = { state: 1, start_time: start, costume_id: costumeId, work_id: workId, room_id: 1 };
      await store.savePlayer(uid, ud);
      return makeMainResponse(MAIN_CMD.WORK_START, { work_id: workId, start_time: start });
    }
    return makeMainResponse(MAIN_CMD.WORK_START, {
      work_id: -1,
      start_time: gameServerTime(),
    });
  });

  registerMain(MAIN_CMD.WORK_UPDATE, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const costume = workCostume(ud, workParams(params).costumeId);
    const work = costume?.work_data;
    const setting = WORK_SETTINGS[work?.work_id];
    const remaining = work && setting ? Math.max(0, work.start_time + setting.time - gameServerTime()) : 0;
    return makeMainResponse(
      MAIN_CMD.WORK_UPDATE,
      { remaining_time: remaining },
      remaining ? RESPONSE_INCOMPLETE : 1,
    );
  });

  registerMain(MAIN_CMD.WORK_COMPLETE, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const costumeId = Array.isArray(params) ? Math.trunc(Number(params[0])) : extractIntParam(params, "costume_id", -1);
    const costume = workCostume(ud, costumeId);
    const work = costume?.work_data;
    const setting = WORK_SETTINGS[work?.work_id];
    if (!work || !setting || work.start_time + setting.time > gameServerTime()) {
      return makeMainResponse(MAIN_CMD.WORK_COMPLETE, { work_id: work?.work_id ?? -1, reward_index: -1 });
    }
    const collected = ud.work_rewards?.[costumeId]?.[work.work_id] ?? [];
    const { r, index } = pickWorkReward({ ...setting, id: work.work_id }, { [work.work_id]: collected });
    const granted = r ?? [3, 0, setting.gm, 100];
    const rewardIds = [allocUid(ud), allocUid(ud), allocUid(ud), allocUid(ud)];
    const roomId = Number(work.room_id ?? 1);
    addGm(ud, setting.gm + (granted[0] === 3 ? granted[2] : 0));
    costume.exp = Number(costume.exp ?? 0) + (setting.costumeExp ?? 0);
    if (granted[0] === 2) ud.freerm = Number(ud.freerm ?? 0) + granted[2];
    else if (granted[0] === 5) {
      ud.furnitures ??= [];
      ud.furnitures.push({ furniture_id: granted[1], uid: rewardIds[3], exp: 0, level: 1, current_view_index: 0, product_type: 0, room_id: 1 });
    } else if (granted[0] === 9) {
      const character = ud.characters?.find((c) => Number(c.id) === Math.floor(costumeId / 1000));
      if (character && !character.motions.includes(granted[1])) character.motions.push(granted[1]);
    }
    if (index !== undefined) {
      ud.work_rewards ??= {};
      ud.work_rewards[costumeId] ??= {};
      ud.work_rewards[costumeId][work.work_id] ??= [];
      ud.work_rewards[costumeId][work.work_id].push(index);
    }
    delete costume.work_data;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.WORK_COMPLETE, {
      work_id: work.work_id,
      reward_index: index ?? -1,
      reward0: JSON.stringify([rewardIds[0], 11, costumeId, setting.costumeExp ?? 0, costumeId]),
      reward1: JSON.stringify([rewardIds[1], 13, roomId, setting.roomExp ?? 0, roomId]),
      reward2: JSON.stringify([rewardIds[2], 3, 0, setting.gm, 0]),
      reward3: JSON.stringify([rewardIds[3], granted[0], granted[1], granted[2], granted[0] === 5 ? rewardIds[3] : 0]),
    });
  });

  registerMain(MAIN_CMD.WORK_CANCEL, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const costumeId = Array.isArray(params) ? Math.trunc(Number(params[0])) : extractIntParam(params, "costume_id", -1);
    const costume = workCostume(ud, costumeId);
    const workId = costume?.work_data?.work_id ?? -1;
    if (costume?.work_data) {
      costume.health = Math.min(100, Number(costume.health ?? 0) + (WORK_SETTINGS[workId]?.health ?? 0));
      delete costume.work_data;
      await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.WORK_CANCEL, { work_id: workId });
  });

  registerMain(MAIN_CMD.WORK_SHORTENING, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const costumeId = Array.isArray(params) ? Math.trunc(Number(params[0])) : extractIntParam(params, "costume_id", -1);
    const costume = workCostume(ud, costumeId);
    const work = costume?.work_data;
    const workId = work?.work_id ?? -1;
    const remaining = work ? Math.max(0, work.start_time + (WORK_SETTINGS[workId]?.time ?? 0) - gameServerTime()) : 0;
    const cost = remaining > 0 ? Math.floor(remaining / 180) + 1 : 0;
    if (cost && Number(ud.freerm ?? 0) + Number(ud.rmoney ?? 0) >= cost) {
      const free = Math.min(Number(ud.freerm ?? 0), cost);
      ud.freerm = Number(ud.freerm ?? 0) - free;
      ud.rmoney = Number(ud.rmoney ?? 0) - (cost - free);
      work.start_time -= remaining;
      await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.WORK_SHORTENING, {
      work_id: workId,
      rmoney: Math.trunc(Number(ud.rmoney ?? 0)),
      freerm: Math.trunc(Number(ud.freerm ?? 100)),
    });
  });

  registerMain(MAIN_CMD.LEVEL_UP_COSTUME, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const cosId = extractIntParam(params, "costume_id", -1);
    let newLevel = 2;
    if (cosId >= 0) {
      for (const c of ud.costumes ?? []) {
        if (c.id === cosId) {
          c.level = Math.trunc(Number(c.level ?? 1)) + 1;
          newLevel = c.level;
          break;
        }
      }
      await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.LEVEL_UP_COSTUME, { costume_level: newLevel });
  });

  registerMain(MAIN_CMD.PAT_COSTUME, async ({ store, params, uid, config }) => {
    const cosId = extractIntParam(params, "costume_id", -1);
    if (cosId >= 0) {
      const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
      const now = gameServerTime();
      for (const c of ud.costumes ?? []) {
        if (c.id === cosId) {
          c.pat_time = now;
          break;
        }
      }
      await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.PAT_COSTUME);
  });

  registerMain(MAIN_CMD.RENTAL_COSTUME, async () => {
    const now = gameServerTime();
    return makeMainResponse(MAIN_CMD.RENTAL_COSTUME, {
      time_limit: now + 3600,
      server_time: now,
    });
  });

  registerMain(MAIN_CMD.COSTUMEREQUEST_RECIEVE, async () =>
    makeMainResponse(MAIN_CMD.COSTUMEREQUEST_RECIEVE),
  );
  registerMain(MAIN_CMD.COSTUMEREQUEST_TIMEOUT, async () =>
    makeMainResponse(MAIN_CMD.COSTUMEREQUEST_TIMEOUT),
  );
  registerMain(MAIN_CMD.COSTUMEREQUEST_FIRST, async () =>
    makeMainResponse(MAIN_CMD.COSTUMEREQUEST_FIRST),
  );

  // ---- Production ----
  registerMain(MAIN_CMD.PRODUCT_UPDATE, async () =>
    makeMainResponse(MAIN_CMD.PRODUCT_UPDATE, { production_list: [] }),
  );

  registerMain(MAIN_CMD.PRODUCT_START, async () =>
    makeMainResponse(MAIN_CMD.PRODUCT_START, {
      start_time: gameServerTime(),
      product_time: 60,
      reward_states: "[0]",
    }),
  );

  registerMain(MAIN_CMD.PRODUCT_COMPLETE, async () =>
    makeMainResponse(MAIN_CMD.PRODUCT_COMPLETE, { reward: [] }),
  );

  registerMain(MAIN_CMD.PRODUCT_LEVELUP_START, async () =>
    makeMainResponse(MAIN_CMD.PRODUCT_LEVELUP_START, {
      start_time: gameServerTime(),
      product_time: 60,
      reward_states: "[0]",
    }),
  );

  registerMain(MAIN_CMD.PRODUCT_LEVELUP_COMPLETE, async () =>
    makeMainResponse(MAIN_CMD.PRODUCT_LEVELUP_COMPLETE),
  );
  registerMain(MAIN_CMD.PRODUCT_SHORTEN, async () => makeMainResponse(MAIN_CMD.PRODUCT_SHORTEN));

  registerMain(MAIN_CMD.PRODUCT_CANCEL, async ({ params }) =>
    makeMainResponse(MAIN_CMD.PRODUCT_CANCEL, { uid: extractIntParam(params, "uid", 0) }),
  );

  registerMain(MAIN_CMD.PRODUCT_DELIVER_COMPLETE, async () =>
    makeMainResponse(MAIN_CMD.PRODUCT_DELIVER_COMPLETE),
  );
  registerMain(MAIN_CMD.PRODUCT_FINISH, async () => makeMainResponse(MAIN_CMD.PRODUCT_FINISH));

  registerMain(MAIN_CMD.PRODUCT_RECIEVE_TIMEOUT, async ({ params }) =>
    makeMainResponse(MAIN_CMD.PRODUCT_RECIEVE_TIMEOUT, { uid: extractIntParam(params, "uid", 0) }),
  );

  registerMain(MAIN_CMD.PRODUCT_TAP, async ({ store, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    addGm(ud, 10);
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.PRODUCT_TAP, {
      add_gm: 10,
      bonus_hapiness: 0,
      bonus_recover_time: -1,
    });
  });

  registerMain(MAIN_CMD.PRODUCT_REWARDSTATE_CHANGE, async () =>
    makeMainResponse(MAIN_CMD.PRODUCT_REWARDSTATE_CHANGE, { finished_uids: null }),
  );

  // ---- Furniture & Room Layout ----
  registerMain(MAIN_CMD.LAYOUT_EDIT, async () => makeMainResponse(MAIN_CMD.LAYOUT_EDIT));
  registerMain(MAIN_CMD.LAYOUT_REMOVE, async () => makeMainResponse(MAIN_CMD.LAYOUT_REMOVE));

  registerMain(MAIN_CMD.LAYOUT_BUY, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const now = gameServerTime();
    const buyUid = allocUid(ud);
    const furnId = extractFurnitureId(params);
    if (!Array.isArray(ud.furnitures)) ud.furnitures = [];
    if (ud.furnitures.length < 1000) {
      ud.furnitures.push({
        furniture_id: furnId,
        uid: buyUid,
        exp: 0,
        level: 1,
        current_view_index: 0,
        product_type: 0,
        room_id: 1,
      });
    }
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.LAYOUT_BUY, {
      buy_uid: buyUid,
      deliver_start_time: now,
      product_time: 180,
    });
  });

  registerMain(MAIN_CMD.LAYOUT_BUY_NO_DELIVER, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const buyUid = allocUid(ud);
    const furnId = extractFurnitureId(params);
    if (!Array.isArray(ud.furnitures)) ud.furnitures = [];
    if (ud.furnitures.length < 1000) {
      ud.furnitures.push({
        furniture_id: furnId,
        uid: buyUid,
        exp: 0,
        level: 1,
        current_view_index: 0,
        product_type: 0,
        room_id: 1,
      });
    }
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.LAYOUT_BUY_NO_DELIVER, { buy_uid: buyUid });
  });

  // ---- Room Characters ----
  registerMain(MAIN_CMD.ADD_ROOM_CHARA, async () =>
    makeMainResponse(MAIN_CMD.ADD_ROOM_CHARA, { recover_health: 0 }),
  );

  registerMain(MAIN_CMD.REMOVE_ROOM_CHARA, async () =>
    makeMainResponse(MAIN_CMD.REMOVE_ROOM_CHARA, { closet_time: gameServerTime() }),
  );

  registerMain(MAIN_CMD.CHANGE_ROOM_CHARA, async () =>
    makeMainResponse(MAIN_CMD.CHANGE_ROOM_CHARA, {
      closet_time: gameServerTime(),
      recover_health: "[0,0]",
    }),
  );
}
