/**
 * Items, Happiness, Panel Missions, Replies, Ad Video, Shop, Rooms, Gacha, IAP, Mail, Motions & Capture handlers.
 */

import { FIRST_COSTUME_IDS, MAIN_CMD, RESPONSE_ERROR_OTHERS } from "../constants.js";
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

function paramInt(params, key, fallback = -1) {
  const value = Array.isArray(params)
    ? params[0]
    : params && typeof params === "object"
      ? params[key]
      : params;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : fallback;
}

function rollGachaReward(ud) {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const cosId = FIRST_COSTUME_IDS[buf[0] % FIRST_COSTUME_IDS.length];
  ensureCostume(ud, cosId);
  const rewardUid = allocUid(ud);
  // 114.sk.sq:1468-1540 expects 6-element JSON array: [uid, kind, id, num, target_id, rank]
  return JSON.stringify([rewardUid, 1, cosId, 1, 0, 1]);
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

const PANEL_102_MISSION_IDS = [110, 120, 130, 140, 150, 160, 170, 180, 190];

export function registerShopSocialHandlers() {
  // ---- Items & Happiness ----
  registerMain(MAIN_CMD.USE_ONCE_ITEM, async () => makeMainResponse(MAIN_CMD.USE_ONCE_ITEM));
  registerMain(MAIN_CMD.USE_BOOST_ITEM, async () => makeMainResponse(MAIN_CMD.USE_BOOST_ITEM));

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
    // GameSession.sendPoolHapiness sends parallel furniture_uids/tap_nums
    // arrays. ProductionManager uses uid -1 for room-furniture taps; the
    // client pays addFurnitureTapHapinessRate() GM for those taps locally.
    // Mirror that rule server-side so the authoritative balance is persisted.
    const furnitureUids = Array.isArray(params?.furniture_uids) ? params.furniture_uids : [];
    const tapNums = Array.isArray(params?.tap_nums) ? params.tap_nums : [];
    const roomTapCount = Math.min(furnitureUids.length, tapNums.length, 50) > 0
      ? furnitureUids.slice(0, 50).reduce((total, rawUid, index) => {
          const taps = Number(tapNums[index]);
          return Number(rawUid) === -1 && Number.isSafeInteger(taps) && taps > 0
            ? total + taps
            : total;
        }, 0)
      : 0;
    if (roomTapCount > 0 && Number.isSafeInteger(roomTapCount)) {
      const tapHappiness = roomTapHappiness(ud);
      const rewardPerTap = Math.max(1, Math.trunc(tapHappiness / 10));
      const payout = roomTapCount * rewardPerTap;
      const balance = Number(ud.gmoney);
      const roomBalance = Number(ud.room_edits?.[0]?.gmoney);
      if (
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
      for (const room of ud.room_edits ?? []) room.panel_mission_id = pmid;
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
        const mission = panel101Mission(ud, id);
        if (!mission || mission.cleared) continue;
        // Client progress is not authoritative. Currently supported board
        // objectives are derived from persistent server state / server events.
        const targetFurniture = id === 30 ? 8407 : id === 40 ? 8402 : null;
        if (targetFurniture !== null && hasFurniturePlaced(ud, targetFurniture) && !mission.cleared) {
          mission.progress = 1;
          updatePanel101Completion(ud, mission);
          changed = true;
        }
      }
      if (changed) await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.PANELMISSION_SEND_PROGRESS);
  });
  registerMain(MAIN_CMD.PANELMISSION_SETPIECE, async ({ store, params, uid, config }) => {
    const pmid = extractIntParam(params, "panel_mission_id", -1);
    const ids = Array.isArray(params?.mission_ids) ? params.mission_ids : [];
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const pm = ud.panel_missions?.find((entry) => entry.id === pmid);
    let changed = false;
    for (const m of pm?.missions ?? []) {
      if (ids.some((id) => Math.trunc(Number(id)) === m.id) && m.cleared && !m.set_piece) {
        m.set_piece = true;
        changed = true;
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
    if (pm.received_reward) {
      return makeMainResponse(MAIN_CMD.PANELMISSION_RECEIVE_REWARD, {
        reward: "[]",
        new_panel_mission_ids: "[]",
        set_panel_mission_id: pmid === 101 ? 102 : pmid,
      });
    }
    pm.received_reward = true;
    // _sendShowedEventSceneAPI normally precedes the automatic claim. Also
    // record the completed panel's date on a valid claim if requests race.
    if (pm.clear_date < 0) pm.clear_date = gameServerTime();
    const unlockedPanelId = pmid === 101 ? 102 : -1;
    const newPanelIds = [];
    if (unlockedPanelId > 0) {
      if (!ud.panel_missions.some((entry) => entry.id === unlockedPanelId)) {
        ud.panel_missions.push({
          id: unlockedPanelId,
          missions: PANEL_102_MISSION_IDS.map((id) => ({
            id,
            progress: 0,
            cleared: false,
            set_piece: false,
          })),
          all_cleared: false,
          clear_date: -1,
          received_reward: false,
          prev_mid_list: [pmid],
        });
        newPanelIds.push(unlockedPanelId);
      }
      for (const room of ud.room_edits ?? []) room.panel_mission_id = unlockedPanelId;
    }
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.PANELMISSION_RECEIVE_REWARD, {
      reward: "[]",
      new_panel_mission_ids: JSON.stringify(newPanelIds),
      set_panel_mission_id: unlockedPanelId,
    });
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
    ud.last_ad_video_watch_time = now;
    ud.ad_video_watch_count = Math.trunc(Number(ud.ad_video_watch_count ?? 0)) + 1;
    addGm(ud, 100);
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

  registerMain(MAIN_CMD.SELL_ROOM, async () => makeMainResponse(MAIN_CMD.SELL_ROOM));

  registerMain(MAIN_CMD.SHOP_BUY, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const shopId = paramInt(params, "shop_id");
    const setting = SHOP_SETTINGS[shopId];
    const reject = () =>
      makeMainResponse(MAIN_CMD.SHOP_BUY, { reward0: null, reward1: null }, RESPONSE_ERROR_OTHERS);
    if (!setting || setting.price_type === 2) return reject();
    const price = Number(setting.price ?? 0);
    if (!Number.isSafeInteger(price) || price < 0 || Number(ud.gmoney ?? 0) < price) return reject();
    if (setting.limit >= 0 && Number(ud.purchase_records?.[shopId] ?? 0) >= setting.limit) return reject();
    if (setting.type === 2 && (ud.costumes ?? []).some((c) => Number(c.id) === setting.item_id)) return reject();
    // Only apply reward kinds for which the persisted UserData model has a verified
    // representation. Never charge for unsupported historical reward kinds.
    const itemType = ({ 1: 5, 2: 4, 6: 9 })[setting.type];
    if (!itemType) return reject(); // ROOM/RM reward contracts need missing legacy state/data.
    const character = setting.type === 6
      ? (ud.characters ?? []).find((c) => Number(c.id) === Number(setting.target_id))
      : null;
    if (setting.type === 6 && (!character || !Array.isArray(character.motions))) return reject();
    addGm(ud, -price);
    const rewardUid = allocUid(ud);
    if (setting.type === 1) {
      if (!Array.isArray(ud.furnitures)) ud.furnitures = [];
      ud.furnitures.push({ furniture_id: setting.item_id, uid: rewardUid, exp: 0, level: 1, current_view_index: 0, product_type: 0, room_id: setting.room_id > 0 ? setting.room_id : 1 });
    } else if (setting.type === 2) ensureCostume(ud, setting.item_id);
    else if (setting.type === 5) ud.items = { ...(ud.items ?? {}), [setting.item_id]: Number(ud.items?.[setting.item_id] ?? 0) + Number(setting.amount ?? 1) };
    else if (setting.type === 6 && !character.motions.includes(setting.item_id)) character.motions.push(setting.item_id);
    if (!ud.purchase_records || typeof ud.purchase_records !== "object") ud.purchase_records = {};
    ud.purchase_records[String(shopId)] = Number(ud.purchase_records[String(shopId)] ?? 0) + 1;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.SHOP_BUY, {
      reward0: JSON.stringify([rewardUid, itemType, setting.item_id, setting.amount ?? 1, setting.target_id ?? 0, 1]),
      reward1: null,
    });
  });

  registerMain(MAIN_CMD.UNLOCK_ROOM, async () =>
    makeMainResponse(MAIN_CMD.UNLOCK_ROOM, {
      room_ids: "[]",
      furniture_layouts: "[]",
      new_panel_mission_ids: "[]",
      set_panel_mission_id: -1,
    }),
  );

  registerMain(MAIN_CMD.EXECUTE_GACHA, async ({ store, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const rewardJson = rollGachaReward(ud);
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.EXECUTE_GACHA, {
      reward0: rewardJson,
      reward1: null,
    });
  });

  registerMain(MAIN_CMD.EXECUTE_LIMIT_GACHA, async ({ store, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const rewardJson = rollGachaReward(ud);
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.EXECUTE_LIMIT_GACHA, {
      st: 0,
      reward0: rewardJson,
      reward1: null,
    });
  });

  registerMain(MAIN_CMD.EXECUTE_STEP_GACHA, async ({ store, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const rewardJson = rollGachaReward(ud);
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.EXECUTE_STEP_GACHA, {
      st: 0,
      reward0: rewardJson,
      reward1: null,
    });
  });

  registerMain(MAIN_CMD.ROOM_BUY, async () =>
    makeMainResponse(MAIN_CMD.ROOM_BUY, { room_uids: [] }),
  );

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
      let changed = false;
      for (const sid of slotIds.slice(0, 50)) {
        if (ud.unlocked_slot_ids.length >= 200) break;
        if (!ud.unlocked_slot_ids.includes(sid)) {
          ud.unlocked_slot_ids.push(sid);
          changed = true;
        }
      }
      if (changed) await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.ROOM_UNLOCK_SLOT);
  });

  registerMain(MAIN_CMD.ROOM_SLOT_EDIT, async () => makeMainResponse(MAIN_CMD.ROOM_SLOT_EDIT));
  registerMain(MAIN_CMD.ROOM_SLOT_SELECT, async () => makeMainResponse(MAIN_CMD.ROOM_SLOT_SELECT));

  // ---- In-App Purchase (Offline Bypass) ----
  registerMain(MAIN_CMD.CHARGE_RM, async ({ store, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    ud.freerm = Math.trunc(Number(ud.freerm ?? 100)) + 100;
    await store.savePlayer(uid, ud);
    return makeMainResponse(MAIN_CMD.CHARGE_RM, {
      add_room: -1,
      add_rm: 100,
      bonus_rm: 0,
      productIds: "",
    });
  });

  registerMain(MAIN_CMD.RESTORE_RM, async () =>
    makeMainResponse(MAIN_CMD.RESTORE_RM, {
      add_rm: 0,
      bonus_rm: 0,
      productIds: "",
      room_ids: null,
    }),
  );

  // ---- Mail ----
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
  const mailReward = (mail, index) => {
    const reward = [
      Math.trunc(Number(mail.mail_id ?? mail.id ?? 0)),
      Math.trunc(Number(mail.item_kind ?? 0)),
      Math.trunc(Number(mail.item_id ?? 0)),
      Math.trunc(Number(mail.item_amount ?? 0)),
      Math.trunc(Number(mail.item_target_id ?? 0)),
    ];
    if (index !== undefined) reward.push(index);
    return JSON.stringify(reward);
  };
  const range = (params, length) => {
    const object = params && typeof params === "object" && !Array.isArray(params) ? params : {};
    const start = Math.trunc(Number(object.start_idx ?? 0));
    const end = Math.trunc(Number(object.end_idx ?? length - 1));
    return [Number.isFinite(start) ? start : 0, Number.isFinite(end) ? end : length - 1];
  };

  registerMain(MAIN_CMD.RECEIVE_NEW_MAIL, async ({ store, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const mails = getMails(ud);
    await store.savePlayer(uid, ud);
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
    let reward = "";
    if (mail && hasMailItem(mail)) {
      reward = mailReward(mail);
      mail.has_item = false;
      mail.is_read = true;
      await store.savePlayer(uid, ud);
    }
    return makeMainResponse(MAIN_CMD.RECEIVE_MAIL_ITEM, { reward });
  });

  registerMain(MAIN_CMD.RECEIVE_ALL_MAIL_ITEM, async ({ store, params, uid, config }) => {
    const { ud } = await loadOrCreateUser(store, uid, { debug: config.debugMode });
    const mails = getMails(ud);
    const [start, end] = range(params, mails.length);
    const rewards = [];
    for (let index = Math.max(0, start); index <= Math.min(end, mails.length - 1); index++) {
      const mail = mails[index];
      if (!hasMailItem(mail)) continue;
      rewards.push(mailReward(mail, index));
      mail.has_item = false;
      mail.is_read = true;
    }
    if (rewards.length) await store.savePlayer(uid, ud);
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
  registerMain(MAIN_CMD.CHARA_MOTION_REWARD, async () =>
    makeMainResponse(MAIN_CMD.CHARA_MOTION_REWARD),
  );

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
