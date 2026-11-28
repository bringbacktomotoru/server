/**
 * Costumes, Work, Production, Furniture Layout, and Room Character handlers.
 */

import { FIRST_COSTUME_IDS, MAIN_CMD, RESPONSE_ERROR_OTHERS, RESPONSE_INCOMPLETE } from "../constants.js";
import {
  addGm,
  allocUid,
  ensureCostume,
  gameServerTime,
  loadOrCreateUser,
} from "../domain/userData.js";
import { extractIntParam, makeMainResponse } from "./mainSession.js";
import { registerMain } from "./registry.js";
import { FURNITURE_PRODUCTION_IDS, FURNITURE_TYPE_13_IDS } from "../domain/furnitureProduction.js";

const PRODUCTION_SETTINGS = Object.freeze({
  1: { product_time: 300, tap_nums: [30], wait_taps: [10], limit_tap_time: 290 },
  2: { product_time: 300, tap_nums: [20, 20], wait_taps: [10, 20], limit_tap_time: 290 },
  3: { product_time: 300, tap_nums: [15, 15, 15], wait_taps: [10, 25, 40], limit_tap_time: 290 },
  4: { product_time: 300, tap_nums: [15, 15, 15], wait_taps: [20, 40, 60], limit_tap_time: 290 },
});

function findFurniture(ud, uid) {
  return (ud.furnitures ?? []).find((f) => Number(f.uid) === uid);
}

function productionList(ud) {
  return (ud.furnitures ?? [])
    .filter((f) => f.product)
    .map((f) => ({ uid: f.uid, ...f.product }));
}

