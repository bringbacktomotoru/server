/**
 * Costumes, Work, Production, Furniture Layout, and Room Character handlers.
 */

import { FIRST_COSTUME_IDS, MAIN_CMD, RESPONSE_ERROR_OTHERS, RESPONSE_INCOMPLETE, RESPONSE_UNAVAILABLE } from "../constants.js";
import {
  addGm,
  allocUid,
  ensureCharacter,
  ensureCostume,
  gameServerTime,
  loadOrCreateUser,
} from "../domain/userData.js";
import { RENTAL_COSTUME_SETTINGS } from "../domain/roomCatalog.js";
import { extractIntParam, makeMainResponse } from "./mainSession.js";
import { registerMain } from "./registry.js";
import {
  FURNITURE_PRODUCTION_IDS,
  FURNITURE_TYPE_13_IDS,
  PRODUCTION_SETTINGS,
  maxTapsForProduction,
} from "../domain/furnitureProduction.js";
import { FURNITURE_SETTINGS } from "../domain/furnitureCatalog.js";
import { editFurnitureLayout, parseLayoutEdit, parseLayoutRemove, removeFurnitureLayout } from "../domain/furnitureLayout.js";
import { purchasePlacedFurniture } from "../domain/layoutPurchase.js";
import {
  WORK_ACTIONS,
  WORK_CHARACTERS,
  WORK_SETTINGS,
  costumeMaxExp,
  costumeReleaseMotions,
  maxCostumeHealth,
} from "../domain/workCatalog.js";

