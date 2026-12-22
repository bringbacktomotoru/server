/**
 * Items, Happiness, Panel Missions, Replies, Ad Video, Shop, Rooms, Gacha, IAP, Mail, Motions & Capture handlers.
 */

import { EPOCH_201511, MAIN_CMD, RESPONSE_ERROR_OTHERS } from "../constants.js";
import {
  addGm,
  allocUid,
  ensureCostume,
  gameServerTime,
  loadOrCreateUser,
} from "../domain/userData.js";
import { extractIntParam, makeMainResponse } from "./mainSession.js";
import { registerMain } from "./registry.js";
import { SHOP_SETTINGS } from "../domain/shopCatalog.js";
import { FURNITURE_SETTINGS } from "../domain/furnitureCatalog.js";
import { FURNITURE_PRODUCTION_IDS, maxTapsForProduction } from "../domain/furnitureProduction.js";
import {
  cryptoRandomIndex,
  isOtherDay,
  planLimitGacha,
  planNormalGacha,
  planStepGacha,
} from "../domain/gachaDraw.js";
import {
  MISSION_DEFS,
  PANEL_MISSION_DEFS,
  createPanelMissionEntry,
} from "../domain/panelMissionCatalog.js";
import {
  IAP_PRODUCTS,
  IAP_SHOP_ITEM_TO_ROOM_ID,
  ITEM_SETTINGS,
  MOTION_REWARDS,
  ROOM_SETTINGS,
  unlockRoomInUser,
} from "../domain/roomCatalog.js";
import { maxCostumeHealth } from "../domain/workCatalog.js";

function paramInt(params, key, fallback = -1) {
  const value = Array.isArray(params)
    ? params[0]
    : params && typeof params === "object"
      ? params[key]
      : params;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : fallback;
}

function hasCurrency(ud, currency, price) {
  if (!Number.isSafeInteger(price) || price < 0) return false;
  if (currency === "rm") {
    return Math.trunc(Number(ud.freerm ?? 0)) + Math.trunc(Number(ud.rmoney ?? 0)) >= price;
  }
  if (currency === "gm") {
    return Math.trunc(Number(ud.gmoney ?? 0)) >= price;
  }
  return false;
}

function deductCurrency(ud, currency, price) {
  if (price <= 0) return;
  if (currency === "rm") {
    const free = Math.trunc(Number(ud.freerm ?? 0));
    const paid = Math.trunc(Number(ud.rmoney ?? 0));
    const fromFree = Math.min(free, price);
    ud.freerm = free - fromFree;
    ud.rmoney = paid - (price - fromFree);
  } else if (currency === "gm") {
    addGm(ud, -price);
  }
}

function findOrCreateGachaRecord(ud, gid, version = 1) {
  if (!Array.isArray(ud.gacha_data)) ud.gacha_data = [];
  let record = ud.gacha_data.find((g) => Number(g.id) === gid);
  if (!record) {
    record = {
      gacha_version: version,
      id: gid,
      count: 0,
      limit_count: 0,
      limit_last_time: -1,
      step_last_time: -1,
    };
    ud.gacha_data.push(record);
  }
  return record;
}

function grantGachaRewards(ud, items) {
  const payload = {};
  const activeIdx = Math.trunc(Number(ud.current_room_index ?? 0));
  const slotUid = Math.trunc(Number(ud.room_slots?.[activeIdx]?.room_uid ?? -1));
  const defaultRoomId = slotUid > 0 ? slotUid : (Math.trunc(Number(ud.room_edits?.[0]?.uid ?? 1)) || 1);
  items.forEach(([kind, id, num, , rank], index) => {
    const rewardUid = allocUid(ud);
    let targetId = 0;
    if (kind === 4) {
      ensureCostume(ud, id);
    } else if (kind === 5) {
      if (!Array.isArray(ud.furnitures)) ud.furnitures = [];
      ud.furnitures.push({
        furniture_id: id,
        uid: rewardUid,
        exp: 0,
        level: 1,
        current_view_index: 0,
        product_type: 0,
        room_id: defaultRoomId,
      });
      targetId = defaultRoomId;
    }
    // GameSession.sk.sq:1471-1540 expects 6-element JSON array: [uid, kind, id, num, target_id, rank]
    payload[`reward${index}`] = JSON.stringify([rewardUid, kind, id, num, targetId, rank]);
  });
  payload[`reward${items.length}`] = null;
  return payload;
}

// The original client sends progress deltas as a parallel pair of arrays. For
// the opening board we only accept server-observable progress here: taps are
// counted by COMUNICATION_TAP and furniture placement is checked against the
// saved room layout (rather than trusting a client-supplied number).
function panel101Mission(ud, id) {
  return ud.panel_missions?.find((panel) => panel.id === 101)?.missions?.find((mission) => mission.id === id);
}

function updatePanel101Completion(ud, mission) {
  if (!mission || mission.cleared) return;
  const required = mission.id === 20 ? 100 : mission.id === 30 || mission.id === 40 ? 1 : null;
  if (required !== null && Number(mission.progress ?? 0) >= required) {
    mission.cleared = true;
  }
  const pm = ud.panel_missions?.find((panel) => panel.id === 101);
  if (pm?.missions?.length && pm.missions.every((entry) => entry.cleared)) {
    pm.all_cleared = true;
  }
}

function hasFurniturePlaced(ud, furnitureId) {
  const byUid = new Map((ud.furnitures ?? []).map((furniture) => [Number(furniture.uid), Number(furniture.furniture_id)]));
  return (ud.room_edits ?? []).some((room) =>
    (room.layouts ?? []).some((layout) => Array.isArray(layout) && byUid.get(Number(layout[0])) === furnitureId),
  );
}

function roomTapHappiness(ud) {
  const counts = new Map();
  // The pool-happiness wire payload has no room id. Match the client's
  // current-room behavior using the first persisted room, rather than
  // aggregating furniture from rooms the client is not currently viewing.
  const room = ud.room_edits?.[0];
  const roomId = Number(room?.room_id ?? room?.uid);
  const seenUids = new Set();
  for (const furniture of ud.furnitures ?? []) {
    const furnitureUid = Number(furniture.uid);
    if (
      Number(furniture.room_id ?? furniture.room_idx) !== roomId ||
      !Number.isSafeInteger(furnitureUid) ||
      seenUids.has(furnitureUid)
    ) continue;
    seenUids.add(furnitureUid);
    const furnitureId = Number(furniture.furniture_id);
    if (!Number.isSafeInteger(furnitureId)) continue;
    counts.set(furnitureId, (counts.get(furnitureId) ?? 0) + 1);
  }
  let total = 0; // game_rule.conf: initial_tap_gm = 0
  for (const [furnitureId, amount] of counts) {
    // FurnitureSetting.calcTapGM: base defaults to 5; shipped configuration
    // explicitly overrides it to 0 for furniture 100004. Rates are [1, 1.6,
    // 1.8], with the last rate reused for amounts above three.
    const baseTapGm = furnitureId === 100004 ? 0 : 5;
    total += Math.trunc(baseTapGm * [1, 1.6, 1.8][Math.min(amount, 3) - 1]);
  }
  return total;
}