function serializableProduction(product) {
  return {
    ...product,
    costume_id_list: JSON.stringify(product.costume_id_list ?? []),
    reward_states: JSON.stringify(product.reward_states ?? []),
  };
}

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
  registerMain(MAIN_CMD.PRODUCT_UPDATE, async ({ store, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    return makeMainResponse(MAIN_CMD.PRODUCT_UPDATE, {
      production_list: productionList(ud).map(serializableProduction),
    });
  });

  registerMain(MAIN_CMD.PRODUCT_START, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const producerUid = extractIntParam(params, "uid", -1);
    const furniture = findFurniture(ud, producerUid);
    const productionId = FURNITURE_PRODUCTION_IDS.get(Number(furniture?.furniture_id));
    const setting = PRODUCTION_SETTINGS[productionId];
    if (!furniture || !setting || furniture.product) {
      return makeMainResponse(MAIN_CMD.PRODUCT_START, null, -1);
    }
    const costumeIds = Array.isArray(params?.costumeIds)
      ? params.costumeIds.map(Number).filter(Number.isInteger).slice(0, 20)
      : [];
    if (costumeIds.length === 0 || costumeIds.some((id) => !(ud.costumes ?? []).some((c) => c.id === id))) {
      return makeMainResponse(MAIN_CMD.PRODUCT_START, null, -1);
    }
    if ((ud.furnitures ?? []).some((f) =>
      f.product?.type === 1 && (f.product.costume_id_list ?? []).some((id) => costumeIds.includes(id)))) {
      return makeMainResponse(MAIN_CMD.PRODUCT_START, null, -1);
    }
    const now = gameServerTime();
    const product = {
      uid: producerUid,
      type: 1,
      id: productionId,
      start_time: now,
      product_time: setting.product_time,
      state: 2,
      costume_id_list: costumeIds,
      room_index: extractIntParam(params, "roomIndex", -1),
      has_motion_reward: false,
      reward_states: [0, 1, 2, 3],
      tapped_num: 0,
      pool_tap_num: 0,
      next_rewardstate_time: now + 5,
    };
    furniture.product = product;
    const openingPanel = ud.panel_missions?.find((panel) => panel.id === 101);
    const startProductionMission = openingPanel?.missions?.find((mission) => mission.id === 10);
    if (FURNITURE_TYPE_13_IDS.has(Number(furniture.furniture_id)) &&
        startProductionMission && !startProductionMission.cleared) {
      startProductionMission.progress = Math.max(1, Number(startProductionMission.progress ?? 0));
      startProductionMission.cleared = true;
      if (openingPanel.missions.every((mission) => mission.cleared)) openingPanel.all_cleared = true;
    }
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.PRODUCT_START, {
      start_time: now,
      product_time: setting.product_time,
      reward_states: JSON.stringify(product.reward_states),
    });
  });

  registerMain(MAIN_CMD.PRODUCT_COMPLETE, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const producerUid = extractIntParam(params, "uid", -1);
    const furniture = findFurniture(ud, producerUid);
    if (!furniture?.product || gameServerTime() < furniture.product.start_time + furniture.product.product_time) {
      return makeMainResponse(MAIN_CMD.PRODUCT_COMPLETE, null, -1);
    }
    furniture.product.state = 3;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.PRODUCT_COMPLETE, { reward: [] });
  });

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
  registerMain(MAIN_CMD.PRODUCT_SHORTEN, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const producerUid = extractIntParam(params, "uid", -1);
    const product = findFurniture(ud, producerUid)?.product;
    const now = gameServerTime();
    const validProduct =
      product?.type === 1 &&
      product.state === 2 &&
      Number.isFinite(Number(product.start_time)) &&
      Number.isFinite(Number(product.product_time)) &&
      Number(product.product_time) > 0;
    if (!validProduct) {
      return makeMainResponse(MAIN_CMD.PRODUCT_SHORTEN, null, RESPONSE_ERROR_OTHERS);
    }
    const remaining = validProduct
      ? Math.max(0, Number(product.start_time) + Number(product.product_time) - now)
      : 0;
    const rule = await store.getConfig("game_rule");
    const secondsPerRm = Number(rule?.shorten_product_per_sec ?? 180);
    const cost = remaining > 0 && Number.isFinite(secondsPerRm) && secondsPerRm > 0
      ? Math.floor(remaining / secondsPerRm) + 1
      : 0;
    const freeRm = Number(ud.freerm ?? 0);
    const paidRm = Number(ud.rmoney ?? 0);

    if (
      remaining <= 0 ||
      !Number.isSafeInteger(cost) ||
      !Number.isSafeInteger(freeRm) ||
      !Number.isSafeInteger(paidRm) ||
      freeRm < 0 ||
      paidRm < 0 ||
      freeRm + paidRm < cost
    ) {
      return makeMainResponse(MAIN_CMD.PRODUCT_SHORTEN, null, RESPONSE_ERROR_OTHERS);
    }
    const fromFree = Math.min(freeRm, cost);
    ud.freerm = freeRm - fromFree;
    ud.rmoney = paidRm - (cost - fromFree);
    // The game rule charges against the whole remaining duration; move the
    // start timestamp back by exactly that duration, preserving product data.
    product.start_time -= remaining;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.PRODUCT_SHORTEN, {
      uid: producerUid,
      rmoney: Math.trunc(Number(ud.rmoney ?? 0)),
      freerm: Math.trunc(Number(ud.freerm ?? 0)),
    });
  });

  registerMain(MAIN_CMD.PRODUCT_CANCEL, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const producerUid = extractIntParam(params, "uid", -1);
    const furniture = findFurniture(ud, producerUid);
    if (furniture?.product) {
      delete furniture.product;
      await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.PRODUCT_CANCEL, { uid: producerUid });
  });

  registerMain(MAIN_CMD.PRODUCT_DELIVER_COMPLETE, async () =>
    makeMainResponse(MAIN_CMD.PRODUCT_DELIVER_COMPLETE),
  );
  registerMain(MAIN_CMD.PRODUCT_FINISH, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const uids = Array.isArray(params?.uids) ? params.uids : [];
    const now = gameServerTime();
    for (const rawUid of uids.slice(0, 50)) {
      const product = findFurniture(ud, Math.trunc(Number(rawUid)))?.product;
      if (!product || product.state !== 2) continue;
      if (now >= product.start_time + product.product_time) product.state = 3;
    }
    if (uids.length) await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.PRODUCT_FINISH);
  });

  registerMain(MAIN_CMD.PRODUCT_RECIEVE_TIMEOUT, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const producerUid = extractIntParam(params, "uid", -1);
    const furniture = findFurniture(ud, producerUid);
    const product = furniture?.product;
    if (
      product?.type === 1 &&
      product.state === 3 &&
      gameServerTime() >= product.start_time + product.product_time + 36000
    ) {
      delete furniture.product;
      await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.PRODUCT_RECIEVE_TIMEOUT, { uid: producerUid });
  });

  registerMain(MAIN_CMD.PRODUCT_TAP, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const producerUid = extractIntParam(params, "uid", -1);
    const furniture = findFurniture(ud, producerUid);
    const product = furniture?.product;
    if (product?.type === 1 && product.state === 2) {
      const setting = PRODUCTION_SETTINGS[product.id];
      if (
        setting &&
        product.reward_states?.[0] === 1 &&
        product.tapped_num < setting.tap_nums.reduce((sum, n) => sum + n, 0) &&
        gameServerTime() <= product.start_time + setting.limit_tap_time
      ) {
        product.tapped_num++;
        product.pool_tap_num++;
        await store.savePlayer(uid, ud);
      }
    }
    return makeMainResponse(MAIN_CMD.PRODUCT_TAP, {
      add_gm: 0,
      bonus_hapiness: 0,
      bonus_recover_time: -1,
    });
  });

  registerMain(MAIN_CMD.PRODUCT_REWARDSTATE_CHANGE, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const uids = Array.isArray(params?.uids) ? params.uids : [];
    const states = Array.isArray(params?.new_reward_states) ? params.new_reward_states : [];
    const finished = [];
    for (let i = 0; i < Math.min(uids.length, states.length, 50); i++) {
      const product = findFurniture(ud, Math.trunc(Number(uids[i])))?.product;
      if (!product || product.type !== 1) continue;
      const now = gameServerTime();
      const setting = PRODUCTION_SETTINGS[product.id];
      const current = product.reward_states?.[0];
      const next = product.reward_states?.[1];
      const canAdvance =
        (current === 0 && now >= product.start_time + 5) ||
        (current === 1 &&
          (product.tapped_num >= setting?.tap_nums.reduce((sum, n) => sum + n, 0) ||
            now >= product.start_time + (setting?.limit_tap_time ?? 0))) ||
        (current === 2 && now >= product.start_time + product.product_time);
      const newState = Math.trunc(Number(states[i]));
      if (!canAdvance || newState !== next) continue;
      product.reward_states.shift();
      product.next_rewardstate_time = next < 3 ? now + 5 : -1;
      if (newState === 3) {
        product.state = 3;
        finished.push(product.uid);
      }
    }
    if (uids.length > 0) await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.PRODUCT_REWARDSTATE_CHANGE, {
      finished_uids: finished.length ? JSON.stringify(finished) : null,
    });
  });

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