// level_settings[1] from game/squirrel/project/conf/level_table.conf.sq.
// Only this table is represented by the bundled furniture configuration.
const FURNITURE_LEVELUP = Object.freeze({
  exp: [4, 4, 6, 10, 14, 20, 32, 44, 70, 120],
  gm: [1, 1, 5, 10, 100, 300, 600, 1000, 1500, 2000],
  time: [60, 60, 180, 300, 3600, 1800, 10800, 21600, 32400, 43200],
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
  if (!available.length) return { r: [-1, 3, 0, setting.gm, 100], index: -1 };
  const total = available.reduce((sum, { r }) => sum + r[3], 0);
  let roll = Math.random() * total;
  return available.find(({ r }) => (roll -= r[3]) < 0) ?? available[available.length - 1];
}

async function mutateLayout(cmd, { store, uid, config }, mutate) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let loaded = await store.getPlayerWithRevision(uid);
    if (!loaded) {
      await loadOrCreateUser(store, uid, { debug: config.debugMode });
      loaded = await store.getPlayerWithRevision(uid);
    }
    if (!loaded) break;
    const result = mutate(loaded.userData);
    if (!result) return makeMainResponse(cmd, null, RESPONSE_ERROR_OTHERS);
    if (result.unchanged || await store.compareAndSwapPlayer(uid, loaded.revision, result.userData)) {
      return makeMainResponse(cmd, result.data);
    }
  }
  return makeMainResponse(cmd, null, RESPONSE_UNAVAILABLE);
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
    const actions = WORK_ACTIONS[costumeId];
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
    const { r: granted, index } = pickWorkReward(
      { ...setting, id: work.work_id },
      { [work.work_id]: collected },
    );
    const rewardIds = [allocUid(ud), allocUid(ud), allocUid(ud), allocUid(ud)];
    const roomId = Math.trunc(Number(work.room_id ?? 1)) || 1;
    addGm(ud, setting.gm + (granted[0] === 3 ? granted[2] : 0));
    costume.exp = Number(costume.exp ?? 0) + (setting.costumeExp ?? 0);
    if (granted[0] === 2) ud.freerm = Number(ud.freerm ?? 0) + granted[2];
    else if (granted[0] === 5) {
      ud.furnitures ??= [];
      ud.furnitures.push({ furniture_id: granted[1], uid: rewardIds[3], exp: 0, level: 1, current_view_index: 0, product_type: 0, room_id: roomId });
    } else if (granted[0] === 9) {
      const characterId = WORK_CHARACTERS[costumeId] ?? Math.floor(costumeId / 1000);
      const character = ud.characters?.find((c) => Number(c.id) === characterId);
      if (character && !character.motions.includes(granted[1])) character.motions.push(granted[1]);
    }
    if (index >= 0) {
      if (!ud.work_rewards || Array.isArray(ud.work_rewards)) ud.work_rewards = {};
      ud.work_rewards[costumeId] ??= {};
      ud.work_rewards[costumeId][work.work_id] ??= [];
      ud.work_rewards[costumeId][work.work_id].push(index);
    }
    delete costume.work_data;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.WORK_COMPLETE, {
      work_id: work.work_id,
      reward_index: index,
      reward0: JSON.stringify([rewardIds[0], 11, costumeId, setting.costumeExp ?? 0, costumeId]),
      reward1: JSON.stringify([rewardIds[1], 13, roomId, setting.roomExp ?? 0, roomId]),
      reward2: JSON.stringify([rewardIds[2], 3, 0, setting.gm, 0]),
      reward3: JSON.stringify([rewardIds[3], granted[0], granted[1], granted[2], granted[0] === 5 ? roomId : 0]),
    });
  });

  registerMain(MAIN_CMD.WORK_CANCEL, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const costumeId = Array.isArray(params) ? Math.trunc(Number(params[0])) : extractIntParam(params, "costume_id", -1);
    const costume = workCostume(ud, costumeId);
    const workId = costume?.work_data?.work_id ?? -1;
    if (costume?.work_data) {
      costume.health = Math.min(
        maxCostumeHealth(costume.id, costume.level),
        Number(costume.health ?? 0) + (WORK_SETTINGS[workId]?.health ?? 0),
      );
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
    const costume = workCostume(ud, cosId);
    if (!costume) {
      return makeMainResponse(MAIN_CMD.LEVEL_UP_COSTUME, { costume_level: 0 }, RESPONSE_ERROR_OTHERS);
    }
    const startLevel = Math.trunc(Number(costume.level ?? 1));
    let exp = Math.trunc(Number(costume.exp ?? 0));
    let maxExp = costumeMaxExp(costume.id, startLevel);
    if (maxExp < 0 || exp < maxExp) {
      return makeMainResponse(MAIN_CMD.LEVEL_UP_COSTUME, { costume_level: 0 }, RESPONSE_ERROR_OTHERS);
    }
    let levelsGained = 0;
    const motions = Array.isArray(costume.motions) ? [...costume.motions] : [];
    while (maxExp >= 0 && exp >= maxExp) {
      levelsGained += 1;
      exp -= maxExp;
      const nextLevel = startLevel + levelsGained;
      for (const motionId of costumeReleaseMotions(nextLevel)) {
        if (!motions.includes(motionId)) motions.push(motionId);
      }
      maxExp = costumeMaxExp(costume.id, nextLevel);
    }
    costume.level = startLevel + levelsGained;
    costume.exp = exp;
    costume.health = maxCostumeHealth(costume.id, costume.level);
    costume.motions = motions;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.LEVEL_UP_COSTUME, { costume_level: levelsGained });
  });

  registerMain(MAIN_CMD.PAT_COSTUME, async ({ store, params, uid, config }) => {
    const cosId = extractIntParam(params, "costume_id", -1);
    if (cosId < 0) {
      return makeMainResponse(MAIN_CMD.PAT_COSTUME);
    }
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const costume = (ud.costumes ?? []).find((c) => Number(c.id) === cosId);
    if (!costume) {
      return makeMainResponse(MAIN_CMD.PAT_COSTUME);
    }
    // Mirrors CostumeData.execPat(st) in game/squirrel/project/src/data/CostumeData.sk.sq.
    // chara_pat_reward_settings is never referenced by the client, so no item drops are invented.
    const PAT_RECOVER_TIME = 60 * 60 * 3;
    const PAT_COOL_TIME = 1;
    const PAT_HEALTH = 1;
    const PAT_MOOD_UP = 60 * 60 * 2;
    const PAT_MOOD_DOWN = 60 * 60 * 12;
    const MAX_PAT_MOOD = 2;
    const MAX_PAT_POWER = 3;

    const now = gameServerTime();
    const prevPatTime = Math.trunc(Number(costume.pat_time ?? 0));
    let patPower = Math.max(0, Math.min(MAX_PAT_POWER, Math.trunc(Number(costume.pat_power ?? MAX_PAT_POWER))));
    let patMood = Math.max(0, Math.min(MAX_PAT_MOOD, Math.trunc(Number(costume.pat_mood ?? 0))));
    const health = Math.trunc(Number(costume.health ?? 0));
    const maxHealth = maxCostumeHealth(costume.id, Math.trunc(Number(costume.level ?? 1)));

    if (prevPatTime > 0 && now > prevPatTime) {
      const recovered = Math.floor((now - prevPatTime) / PAT_RECOVER_TIME);
      if (recovered > 0) {
        patPower = Math.min(MAX_PAT_POWER, patPower + recovered);
      }
    }

    const diff = now - (prevPatTime + PAT_COOL_TIME);
    if (prevPatTime > 0 && diff < 0) {
      return makeMainResponse(MAIN_CMD.PAT_COSTUME, {
        pat_time: prevPatTime,
        pat_power: patPower,
        pat_mood: patMood,
        health,
      });
    }
    if (patPower <= 0) {
      return makeMainResponse(
        MAIN_CMD.PAT_COSTUME,
        {
          pat_time: prevPatTime,
          pat_power: patPower,
          pat_mood: patMood,
          health,
        },
        RESPONSE_ERROR_OTHERS,
      );
    }

    if (prevPatTime > 0) {
      if (diff < PAT_MOOD_UP) {
        patMood = Math.min(MAX_PAT_MOOD, patMood + 1);
      } else if (diff > PAT_MOOD_DOWN) {
        patMood = Math.max(0, patMood - 1);
      }
    }

    costume.pat_time = now;
    costume.pat_power = Math.max(0, patPower - 1);
    costume.pat_mood = patMood;
    costume.health = Math.min(maxHealth, health + PAT_HEALTH);
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.PAT_COSTUME, {
      pat_time: costume.pat_time,
      pat_power: costume.pat_power,
      pat_mood: costume.pat_mood,
      health: costume.health,
    });
  });

  registerMain(MAIN_CMD.RENTAL_COSTUME, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const rawCosId = Array.isArray(params)
      ? Math.trunc(Number(params[0]))
      : extractIntParam(params, "costume_id", -1);
    const rentalId = Array.isArray(params)
      ? Math.trunc(Number(params[1]))
      : extractIntParam(params, "rental_id", -1);
    const rawPrice = Array.isArray(params)
      ? Math.trunc(Number(params[2]))
      : extractIntParam(params, "rental_price", -1);
    const rentalSetting = RENTAL_COSTUME_SETTINGS[rentalId];
    if (!rentalSetting) {
      return makeMainResponse(MAIN_CMD.RENTAL_COSTUME, null, RESPONSE_ERROR_OTHERS);
    }
    const rentalCostumeId = rentalSetting.costume_id;
    const price = rentalSetting.price;
    const duration = rentalSetting.time;
    if (Number.isSafeInteger(rawPrice) && rawPrice >= 0 && rawPrice !== price) {
      return makeMainResponse(MAIN_CMD.RENTAL_COSTUME, null, RESPONSE_ERROR_OTHERS);
    }
    const cosId = Number.isSafeInteger(rawCosId) && rawCosId > 0 ? rawCosId : rentalCostumeId;
    const charaId = WORK_CHARACTERS[cosId] ?? Math.floor(cosId / 1000);
    if (!Number.isSafeInteger(charaId) || charaId <= 0 || Math.trunc(Number(ud.gmoney ?? 0)) < price) {
      return makeMainResponse(MAIN_CMD.RENTAL_COSTUME, null, RESPONSE_ERROR_OTHERS);
    }
    const now = gameServerTime();
    const timeLimit = now + duration;
    addGm(ud, -price);
    const character = ensureCharacter(ud, charaId);
    if (character) {
      if (!character.rentals || typeof character.rentals !== "object") character.rentals = {};
      character.rentals[String(cosId)] = { id: rentalCostumeId, time_limit: timeLimit };
    }
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.RENTAL_COSTUME, {
      time_limit: timeLimit,
      server_time: now,
    });
  });

  registerMain(MAIN_CMD.COSTUMEREQUEST_RECIEVE, async ({ store, params, uid, config }) => {
    const obj = params && typeof params === "object" && !Array.isArray(params) ? params : {};
    const costumeId = Math.trunc(Number(obj.costume_id));
    const questId = Math.trunc(Number(obj.quest_id ?? obj.request_id));
    const rawEventIndex = Math.trunc(Number(obj.event_index ?? -1));
    const eventIndex = Number.isSafeInteger(rawEventIndex) ? rawEventIndex : -1;
    if (!Number.isSafeInteger(costumeId) || costumeId <= 0 || !Number.isSafeInteger(questId) || questId <= 0) {
      return makeMainResponse(MAIN_CMD.COSTUMEREQUEST_RECIEVE, null, RESPONSE_ERROR_OTHERS);
    }
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    if (!Array.isArray(ud.costume_requests)) ud.costume_requests = [];
    let existing = ud.costume_requests.find(
      (r) => Number(r.costume_id) === costumeId && Number(r.id) === questId,
    );
    if (!existing) {
      const rawTargetId = Math.trunc(Number(obj.target_id ?? -1));
      existing = {
        id: questId,
        costume_id: costumeId,
        start_time: gameServerTime(),
        target_id: Number.isSafeInteger(rawTargetId) ? rawTargetId : -1,
      };
      ud.costume_requests.push(existing);
    }
    existing.state = 2;
    existing.event_index = eventIndex;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.COSTUMEREQUEST_RECIEVE);
  });

  registerMain(MAIN_CMD.COSTUMEREQUEST_TIMEOUT, async ({ store, params, uid, config }) => {
    if (
      params &&
      typeof params === "object" &&
      !Array.isArray(params) &&
      Array.isArray(params.costume_ids) &&
      Array.isArray(params.request_ids)
    ) {
      const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
      if (Array.isArray(ud.costume_requests) && ud.costume_requests.length > 0) {
        const pairs = new Set();
        const len = Math.min(params.costume_ids.length, params.request_ids.length, 50);
        for (let i = 0; i < len; i++) {
          pairs.add(`${Math.trunc(Number(params.costume_ids[i]))}:${Math.trunc(Number(params.request_ids[i]))}`);
        }
        const before = ud.costume_requests.length;
        ud.costume_requests = ud.costume_requests.filter(
          (r) => !pairs.has(`${Math.trunc(Number(r.costume_id))}:${Math.trunc(Number(r.id))}`),
        );
        if (ud.costume_requests.length !== before) await store.savePlayer(uid, ud);
      }
    }
    return makeMainResponse(MAIN_CMD.COSTUMEREQUEST_TIMEOUT);
  });
  registerMain(MAIN_CMD.COSTUMEREQUEST_FIRST, async ({ store, params, uid, config }) => {
    if (params && typeof params === "object" && !Array.isArray(params)) {
      const costumeId = Math.trunc(Number(params.costume_id));
      const questId = Math.trunc(Number(params.quest_id ?? params.request_id ?? 1));
      const targetId = Math.trunc(Number(params.target_id ?? -1));
      if (Number.isSafeInteger(costumeId) && costumeId > 0 && Number.isSafeInteger(questId) && questId > 0) {
        const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
        if (!Array.isArray(ud.costume_requests)) ud.costume_requests = [];
        const exists = ud.costume_requests.some(
          (r) => Number(r?.costume_id) === costumeId && Number(r?.id) === questId,
        );
        if (!exists) {
          ud.costume_requests.push({
            id: questId,
            costume_id: costumeId,
            start_time: gameServerTime(),
            target_id: Number.isSafeInteger(targetId) ? targetId : -1,
            state: 1,
            event_index: -1,
          });
          await store.savePlayer(uid, ud);
        }
      }
    }
    return makeMainResponse(MAIN_CMD.COSTUMEREQUEST_FIRST);
  });

  // ---- Production ----
  registerMain(MAIN_CMD.PRODUCT_UPDATE, async ({ store, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const now = gameServerTime();
    let changed = false;
    for (const f of ud.furnitures ?? []) {
      const p = f?.product;
      if (!p) continue;
      if (
        Number(p.type ?? 1) === 1 &&
        Number(p.state ?? 2) === 2 &&
        now >= Number(p.start_time ?? 0) + Number(p.product_time ?? 300)
      ) {
        p.state = 3;
        changed = true;
      }
    }
    if (changed) await store.savePlayer(uid, ud);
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
    if (!furniture || !setting || Number(furniture.product?.type) === 2) {
      return makeMainResponse(MAIN_CMD.PRODUCT_START, null, -1);
    }
    const costumeIds = Array.isArray(params?.costumeIds)
      ? params.costumeIds.map(Number).filter(Number.isInteger).slice(0, 20)
      : [];
    if (costumeIds.length === 0 || costumeIds.some((id) => !(ud.costumes ?? []).some((c) => c.id === id))) {
      return makeMainResponse(MAIN_CMD.PRODUCT_START, null, -1);
    }
    const costumeSet = new Set(costumeIds);
    for (const other of ud.furnitures ?? []) {
      if (other === furniture || other.product?.type !== 1) continue;
      const list = other.product.costume_id_list;
      if (!Array.isArray(list) || !list.some((id) => costumeSet.has(Number(id)))) continue;
      other.product.costume_id_list = list.filter((id) => !costumeSet.has(Number(id)));
      if (other.product.costume_id_list.length === 0) {
        delete other.product;
      }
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
    const product = furniture?.product;
    if (
      product?.type !== 1 ||
      (product.state !== 3 && gameServerTime() < product.start_time + product.product_time)
    ) {
      return makeMainResponse(MAIN_CMD.PRODUCT_COMPLETE, null, -1);
    }
    const rewardGm = 50;
    const rewardExp = 10;
    furniture.exp = Math.trunc(Number(furniture.exp ?? 0)) + rewardExp;
    addGm(ud, rewardGm);
    delete furniture.product;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.PRODUCT_COMPLETE, {
      reward: [
        JSON.stringify([3, 0, rewardGm, 0]),
        JSON.stringify([12, 0, rewardExp, producerUid]),
      ],
    });
  });

  registerMain(MAIN_CMD.PRODUCT_LEVELUP_START, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const furniture = findFurniture(ud, extractIntParam(params, "uid", -1));
    const level = Math.trunc(Number(furniture?.level ?? 1));
    const index = level - 1;
    const knownFurniture = Object.hasOwn(FURNITURE_SETTINGS, String(furniture?.furniture_id));
    const levelTableId = knownFurniture ? 1 : 0;
    const tableIndex = Math.min(index, FURNITURE_LEVELUP.exp.length - 1);
    const cost = levelTableId === 1 ? FURNITURE_LEVELUP.exp[tableIndex] : undefined;
    const gm = levelTableId === 1 ? FURNITURE_LEVELUP.gm[tableIndex] : undefined;
    const time = levelTableId === 1 ? FURNITURE_LEVELUP.time[tableIndex] : undefined;
    if (
      !furniture || !knownFurniture || furniture.product || !Number.isInteger(level) || level < 1 ||
      level >= FURNITURE_LEVELUP.exp.length + 1 ||
      cost === undefined || Number(furniture.exp ?? 0) < cost ||
      Number(ud.gmoney ?? ud.gm ?? 0) < gm
    ) {
      return makeMainResponse(MAIN_CMD.PRODUCT_LEVELUP_START, null, RESPONSE_ERROR_OTHERS);
    }
    const now = gameServerTime();
    furniture.product = {
      uid: Number(furniture.uid),
      type: 2,
      id: levelTableId,
      level_expected: level,
      start_time: now,
      product_time: time,
      state: 2,
      costume_id_list: [],
      room_index: -1,
      has_motion_reward: false,
      reward_states: [],
      tapped_num: 0,
    };
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.PRODUCT_LEVELUP_START, {
      start_time: now,
      product_time: time,
      reward_states: "[]",
    });
  });

  registerMain(MAIN_CMD.PRODUCT_LEVELUP_COMPLETE, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const furniture = findFurniture(ud, extractIntParam(params, "uid", -1));
    const product = furniture?.product;
    if (
      product?.type !== 2 || product.state !== 2 ||
      gameServerTime() < Number(product.start_time) + Number(product.product_time)
    ) {
      return makeMainResponse(MAIN_CMD.PRODUCT_LEVELUP_COMPLETE, null, RESPONSE_ERROR_OTHERS);
    }
    const expectedLevel = Math.trunc(Number(product.level_expected));
    if (
      product.id !== 1 || !Number.isInteger(expectedLevel) ||
      Math.trunc(Number(furniture.level ?? 1)) !== expectedLevel ||
      !Object.hasOwn(FURNITURE_SETTINGS, String(furniture.furniture_id))
    ) {
      return makeMainResponse(MAIN_CMD.PRODUCT_LEVELUP_COMPLETE, null, RESPONSE_ERROR_OTHERS);
    }
    const index = Math.min(expectedLevel - 1, FURNITURE_LEVELUP.exp.length - 1);
    const cost = FURNITURE_LEVELUP.exp[index];
    const gm = FURNITURE_LEVELUP.gm[index];
    if (cost === undefined || gm === undefined) {
      return makeMainResponse(MAIN_CMD.PRODUCT_LEVELUP_COMPLETE, null, RESPONSE_ERROR_OTHERS);
    }
    if (!Number.isSafeInteger(cost) || !Number.isSafeInteger(gm) ||
        Number(furniture.exp ?? 0) < cost || Number(ud.gmoney ?? ud.gm ?? 0) < gm) {
      return makeMainResponse(MAIN_CMD.PRODUCT_LEVELUP_COMPLETE, null, RESPONSE_ERROR_OTHERS);
    }
    furniture.exp = Number(furniture.exp ?? 0) - cost;
    furniture.level = Math.trunc(Number(furniture.level ?? 1)) + 1;
    addGm(ud, -gm);
    delete furniture.product;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.PRODUCT_LEVELUP_COMPLETE);
  });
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
    let changed = false;
    const limit = Math.min(uids.length, 50);
    for (let i = 0; i < limit; i++) {
      const furniture = findFurniture(ud, Math.trunc(Number(uids[i])));
      const product = furniture?.product;
      if (!product || Number(product.type ?? 1) !== 1) continue;
      delete furniture.product;
      changed = true;
    }
    if (changed) await store.savePlayer(uid, ud);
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
    let addGmAmount = 0;
    if (product?.type === 1 && product.state === 2) {
      const setting = PRODUCTION_SETTINGS[product.id];
      if (
        setting &&
        product.reward_states?.[0] === 1 &&
        product.tapped_num < maxTapsForProduction(product.id, 0) &&
        gameServerTime() <= product.start_time + setting.limit_tap_time
      ) {
        product.tapped_num++;
        product.pool_tap_num++;
        addGmAmount = 20;
        addGm(ud, addGmAmount);
        await store.savePlayer(uid, ud);
      }
    }
    return makeMainResponse(MAIN_CMD.PRODUCT_TAP, {
      add_gm: addGmAmount,
      bonus_hapiness: 0,
      bonus_recover_time: -1,
    });
  });

  registerMain(MAIN_CMD.PRODUCT_REWARDSTATE_CHANGE, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const uids = Array.isArray(params?.uids) ? params.uids : [];
    const states = Array.isArray(params?.new_reward_states) ? params.new_reward_states : [];
    const finished = [];
    let changed = false;
    const now = gameServerTime();
    for (let i = 0; i < Math.min(uids.length, states.length, 50); i++) {
      const product = findFurniture(ud, Math.trunc(Number(uids[i])))?.product;
      if (!product || product.type !== 1) continue;
      const setting = PRODUCTION_SETTINGS[product.id];
      const current = product.reward_states?.[0];
      const next = product.reward_states?.[1];
      const canAdvance =
        (current === 0 && now >= product.start_time + 5) ||
        (current === 1 &&
          (product.tapped_num >= maxTapsForProduction(product.id, 0) ||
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
      changed = true;
    }
    if (changed) await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.PRODUCT_REWARDSTATE_CHANGE, {
      finished_uids: finished.length ? JSON.stringify(finished) : null,
    });
  });

  // ---- Furniture & Room Layout ----
  registerMain(MAIN_CMD.LAYOUT_EDIT, async (context) => {
    const request = parseLayoutEdit(context.params);
    if (!request) return makeMainResponse(MAIN_CMD.LAYOUT_EDIT, null, RESPONSE_ERROR_OTHERS);
    return mutateLayout(MAIN_CMD.LAYOUT_EDIT, context, (userData) =>
      editFurnitureLayout(userData, request) ? { userData } : null,
    );
  });

  registerMain(MAIN_CMD.LAYOUT_REMOVE, async (context) => {
    const request = parseLayoutRemove(context.params);
    if (!request) return makeMainResponse(MAIN_CMD.LAYOUT_REMOVE, null, RESPONSE_ERROR_OTHERS);
    return mutateLayout(MAIN_CMD.LAYOUT_REMOVE, context, (userData) => {
      const result = removeFurnitureLayout(userData, request);
      return result ? { userData, unchanged: result === "unchanged" } : null;
    });
  });

  for (const cmd of [MAIN_CMD.LAYOUT_BUY, MAIN_CMD.LAYOUT_BUY_NO_DELIVER]) {
    registerMain(cmd, async (context) => mutateLayout(cmd, context, (userData) => {
      const purchase = purchasePlacedFurniture(userData, context.params);
      if (!purchase) return null;
      const data = { buy_uid: purchase.buyUid };
      if (cmd === MAIN_CMD.LAYOUT_BUY) {
        data.deliver_start_time = gameServerTime();
        data.product_time = 180;
      }
      return { data, userData: purchase.userData };
    }));
  }

  // ---- Room Characters ----
  const roomSlotAt = (ud, index) =>
    Array.isArray(ud.room_slots) && Number.isInteger(index) && index >= 0 && index < ud.room_slots.length
      ? ud.room_slots[index]
      : null;
  const costumeId = (value) => {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  };
  const roomArgs = (params) =>
    Array.isArray(params) && params.length === 2
      ? { id: costumeId(params[0]), index: Number(params[1]) }
      : null;
  const defaultCostumes = Object.freeze({
    1: 109001, 2: 108002, 101: 111101, 102: 101102, 3: 108003, 103: 106103,
    4: 101004, 104: 102104, 105: 112105, 107: 109107, 7: 108007,
  });
  const roomResidents = Object.freeze({
    1: { allowed: [1, 2], conditions: { 2: 8 } },
    2: { allowed: [2, 1, 102], conditions: { 1: 1, 102: 2 } },
    3: { allowed: [102, 101, 105], conditions: { 105: 3 } },
    4: { allowed: [1, 2, 101], conditions: { 2: 4, 101: 4 } },
    5: { allowed: [2, 102, 105, 1, 101], conditions: { 105: 5, 1: 6, 101: 7 } },
  });
  const conditionEvents = { 1: 201, 2: 202, 3: 301, 4: 401, 5: 501, 6: 502, 7: 503, 8: 102 };
  const conditionComplete = (ud, conditionId) =>
    (ud.panel_missions ?? []).some(
      (mission) =>
        Number(mission.id) === conditionEvents[conditionId] &&
        Number(mission.clear_date ?? -1) >= 0,
    );
  const roomSettingFor = (ud, slot) => {
    const roomEdit = ud.room_edits?.find((entry) => Number(entry.uid) === Number(slot.room_uid));
    return roomResidents[Number(roomEdit?.room_id ?? slot.room_uid)] ?? null;
  };
  const hasRoomCapacity = (ud, slot, resultingCount) => {
    // room_parameters.conf presets 0–2 grant ten resident slots at every level.
    return roomSettingFor(ud, slot) !== null && resultingCount <= 10;
  };
  const ownsCostume = (ud, id) => ud.costumes?.some((costume) => Number(costume.id) === id);
  const charaIsEligible = (ud, slot, charaId) => {
    const setting = roomSettingFor(ud, slot);
    if (!setting?.allowed.includes(charaId)) return false;
    const conditionId = setting.conditions[charaId];
    return conditionId === undefined || conditionComplete(ud, conditionId);
  };
  const duplicateChara = (ids) => {
    const charas = ids.map((id) => WORK_CHARACTERS[id]);
    return charas.some((chara, index) => chara === undefined || charas.indexOf(chara) !== index);
  };

  const calcRecoverHealth = (costume, now) => {
    const closetTime = Number(costume?.closet_time ?? -1);
    const recoverTime = Number(costume?.recover_health_time ?? 0);
    const recoverValue = Number(costume?.recover_health_value ?? 0);
    if (!costume || closetTime < 0 || recoverTime <= 0 || recoverValue <= 0 || now <= closetTime) {
      return 0;
    }
    const raw = Math.floor((now - closetTime) / recoverTime) * recoverValue;
    const maxHp = maxCostumeHealth(costume.id, costume.level);
    const curHp = Math.trunc(Number(costume.health ?? maxHp));
    const gain = Math.max(0, Math.min(maxHp - curHp, raw));
    if (gain > 0) costume.health = curHp + gain;
    return gain;
  };

  registerMain(MAIN_CMD.ADD_ROOM_CHARA, async ({ store, uid, params, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    let slot, ids;
    if (params && !Array.isArray(params) && typeof params === "object") {
      const index = Number(params.room_index);
      slot = roomSlotAt(ud, index);
      ids = Array.isArray(params.chara_ids)
        ? params.chara_ids.map((id) => defaultCostumes[Number(id)]).filter(Boolean)
        : [];
      const charaIds = Array.isArray(params.chara_ids) ? params.chara_ids.map(Number) : [];
      if (
        !slot || ids.length !== charaIds.length ||
        charaIds.some((charaId) => !charaIsEligible(ud, slot, charaId)) ||
        duplicateChara([...(slot.reside_charas ?? []), ...ids])
      ) {
        return makeMainResponse(MAIN_CMD.ADD_ROOM_CHARA, { recover_health: 0 }, RESPONSE_ERROR_OTHERS);
      }
    } else {
      const args = roomArgs(params);
      slot = roomSlotAt(ud, args?.index);
      ids = args?.id ? [args.id] : [];
    }
    const isAuto = params && !Array.isArray(params) && typeof params === "object";
    const existing = slot?.reside_charas ?? [];
    if (
      !slot || !ids.length ||
      (!isAuto && (!ownsCostume(ud, ids[0]) || duplicateChara([...existing, ...ids]))) ||
      !hasRoomCapacity(ud, slot, existing.length + ids.filter((id) => !existing.includes(id)).length)
    ) {
      return makeMainResponse(MAIN_CMD.ADD_ROOM_CHARA, { recover_health: 0 }, RESPONSE_ERROR_OTHERS);
    }
    const now = gameServerTime();
    let recovered = 0;
    const residents = existing;
    for (const id of ids) {
      if (!residents.includes(id)) residents.push(id);
      ensureCostume(ud, id);
      const costume = ud.costumes.find((item) => Number(item.id) === id);
      recovered += calcRecoverHealth(costume, now);
      costume.closet_time = -1;
    }
    slot.reside_charas = residents;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.ADD_ROOM_CHARA, { recover_health: recovered });
  });

  registerMain(MAIN_CMD.REMOVE_ROOM_CHARA, async ({ store, uid, params, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const args = roomArgs(params);
    const slot = roomSlotAt(ud, args?.index);
    if (!slot || !args?.id || !(slot.reside_charas ?? []).includes(args.id)) {
      return makeMainResponse(MAIN_CMD.REMOVE_ROOM_CHARA, { closet_time: gameServerTime() }, RESPONSE_ERROR_OTHERS);
    }
    const closetTime = gameServerTime();
    slot.reside_charas = slot.reside_charas.filter((id) => id !== args.id);
    const costume = ud.costumes?.find((item) => Number(item.id) === args.id);
    if (costume) costume.closet_time = closetTime;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.REMOVE_ROOM_CHARA, { closet_time: closetTime });
  });

  registerMain(MAIN_CMD.CHANGE_ROOM_CHARA, async ({ store, uid, params, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    if (!Array.isArray(params) || params.length !== 3 || !Array.isArray(params[0]) || !Array.isArray(params[1])) {
      return makeMainResponse(MAIN_CMD.CHANGE_ROOM_CHARA, { closet_time: gameServerTime(), recover_health: "[]" }, RESPONSE_ERROR_OTHERS);
    }
    const removed = params[0].map(costumeId);
    const added = params[1].map(costumeId);
    const index = Number(params[2]);
    const slot = roomSlotAt(ud, index);
    const residents = slot?.reside_charas ?? [];
    const remaining = residents.filter((id) => !removed.includes(id));
    if (!slot || removed.some((id) => !id) || added.some((id) => !id) ||
      new Set(removed).size !== removed.length || new Set(added).size !== added.length ||
      removed.some((id) => !residents.includes(id)) ||
      added.some((id) => residents.includes(id) && !removed.includes(id)) ||
      added.some((id) => !ownsCostume(ud, id)) ||
      duplicateChara([...remaining, ...added]) ||
      !hasRoomCapacity(ud, slot, remaining.length + added.length)) {
      return makeMainResponse(MAIN_CMD.CHANGE_ROOM_CHARA, { closet_time: gameServerTime(), recover_health: "[]" }, RESPONSE_ERROR_OTHERS);
    }
    const closetTime = gameServerTime();
    for (const id of removed) {
      const costume = ud.costumes?.find((item) => Number(item.id) === id);
      if (costume) costume.closet_time = closetTime;
    }
    slot.reside_charas = remaining.concat(added);
    const recoveredList = [];
    for (const id of added) {
      ensureCostume(ud, id);
      const costume = ud.costumes.find((item) => Number(item.id) === id);
      recoveredList.push(calcRecoverHealth(costume, closetTime));
      costume.closet_time = -1;
    }
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.CHANGE_ROOM_CHARA, {
      closet_time: closetTime,
      recover_health: JSON.stringify(recoveredList),
    });
  });
}