function utcDayNumber(serverTimeSec) {
  const t = Math.trunc(Number(serverTimeSec));
  if (!Number.isFinite(t) || t <= 0) return -1;
  return Math.floor((t + EPOCH_201511) / 86400);
}

function recomputePanelAllCleared(pm) {
  if (!pm?.missions?.length) return;
  pm.all_cleared = pm.missions.every(
    (entry) => entry.cleared && !MISSION_DEFS[entry.id]?.nextId,
  );
}

export function registerShopSocialHandlers() {
  // ---- Items & Happiness ----
  registerMain(MAIN_CMD.USE_ONCE_ITEM, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const itemId = paramInt(params, "item_id", -1);
    const targetType = paramInt(params, "target_type", -1);
    const targetId = paramInt(params, "target_id", -1);
    const setting = ITEM_SETTINGS[itemId];
    const qty = Math.trunc(Number(ud.items?.[itemId] ?? 0));
    if (!setting || setting.kind === "boost" || qty <= 0 || !setting.targets.includes(targetType)) {
      return makeMainResponse(MAIN_CMD.USE_ONCE_ITEM, null, RESPONSE_ERROR_OTHERS);
    }
    let applied = false;
    if (setting.kind === "shorten") {
      const shortenSec = setting.value * 60;
      if (targetType === 4) {
        const c = (ud.costumes ?? []).find((item) => Number(item.id) === targetId);
        if (c?.work_data) {
          c.work_data.start_time = Math.trunc(Number(c.work_data.start_time ?? 0)) - shortenSec;
          applied = true;
        }
      } else if (targetType === 5) {
        const f = (ud.furnitures ?? []).find((item) => Number(item.uid) === targetId);
        if (f?.product) {
          f.product.start_time = Math.trunc(Number(f.product.start_time ?? 0)) - shortenSec;
          applied = true;
        }
      }
    } else if (targetType === 11) {
      const c = (ud.costumes ?? []).find((item) => Number(item.id) === targetId);
      if (c) {
        c.exp = Math.trunc(Number(c.exp ?? 0)) + setting.value;
        applied = true;
      }
    } else if (targetType === 12) {
      const f = (ud.furnitures ?? []).find((item) => Number(item.uid) === targetId);
      if (f) {
        f.exp = Math.trunc(Number(f.exp ?? 0)) + setting.value;
        applied = true;
      }
    } else if (targetType === 13) {
      const r = (ud.room_edits ?? []).find((item) => Number(item.uid) === targetId);
      if (r) {
        r.exp = Math.trunc(Number(r.exp ?? 0)) + setting.value;
        applied = true;
      }
    } else if (targetType === 10) {
      const c = (ud.costumes ?? []).find((item) => Number(item.id) === targetId);
      if (c) {
        const maxHp = maxCostumeHealth(c.id, c.level);
        c.health = Math.min(maxHp, Math.trunc(Number(c.health ?? 0)) + setting.value);
        applied = true;
      }
    }
    if (!applied) {
      return makeMainResponse(MAIN_CMD.USE_ONCE_ITEM, null, RESPONSE_ERROR_OTHERS);
    }
    if (qty <= 1) delete ud.items[itemId];
    else ud.items[itemId] = qty - 1;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.USE_ONCE_ITEM);
  });

  registerMain(MAIN_CMD.USE_BOOST_ITEM, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const itemId = paramInt(params, "item_id", -1);
    const setting = ITEM_SETTINGS[itemId];
    const qty = Math.trunc(Number(ud.items?.[itemId] ?? 0));
    if (!setting || setting.kind !== "boost" || qty <= 0) {
      return makeMainResponse(MAIN_CMD.USE_BOOST_ITEM, null, RESPONSE_ERROR_OTHERS);
    }
    if (qty <= 1) delete ud.items[itemId];
    else ud.items[itemId] = qty - 1;
    if (!Array.isArray(ud.item_boosts)) ud.item_boosts = [null, null];
    ud.item_boosts[setting.slot] = {
      id: itemId,
      type: setting.type,
      value: setting.value,
      start_time: setting.type === "period" ? gameServerTime() : -1,
      used_count: 0,
    };
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.USE_BOOST_ITEM);
  });

  registerMain(MAIN_CMD.COMUNICATION_TAP, async ({ store, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    addGm(ud, 20);
    const taps = panel101Mission(ud, 20);
    if (taps && !taps.cleared) {
      taps.progress = Math.min(100, Math.max(0, Number(taps.progress ?? 0)) + 1);
      updatePanel101Completion(ud, taps);
    }
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.COMUNICATION_TAP, {
      add_gm: 20,
      bonus_hapiness: 0,
      bonus_recover_time: -1,
    });
  });

  registerMain(MAIN_CMD.ADD_POOL_HAPINESS, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    // GameSession.sendPoolHapiness sends parallel furniture_uids/tap_nums arrays:
    //  - uid === -1: furniture attract taps, paying max(1, floor(tap_hapiness / 10)) GM/tap
    //  - uid > 0:    heart balloon taps on a producer furniture, paying tap_hapiness GM/tap,
    //                capped by sum(ProductionSetting.tap_nums) for its production_id (default 30).
    const furnitureUids = Array.isArray(params?.furniture_uids) ? params.furniture_uids : [];
    const tapNums = Array.isArray(params?.tap_nums) ? params.tap_nums : [];
    const limit = Math.min(furnitureUids.length, tapNums.length, 50);
    if (limit > 0) {
      const tapHappiness = roomTapHappiness(ud);
      const attractGmPerTap = Math.max(1, Math.trunc(tapHappiness / 10));
      const furnitureByUid = new Map(
        (ud.furnitures ?? []).map((f) => [Number(f.uid), f]),
      );
      const remainingCapByUid = new Map();
      let payout = 0;
      for (let i = 0; i < limit; i++) {
        const rawUid = Number(furnitureUids[i]);
        const taps = Number(tapNums[i]);
        if (!Number.isSafeInteger(rawUid) || !Number.isSafeInteger(taps) || taps <= 0) continue;
        if (rawUid === -1) {
          payout += taps * attractGmPerTap;
        } else if (rawUid > 0) {
          const furniture = furnitureByUid.get(rawUid);
          if (!furniture) continue;
          let cap = remainingCapByUid.get(rawUid);
          if (cap === undefined) {
            const prodId =
              furniture.product?.id ?? FURNITURE_PRODUCTION_IDS.get(Number(furniture.furniture_id));
            cap = maxTapsForProduction(prodId, 30);
          }
          const appliedTaps = Math.min(taps, cap);
          remainingCapByUid.set(rawUid, cap - appliedTaps);
          payout += appliedTaps * tapHappiness;
        }
      }
      const balance = Number(ud.gmoney);
      const roomBalance = Number(ud.room_edits?.[0]?.gmoney);
      if (
        payout > 0 &&
        Number.isSafeInteger(payout) &&
        Number.isSafeInteger(balance) &&
        balance >= 0 &&
        Number.isSafeInteger(balance + payout) &&
        (!ud.room_edits?.length ||
          (Number.isSafeInteger(roomBalance) && roomBalance >= 0 && Number.isSafeInteger(roomBalance + payout)))
      ) {
        addGm(ud, payout);
        await store.savePlayer(uid, ud);
      }
    }
    return makeMainResponse(MAIN_CMD.ADD_POOL_HAPINESS);
  });

  // ---- Panel Missions & Dialog ----
  registerMain(MAIN_CMD.PANELMISSION_SELECT, async ({ store, params, uid, config }) => {
    const pmid = extractIntParam(params, "panel_mission_id", -1);
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const pm = ud.panel_missions?.find((entry) => entry.id === pmid);
    if (pm && !pm.received_reward) {
      const panelRoomId = PANEL_MISSION_DEFS[pmid]?.roomId ?? 1;
      for (const room of ud.room_edits ?? []) {
        if (Number(room.room_id ?? room.uid) === panelRoomId) {
          room.panel_mission_id = pmid;
        }
      }
      await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.PANELMISSION_SELECT);
  });
  registerMain(MAIN_CMD.PANELMISSION_SEND_PROGRESS, async ({ store, params, uid, config }) => {
    const ids = params?.mission_ids;
    const progresses = params?.progresses;
    if (Array.isArray(ids) && Array.isArray(progresses)) {
      const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
      let changed = false;
      for (let i = 0; i < Math.min(ids.length, progresses.length, 50); i++) {
        const id = Math.trunc(Number(ids[i]));
        const rawProgress = Math.trunc(Number(progresses[i]));
        const mission101 = panel101Mission(ud, id);
        if (mission101) {
          if (mission101.cleared) continue;
          // Client progress is not authoritative on opening board 101.
          const targetFurniture = id === 30 ? 8407 : id === 40 ? 8402 : null;
          if (targetFurniture !== null && hasFurniturePlaced(ud, targetFurniture)) {
            mission101.progress = 1;
            updatePanel101Completion(ud, mission101);
            changed = true;
          }
          continue;
        }
        const pm = (ud.panel_missions ?? []).find(
          (panel) => panel.id !== 101 && !panel.received_reward && panel.missions?.some((m) => m.id === id),
        );
        const mission = pm?.missions?.find((m) => m.id === id);
        const def = MISSION_DEFS[id];
        if (!mission || mission.cleared || !def || !Number.isFinite(rawProgress) || rawProgress < 0) {
          continue;
        }
        const nextProgress = Math.min(def.value, Math.max(Number(mission.progress ?? 0), rawProgress));
        if (nextProgress > Number(mission.progress ?? 0) || (!mission.cleared && nextProgress >= def.value)) {
          mission.progress = nextProgress;
          if (nextProgress >= def.value) mission.cleared = true;
          recomputePanelAllCleared(pm);
          changed = true;
        }
      }
      if (changed) await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.PANELMISSION_SEND_PROGRESS);
  });
  registerMain(MAIN_CMD.PANELMISSION_SETPIECE, async ({ store, params, uid, config }) => {
    const pmid = extractIntParam(params, "panel_mission_id", -1);
    const ids = Array.isArray(params?.mission_ids) ? params.mission_ids.map((x) => Math.trunc(Number(x))) : [];
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const pm = ud.panel_missions?.find((entry) => entry.id === pmid);
    let changed = false;
    if (pm?.missions) {
      if (!Array.isArray(pm.prev_mid_list)) pm.prev_mid_list = [];
      for (let i = 0; i < pm.missions.length; i++) {
        const m = pm.missions[i];
        if (!ids.includes(m.id)) continue;
        if (pmid === 101) {
          if (m.cleared && !m.set_piece) {
            m.set_piece = true;
            changed = true;
          }
          continue;
        }
        const def = MISSION_DEFS[m.id];
        if (def?.nextId) {
          pm.prev_mid_list.push(m.id);
          pm.missions[i] = {
            id: def.nextId,
            progress: 0,
            cleared: false,
            set_piece: false,
          };
          recomputePanelAllCleared(pm);
          changed = true;
        } else if (!m.set_piece) {
          m.progress = Math.max(Number(m.progress ?? 0), def?.value ?? 1);
          m.cleared = true;
          m.set_piece = true;
          recomputePanelAllCleared(pm);
          changed = true;
        }
      }
    }
    if (changed) await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.PANELMISSION_SETPIECE);
  });
  registerMain(MAIN_CMD.PANELMISSION_SHOWEDEVENT, async ({ store, params, uid, config }) => {
    const pmid = extractIntParam(params, "panel_mission_id", -1);
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const pm = ud.panel_missions?.find((entry) => entry.id === pmid);
    if (pm?.all_cleared && pm.clear_date < 0) {
      pm.clear_date = gameServerTime();
      await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.PANELMISSION_SHOWEDEVENT, { clear_date: pm?.clear_date ?? -1 });
  });
  registerMain(MAIN_CMD.PANELMISSION_RECEIVE_REWARD, async ({ store, params, uid, config }) => {
    const pmid = extractIntParam(params, "panel_mission_id", -1);
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const pm = ud.panel_missions?.find((entry) => entry.id === pmid);
    if (!pm?.all_cleared) {
      return makeMainResponse(MAIN_CMD.PANELMISSION_RECEIVE_REWARD, null, RESPONSE_ERROR_OTHERS);
    }
    const panelDef = PANEL_MISSION_DEFS[pmid];
    const unlockedPanelId = panelDef?.nextPanelId ?? -1;
    if (pm.received_reward) {
      const replayPayload =
        unlockedPanelId > 0
          ? { new_panel_mission_ids: "[]", set_panel_mission_id: unlockedPanelId }
          : {};
      return makeMainResponse(MAIN_CMD.PANELMISSION_RECEIVE_REWARD, replayPayload);
    }
    pm.received_reward = true;
    if (pm.clear_date < 0) pm.clear_date = gameServerTime();
    const newPanelIds = [];
    if (unlockedPanelId > 0) {
      if (!ud.panel_missions.some((entry) => entry.id === unlockedPanelId)) {
        const nextEntry = createPanelMissionEntry(unlockedPanelId);
        if (nextEntry) {
          ud.panel_missions.push(nextEntry);
          newPanelIds.push(unlockedPanelId);
        }
      }
      const targetRoomId = PANEL_MISSION_DEFS[unlockedPanelId]?.roomId ?? panelDef?.roomId ?? 1;
      for (const room of ud.room_edits ?? []) {
        if (Number(room.room_id ?? room.uid) === targetRoomId) {
          room.panel_mission_id = unlockedPanelId;
        }
      }
    }
    await store.savePlayer(uid, ud);
    const responsePayload =
      unlockedPanelId > 0
        ? {
            new_panel_mission_ids: JSON.stringify(newPanelIds),
            set_panel_mission_id: unlockedPanelId,
          }
        : {};
    return makeMainResponse(MAIN_CMD.PANELMISSION_RECEIVE_REWARD, responsePayload);
  });

  registerMain(MAIN_CMD.SELECT_REPLYKEY, async ({ store, params, uid, config }) => {
    const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
    const isSafeKey = (k) => k.length > 0 && k.length <= 128 && !FORBIDDEN_KEYS.has(k);

    if (params && typeof params === "object" && !Array.isArray(params)) {
      const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
      if (!ud.reply_records || typeof ud.reply_records !== "object") ud.reply_records = {};
      let changed = false;
      const existingCount = () => Object.keys(ud.reply_records).length;

      if (Array.isArray(params.keys) && Array.isArray(params.values)) {
        const len = Math.min(params.keys.length, params.values.length, 20);
        for (let i = 0; i < len; i++) {
          const k = String(params.keys[i]);
          if (!isSafeKey(k)) continue;
          if (!(k in ud.reply_records) && existingCount() >= 500) break;
          ud.reply_records[k] = String(params.values[i]).slice(0, 256);
          changed = true;
        }
      } else if ("key" in params) {
        const k = String(params.key);
        if (isSafeKey(k) && (k in ud.reply_records || existingCount() < 500)) {
          ud.reply_records[k] = String(params.val ?? "").slice(0, 256);
          changed = true;
        }
      }
      if (changed) {
        await store.savePlayer(uid, ud);
      }
    }
    return makeMainResponse(MAIN_CMD.SELECT_REPLYKEY);
  });

  registerMain(MAIN_CMD.RECIEVE_AD_VIDEO_REWARD, async ({ store, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const now = gameServerTime();
    const lastDay = utcDayNumber(ud.last_ad_video_watch_time ?? 0);
    const currentDay = utcDayNumber(now);
    const currentCount =
      lastDay === currentDay ? Math.max(0, Math.trunc(Number(ud.ad_video_watch_count ?? 0))) : 0;
    if (currentCount >= 5) {
      return makeMainResponse(MAIN_CMD.RECIEVE_AD_VIDEO_REWARD, null, RESPONSE_ERROR_OTHERS);
    }
    ud.last_ad_video_watch_time = now;
    ud.ad_video_watch_count = currentCount + 1;
    ud.freerm = Math.trunc(Number(ud.freerm ?? 0)) + 100;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.RECIEVE_AD_VIDEO_REWARD, { last_time: now });
  });

  // ---- Shop, Rooms & Gacha ----
  registerMain(MAIN_CMD.SELL_FURNITURE, async ({ store, params, uid, config }) => {
    const targetUid = paramInt(params, "uid");
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const item = (ud.furnitures ?? []).find((f) => Number(f.uid) === targetUid);
    const furnitureSetting = item && FURNITURE_SETTINGS[String(item.furniture_id)];
    if (!item || !furnitureSetting?.sell_enable) {
      return makeMainResponse(MAIN_CMD.SELL_FURNITURE, null, RESPONSE_ERROR_OTHERS);
    }
    ud.furnitures = ud.furnitures.filter((f) => Number(f.uid) !== targetUid);
    addGm(ud, furnitureSetting.sell_price);
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.SELL_FURNITURE);
  });

  registerMain(MAIN_CMD.SELL_ROOM, async ({ store, params, uid, config }) => {
    const targetUid = paramInt(params, "uid", paramInt(params, "room_uid", -1));
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const roomEdit = (ud.room_edits ?? []).find((r) => Number(r.uid) === targetUid);
    const roomSetting = roomEdit && ROOM_SETTINGS[Number(roomEdit.room_id)];
    if (!roomEdit || !roomSetting?.sell_enable) {
      return makeMainResponse(MAIN_CMD.SELL_ROOM, null, RESPONSE_ERROR_OTHERS);
    }
    ud.room_edits = ud.room_edits.filter((r) => Number(r.uid) !== targetUid);
    for (const slot of ud.room_slots ?? []) {
      if (Number(slot.room_uid) === targetUid) slot.room_uid = -1;
    }
    addGm(ud, roomSetting.sell_price);
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.SELL_ROOM);
  });

  registerMain(MAIN_CMD.SHOP_BUY, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const shopId = paramInt(params, "shop_id");
    const setting = SHOP_SETTINGS[shopId];
    const reject = () =>
      makeMainResponse(MAIN_CMD.SHOP_BUY, { reward0: null, reward1: null }, RESPONSE_ERROR_OTHERS);
    if (!setting) return reject();
    const price = Number(setting.price ?? 0);
    const currency = setting.price_type === 2 ? "rm" : "gm";
    if (!Number.isSafeInteger(price) || price < 0 || !hasCurrency(ud, currency, price)) return reject();
    if (setting.limit >= 0 && Number(ud.purchase_records?.[shopId] ?? 0) >= setting.limit) return reject();
    if (setting.type === 2 && (ud.costumes ?? []).some((c) => Number(c.id) === setting.item_id)) return reject();
    // Map SHOP_ITEM_TYPE_* (1=furniture, 2=costume, 5=item, 6=motion) to ITEM_TYPE_* (5, 4, 8, 9).
    const itemType = ({ 1: 5, 2: 4, 5: 8, 6: 9 })[setting.type];
    if (!itemType) return reject();
    const character = setting.type === 6
      ? (ud.characters ?? []).find((c) => Number(c.id) === Number(setting.target_id))
      : null;
    if (setting.type === 6 && (!character || !Array.isArray(character.motions))) return reject();
    deductCurrency(ud, currency, price);
    const rewardUid = allocUid(ud);
    let rewardTargetId = setting.target_id ?? 0;
    if (setting.type === 1) {
      if (!Array.isArray(ud.furnitures)) ud.furnitures = [];
      const roomIdx = extractIntParam(params, "room_index", -1);
      const slotUid = roomIdx >= 0 && Array.isArray(ud.room_slots)
        ? Math.trunc(Number(ud.room_slots[roomIdx]?.room_uid ?? -1))
        : -1;
      const fallbackRoomUid = Math.trunc(Number(ud.room_edits?.[0]?.uid ?? 1)) || 1;
      const targetRoomUid = Number(setting.room_id) > 0
        ? Math.trunc(Number(setting.room_id))
        : (slotUid > 0 ? slotUid : fallbackRoomUid);
      ud.furnitures.push({
        furniture_id: setting.item_id,
        uid: rewardUid,
        exp: 0,
        level: 1,
        current_view_index: 0,
        product_type: 0,
        room_id: targetRoomUid,
      });
      rewardTargetId = targetRoomUid;
    } else if (setting.type === 2) ensureCostume(ud, setting.item_id);
    else if (setting.type === 5) ud.items = { ...(ud.items ?? {}), [setting.item_id]: Number(ud.items?.[setting.item_id] ?? 0) + Number(setting.amount ?? 1) };
    else if (setting.type === 6 && !character.motions.includes(setting.item_id)) character.motions.push(setting.item_id);
    if (!ud.purchase_records || typeof ud.purchase_records !== "object") ud.purchase_records = {};
    ud.purchase_records[String(shopId)] = Number(ud.purchase_records[String(shopId)] ?? 0) + 1;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.SHOP_BUY, {
      reward0: JSON.stringify([rewardUid, itemType, setting.item_id, setting.amount ?? 1, rewardTargetId, 1]),
      reward1: null,
    });
  });

  registerMain(MAIN_CMD.UNLOCK_ROOM, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const shopId = paramInt(params, "shop_id", paramInt(params, "id", -1));
    const setting = SHOP_SETTINGS[shopId];
    const reject = () =>
      makeMainResponse(
        MAIN_CMD.UNLOCK_ROOM,
        {
          room_ids: "[]",
          furniture_layouts: "[]",
          new_panel_mission_ids: "[]",
          set_panel_mission_id: -1,
        },
        RESPONSE_ERROR_OTHERS,
      );
    if (!setting || setting.type !== 3) return reject();
    const roomId = IAP_SHOP_ITEM_TO_ROOM_ID[setting.item_id] ?? setting.item_id;
    const price = Number(setting.price ?? 0);
    const currency = setting.price_type === 2 ? "rm" : "gm";
    if (!Number.isSafeInteger(price) || price < 0 || !hasCurrency(ud, currency, price)) {
      return reject();
    }
    if (setting.limit >= 0 && Number(ud.purchase_records?.[shopId] ?? 0) >= setting.limit) {
      return reject();
    }
    const unlocked = unlockRoomInUser(ud, roomId);
    if (!unlocked) return reject();
    deductCurrency(ud, currency, price);
    if (!ud.purchase_records || typeof ud.purchase_records !== "object") ud.purchase_records = {};
    ud.purchase_records[String(shopId)] = Number(ud.purchase_records[String(shopId)] ?? 0) + 1;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.UNLOCK_ROOM, {
      room_ids: JSON.stringify([unlocked.roomId]),
      furniture_layouts: JSON.stringify(unlocked.wireLayouts),
      new_panel_mission_ids: JSON.stringify(unlocked.newPanelIds),
      set_panel_mission_id: unlocked.firstPanelId,
    });
  });

  registerMain(MAIN_CMD.EXECUTE_GACHA, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const normalized = Array.isArray(params)
      ? params
      : params && typeof params === "object"
        ? [Number(params.gid ?? params.id), Number(params.idx ?? params.index)]
        : null;
    const plan = planNormalGacha(normalized, cryptoRandomIndex);
    if (!plan || !hasCurrency(ud, plan.currency, plan.price)) {
      return makeMainResponse(MAIN_CMD.EXECUTE_GACHA, { reward0: null }, RESPONSE_ERROR_OTHERS);
    }
    deductCurrency(ud, plan.currency, plan.price);
    const rewards = grantGachaRewards(ud, plan.items);
    const record = findOrCreateGachaRecord(ud, normalized[0], 1);
    if (record.gacha_version !== 1) {
      record.gacha_version = 1;
      record.count = 0;
      record.limit_count = 0;
    }
    record.count = Math.trunc(Number(record.count ?? 0)) + 1;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.EXECUTE_GACHA, rewards);
  });

  registerMain(MAIN_CMD.EXECUTE_LIMIT_GACHA, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const gid = paramInt(params, "gid", paramInt(params, "id", -1));
    const now = gameServerTime();
    const existing = (ud.gacha_data ?? []).find((g) => Number(g.id) === gid) ?? null;
    const plan = planLimitGacha(gid, existing, now, cryptoRandomIndex);
    if (!plan || !hasCurrency(ud, plan.currency, plan.price)) {
      return makeMainResponse(
        MAIN_CMD.EXECUTE_LIMIT_GACHA,
        { st: 0, reward0: null },
        RESPONSE_ERROR_OTHERS,
      );
    }
    deductCurrency(ud, plan.currency, plan.price);
    const rewards = grantGachaRewards(ud, plan.items);
    const record = findOrCreateGachaRecord(ud, gid, plan.version);
    if (record.gacha_version !== plan.version) {
      record.gacha_version = plan.version;
      record.count = 0;
      record.limit_count = 0;
    } else if (plan.daily && isOtherDay(Number(record.limit_last_time ?? -1), now)) {
      record.limit_count = 0;
    }
    record.limit_count = Math.trunc(Number(record.limit_count ?? 0)) + 1;
    record.limit_last_time = now;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.EXECUTE_LIMIT_GACHA, {
      st: now,
      ...rewards,
    });
  });

  registerMain(MAIN_CMD.EXECUTE_STEP_GACHA, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const gid = paramInt(params, "gid", paramInt(params, "id", -1));
    const now = gameServerTime();
    const existing = (ud.gacha_data ?? []).find((g) => Number(g.id) === gid) ?? null;
    const plan = planStepGacha(gid, existing, now, cryptoRandomIndex);
    if (!plan || !hasCurrency(ud, plan.currency, plan.price)) {
      return makeMainResponse(
        MAIN_CMD.EXECUTE_STEP_GACHA,
        { st: 0, reward0: null },
        RESPONSE_ERROR_OTHERS,
      );
    }
    deductCurrency(ud, plan.currency, plan.price);
    const rewards = grantGachaRewards(ud, plan.items);
    const record = findOrCreateGachaRecord(ud, gid, plan.version);
    record.gacha_version = plan.version;
    record.count = plan.stepCount + 1;
    record.step_last_time = now;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.EXECUTE_STEP_GACHA, {
      st: now,
      ...rewards,
    });
  });

  registerMain(MAIN_CMD.ROOM_BUY, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const shopId = paramInt(params, "shop_id", -1);
    const num = Math.trunc(Number(params?.num ?? 1));
    const setting = SHOP_SETTINGS[shopId];
    if (!setting || setting.type !== 3 || !Number.isInteger(num) || num < 1 || num > 10) {
      return makeMainResponse(MAIN_CMD.ROOM_BUY, { room_uids: [] }, RESPONSE_ERROR_OTHERS);
    }
    const price = Number(setting.price ?? 0);
    const currency = setting.price_type === 2 ? "rm" : "gm";
    const totalPrice = price * num;
    const alreadyBought = Number(ud.purchase_records?.[shopId] ?? 0);
    if (
      !Number.isSafeInteger(totalPrice) ||
      totalPrice < 0 ||
      !hasCurrency(ud, currency, totalPrice) ||
      (setting.limit >= 0 && alreadyBought + num > setting.limit)
    ) {
      return makeMainResponse(MAIN_CMD.ROOM_BUY, { room_uids: [] }, RESPONSE_ERROR_OTHERS);
    }
    const roomId = IAP_SHOP_ITEM_TO_ROOM_ID[setting.item_id] ?? setting.item_id;
    const unlocked = unlockRoomInUser(ud, roomId);
    if (!unlocked) {
      return makeMainResponse(MAIN_CMD.ROOM_BUY, { room_uids: [] }, RESPONSE_ERROR_OTHERS);
    }
    deductCurrency(ud, currency, totalPrice);
    if (!ud.purchase_records || typeof ud.purchase_records !== "object") ud.purchase_records = {};
    ud.purchase_records[String(shopId)] = alreadyBought + num;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.ROOM_BUY, { room_uids: [unlocked.roomId] });
  });

  registerMain(MAIN_CMD.ROOM_UNLOCK_SLOT, async ({ store, params, uid, config }) => {
    let slotIds = [];
    if (params && typeof params === "object" && !Array.isArray(params)) {
      if (Array.isArray(params.room_slot_ids)) {
        slotIds = params.room_slot_ids.map((x) => Math.trunc(Number(x))).filter(Number.isFinite);
      } else if ("slot_id" in params) {
        const n = Math.trunc(Number(params.slot_id));
        if (Number.isFinite(n)) slotIds = [n];
      }
    }
    if (slotIds.length > 0) {
      const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
      if (!Array.isArray(ud.unlocked_slot_ids)) ud.unlocked_slot_ids = [];
      if (!Array.isArray(ud.room_slots)) ud.room_slots = [];
      let changed = false;
      for (const sid of slotIds.slice(0, 50)) {
        if (ud.unlocked_slot_ids.length >= 200) break;
        if (!ud.unlocked_slot_ids.includes(sid)) {
          ud.unlocked_slot_ids.push(sid);
          if (ud.room_slots.length < ud.unlocked_slot_ids.length) {
            ud.room_slots.push({ room_uid: -1, reside_charas: [] });
          }
          changed = true;
        }
      }
      if (changed) await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.ROOM_UNLOCK_SLOT);
  });

  registerMain(MAIN_CMD.ROOM_SLOT_EDIT, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const slotIdx = extractIntParam(params, "slot_idx", -1);
    const roomUid = extractIntParam(params, "room_uid", -1);
    if (
      !Array.isArray(ud.room_slots) ||
      slotIdx < 0 ||
      slotIdx >= ud.room_slots.length ||
      (roomUid !== -1 && !(ud.room_edits ?? []).some((r) => Number(r.uid) === roomUid))
    ) {
      return makeMainResponse(MAIN_CMD.ROOM_SLOT_EDIT, null, RESPONSE_ERROR_OTHERS);
    }
    ud.room_slots[slotIdx].room_uid = roomUid;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.ROOM_SLOT_EDIT);
  });

  registerMain(MAIN_CMD.ROOM_SLOT_SELECT, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const roomIndex = extractIntParam(params, "room_index", -1);
    if (!Array.isArray(ud.room_slots) || roomIndex < 0 || roomIndex >= ud.room_slots.length) {
      return makeMainResponse(MAIN_CMD.ROOM_SLOT_SELECT, null, RESPONSE_ERROR_OTHERS);
    }
    ud.current_room_index = roomIndex;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.ROOM_SLOT_SELECT);
  });

  // ---- In-App Purchase (Offline Bypass) ----
  function extractProductIdsFromIapParams(params) {
    const ids = [];
    const inspect = (val) => {
      if (typeof val === "string") {
        const trimmed = val.trim();
        if (!trimmed) return;
        if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
          try {
            inspect(JSON.parse(trimmed));
            return;
          } catch {
            // Fall through to treating string as productId
          }
        }
        ids.push(trimmed);
      } else if (Array.isArray(val)) {
        for (const item of val) inspect(item);
      } else if (val && typeof val === "object") {
        const candidate = val.productId ?? val.product_id ?? val.itemid ?? val.item_id;
        if (candidate !== undefined) inspect(candidate);
        else if (val.receipt !== undefined) inspect(val.receipt);
      }
    };
    inspect(params);
    return [...new Set(ids)];
  }

  registerMain(MAIN_CMD.CHARGE_RM, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const productIds = extractProductIdsFromIapParams(params);
    const productId = productIds[0] || "com.cyberstep.cssp.rm1";
    const info = IAP_PRODUCTS[productId] ?? { add_rm: 100, bonus_rm: 0, room_id: -1 };
    const totalRm = Math.trunc(Number(info.add_rm ?? 0)) + Math.trunc(Number(info.bonus_rm ?? 0));
    let addRoom = -1;
    let extra = {};
    if (info.room_id > 0) {
      const unlocked = unlockRoomInUser(ud, info.room_id);
      if (unlocked) {
        addRoom = unlocked.roomId;
        extra = {
          furniture_layouts: JSON.stringify(unlocked.wireLayouts),
          new_panel_mission_ids: JSON.stringify(unlocked.newPanelIds),
          set_panel_mission_id: unlocked.firstPanelId,
        };
      }
    }
    if (totalRm > 0) {
      ud.freerm = Math.trunc(Number(ud.freerm ?? 100)) + totalRm;
    }
    if (addRoom > 0 || totalRm > 0) {
      await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.CHARGE_RM, {
      add_room: addRoom,
      add_rm: info.add_rm ?? 100,
      bonus_rm: info.bonus_rm ?? 0,
      productIds: productId,
      ...extra,
    });
  });

  registerMain(MAIN_CMD.RESTORE_RM, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const productIds = extractProductIdsFromIapParams(params);
    const restoredProducts = [];
    const unlockedRoomIds = [];
    const wireLayouts = [];
    const newPanelIds = [];
    for (const pid of productIds) {
      const info = IAP_PRODUCTS[pid];
      if (!info || info.room_id <= 0) continue;
      const unlocked = unlockRoomInUser(ud, info.room_id);
      restoredProducts.push(pid);
      if (unlocked) {
        unlockedRoomIds.push(unlocked.roomId);
        wireLayouts.push(...unlocked.wireLayouts);
        newPanelIds.push(...unlocked.newPanelIds);
      }
    }
    if (unlockedRoomIds.length > 0) await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.RESTORE_RM, {
      add_rm: 0,
      bonus_rm: 0,
      productIds: restoredProducts.join(","),
      room_ids: unlockedRoomIds.length > 0 ? JSON.stringify(unlockedRoomIds) : null,
      ...(unlockedRoomIds.length > 0
        ? {
            furniture_layouts: JSON.stringify(wireLayouts),
            new_panel_mission_ids: JSON.stringify(newPanelIds),
            set_panel_mission_ids: JSON.stringify(newPanelIds),
          }
        : {}),
    });
  });

  // ---- Mail ----
  const MAIL_KIND_FREERM = 2;
  const MAIL_KIND_GM = 3;
  const MAIL_KIND_COSTUME = 4;
  const MAIL_KIND_FURNITURE = 5;
  const MAIL_KIND_ITEM = 8;
  const MAIL_KIND_MOTION = 9;
  const MAIL_KIND_HEALTH = 10;
  const MAIL_KIND_COSTUME_EXP = 11;
  const MAIL_KIND_FURNITURE_EXP = 12;

  const getMailId = (params) => {
    const raw = params && typeof params === "object" && !Array.isArray(params)
      ? (params.mail_id ?? params.id)
      : params;
    if (raw === null || raw === undefined || raw === "") return -1;
    const id = Number(raw);
    return Number.isFinite(id) ? Math.trunc(id) : -1;
  };
  const getMails = (ud) => {
    if (!Array.isArray(ud.mails)) ud.mails = [];
    return ud.mails;
  };
  const findMail = (mails, id) =>
    mails.find((mail) => Math.trunc(Number(mail?.mail_id ?? mail?.id ?? -1)) === id);
  const hasMailItem = (mail) => Boolean(mail?.has_item ?? true) && Number(mail?.item_amount ?? 0) > 0;
  const mailReward = (mail, index, defaultRoomUid = 1) => {
    const kind = Math.trunc(Number(mail.item_kind ?? 0));
    const rawTarget = Math.trunc(Number(mail.item_target_id ?? 0));
    const targetId = kind === MAIL_KIND_FURNITURE && rawTarget <= 0 ? defaultRoomUid : rawTarget;
    const reward = [
      kind === MAIL_KIND_FURNITURE
        ? Math.trunc(Number(mail._furniture_reward_uid ?? 0))
        : Math.trunc(Number(mail.mail_id ?? mail.id ?? 0)),
      kind,
      Math.trunc(Number(mail.item_id ?? 0)),
      Math.trunc(Number(mail.item_amount ?? 0)),
      targetId,
    ];
    if (index !== undefined) reward.push(index);
    return JSON.stringify(reward);
  };
  const canReplayMail = (mail, now) => {
    const claimedAt = mail?.claimed_at;
    if (typeof claimedAt !== "number" || !Number.isFinite(claimedAt)) return false;
    if (Number(mail?.item_amount ?? 0) <= 0) return false;
    if (!(claimedAt > 0 && now >= claimedAt && now - claimedAt < 600)) return false;
    return Number(mail?.item_kind ?? 0) !== MAIL_KIND_FURNITURE || Number(mail?._furniture_reward_uid ?? -1) >= 0;
  };
  const mailListForWire = (mails) =>
    mails.map((mail) => {
      if (!mail || typeof mail !== "object") return mail;
      const clean = { ...mail };
      delete clean.claimed_at;
      delete clean._furniture_reward_uid;
      return clean;
    });
  const defaultMailRoomUid = (ud) => {
    const activeIdx = Math.trunc(Number(ud?.current_room_index ?? 0));
    const slotUid = Math.trunc(Number(ud?.room_slots?.[activeIdx]?.room_uid ?? -1));
    return slotUid > 0 ? slotUid : (Math.trunc(Number(ud?.room_edits?.[0]?.uid ?? 1)) || 1);
  };
  const applyMailReward = (ud, mail) => {
    const kind = Math.trunc(Number(mail.item_kind ?? 0));
    const id = Math.trunc(Number(mail.item_id ?? 0));
    const amount = Math.trunc(Number(mail.item_amount ?? 0));
    const targetId = Math.trunc(Number(mail.item_target_id ?? 0));
    switch (kind) {
      case MAIL_KIND_GM:
        addGm(ud, amount);
        break;
      case MAIL_KIND_FREERM:
        ud.freerm = Math.trunc(Number(ud.freerm ?? 100)) + amount;
        break;
      case MAIL_KIND_ITEM: {
        if (!ud.items || typeof ud.items !== "object") ud.items = {};
        const key = String(id);
        ud.items[key] = Math.trunc(Number(ud.items[key] ?? 0)) + amount;
        break;
      }
      case MAIL_KIND_COSTUME:
        ensureCostume(ud, id);
        break;
      case MAIL_KIND_FURNITURE: {
        if (!Array.isArray(ud.furnitures)) ud.furnitures = [];
        const rewardUid = Math.trunc(Number(mail._furniture_reward_uid ?? -1));
        if (rewardUid < 0) break;
        ud.furnitures.push({
          furniture_id: id,
          uid: rewardUid,
          exp: 0,
          level: 1,
          current_view_index: 0,
          product_type: 0,
          room_id: targetId > 0 ? targetId : defaultMailRoomUid(ud),
        });
        break;
      }
      case MAIL_KIND_MOTION: {
        const ch = (ud.characters ?? []).find((c) => Number(c.id) === targetId);
        if (ch) {
          if (!Array.isArray(ch.motions)) ch.motions = [];
          if (!ch.motions.includes(id)) ch.motions.push(id);
        }
        break;
      }
      case MAIL_KIND_HEALTH: {
        const c = (ud.costumes ?? []).find((item) => Number(item.id) === targetId);
        if (c) {
          const max = maxCostumeHealth(c.id, c.level);
          c.health = Math.min(max, Math.trunc(Number(c.health ?? 0)) + amount);
        }
        break;
      }
      case MAIL_KIND_COSTUME_EXP: {
        const c = (ud.costumes ?? []).find((item) => Number(item.id) === targetId);
        if (c) c.exp = Math.trunc(Number(c.exp ?? 0)) + amount;
        break;
      }
      case MAIL_KIND_FURNITURE_EXP: {
        const f = (ud.furnitures ?? []).find((item) => Number(item.uid) === targetId);
        if (f) f.exp = Math.trunc(Number(f.exp ?? 0)) + amount;
        break;
      }
      default:
        break;
    }
  };
  const range = (params, length) => {
    const object = params && typeof params === "object" && !Array.isArray(params) ? params : {};
    const start = Math.trunc(Number(object.start_idx ?? 0));
    const end = Math.trunc(Number(object.end_idx ?? length - 1));
    return [Number.isFinite(start) ? start : 0, Number.isFinite(end) ? end : length - 1];
  };

  registerMain(MAIN_CMD.RECEIVE_NEW_MAIL, async ({ store, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const mails = mailListForWire(Array.isArray(ud.mails) ? ud.mails : []);
    return makeMainResponse(MAIN_CMD.RECEIVE_NEW_MAIL, { mails });
  });
  registerMain(MAIN_CMD.SET_READ_MAIL_FLAG, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const mail = findMail(getMails(ud), getMailId(params));
    if (mail && !mail.is_read) {
      mail.is_read = true;
      await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.SET_READ_MAIL_FLAG);
  });
  registerMain(MAIN_CMD.DELETE_MAIL, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const mails = getMails(ud);
    const index = mails.findIndex((mail) =>
      Math.trunc(Number(mail?.mail_id ?? mail?.id ?? -1)) === getMailId(params));
    if (index >= 0) {
      mails.splice(index, 1);
      await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.DELETE_MAIL);
  });

  registerMain(MAIN_CMD.RECEIVE_MAIL_ITEM, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const mail = findMail(getMails(ud), getMailId(params));
    const now = gameServerTime();
    const roomUid = defaultMailRoomUid(ud);
    let reward = "";
    if (mail && hasMailItem(mail)) {
      if (Math.trunc(Number(mail.item_kind ?? 0)) === MAIL_KIND_FURNITURE) {
        mail._furniture_reward_uid = allocUid(ud);
      }
      reward = mailReward(mail, undefined, roomUid);
      applyMailReward(ud, mail);
      mail.claimed_at = now;
      mail.has_item = false;
      mail.is_read = true;
      await store.savePlayer(uid, ud);
    } else if (mail && canReplayMail(mail, now)) {
      reward = mailReward(mail, undefined, roomUid);
    }
    return makeMainResponse(MAIN_CMD.RECEIVE_MAIL_ITEM, { reward });
  });

  registerMain(MAIN_CMD.RECEIVE_ALL_MAIL_ITEM, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const mails = getMails(ud);
    const [start, end] = range(params, mails.length);
    const now = gameServerTime();
    const roomUid = defaultMailRoomUid(ud);
    const rewards = [];
    let newlyClaimed = false;
    for (let index = Math.max(0, start); index <= Math.min(end, mails.length - 1); index++) {
      const mail = mails[index];
      if (!mail) continue;
      if (hasMailItem(mail)) {
        if (Math.trunc(Number(mail.item_kind ?? 0)) === MAIL_KIND_FURNITURE) {
          mail._furniture_reward_uid = allocUid(ud);
        }
        rewards.push(mailReward(mail, index, roomUid));
        applyMailReward(ud, mail);
        mail.claimed_at = now;
        mail.has_item = false;
        mail.is_read = true;
        newlyClaimed = true;
      } else if (canReplayMail(mail, now)) {
        rewards.push(mailReward(mail, index, roomUid));
      }
    }
    if (newlyClaimed) await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.RECEIVE_ALL_MAIL_ITEM, { rewards });
  });

  registerMain(MAIN_CMD.DELETE_MAILS, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const mails = getMails(ud);
    const [start, end] = range(params, mails.length);
    const idxes = [];
    for (let index = Math.min(end, mails.length - 1); index >= Math.max(0, start); index--) {
      if (hasMailItem(mails[index])) continue;
      mails.splice(index, 1);
      idxes.push(index);
    }
    if (idxes.length) await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.DELETE_MAILS, { idxes });
  });

  // ---- Motions & Capture ----
  registerMain(MAIN_CMD.CHARA_MOTION_REWARD, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const charaId = paramInt(params, "chara_id", paramInt(params, "id", -1));
    const character = (ud.characters ?? []).find((c) => Number(c.id) === charaId);
    const nextIdx = Math.trunc(Number(character?.received_motion_reward_index ?? -1)) + 1;
    const rewardInfo = MOTION_REWARDS[nextIdx];
    const motionCount = Array.isArray(character?.motions) ? character.motions.length : 0;
    if (!character || !rewardInfo || motionCount < rewardInfo.need_motion) {
      return makeMainResponse(MAIN_CMD.CHARA_MOTION_REWARD, null, RESPONSE_ERROR_OTHERS);
    }
    character.received_motion_reward_index = nextIdx;
    ud.freerm = Math.trunc(Number(ud.freerm ?? 0)) + rewardInfo.num;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.CHARA_MOTION_REWARD);
  });

  registerMain(MAIN_CMD.UPDATE_CAPTURE_TIME, async ({ store, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const nextTime = gameServerTime() + 3600;
    ud.capture_hapiness_time = nextTime;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.UPDATE_CAPTURE_TIME, { next: nextTime });
  });

  registerMain(MAIN_CMD.EXECUTE_CAPTURE_HAPINESS, async ({ store, uid, config }) => {
    // 375.sk.sq:2022-2030 reads reward as int GM amount!
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const nextTime = gameServerTime() + 3600;
    ud.capture_hapiness_time = nextTime;
    addGm(ud, 100);
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.EXECUTE_CAPTURE_HAPINESS, {
      reward: 100,
      next: nextTime,
    });
  });

  registerMain(MAIN_CMD.RECEIVE_SHARE_BONUS, async ({ store, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    addGm(ud, 100);
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.RECEIVE_SHARE_BONUS);
  });
}
