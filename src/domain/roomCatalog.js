// Derived from game/game/squirrel/project/conf/{rooms,iaps,items,rental_costumes,game_rule}.conf.sq.

import { ROOM_FIRST_PANEL_ID, createPanelMissionEntry } from "./panelMissionCatalog.js";
import { allocUid } from "./userData.js";

// Each tuple is [furniture_id, x, z, angle] from rooms.conf.sq init_furnitures.
export const ROOM_INIT_FURNITURES = Object.freeze({
  1: Object.freeze([[8401, 0, 0, 0], [1703, 0, 0, 0]]),
  2: Object.freeze([[10201, 0, 0, 0], [8009, 7, 5, 0]]),
  3: Object.freeze([[907, 5, 5, 0], [11201, 0, 0, 0]]),
  4: Object.freeze([[9001, 0, 0, 0]]),
  5: Object.freeze([
    [100004, 0, -5, 270],
    [1713, 0, -5, 0],
    [5702, 5, -9, 0],
    [5701, -10, 5, 270],
    [5701, -10, 3, 270],
  ]),
});

export const ROOM_SETTINGS = Object.freeze({
  1: Object.freeze({ sell_enable: false, sell_price: 0 }),
  2: Object.freeze({ sell_enable: false, sell_price: 0 }),
  3: Object.freeze({ sell_enable: false, sell_price: 0 }),
  4: Object.freeze({ sell_enable: false, sell_price: 0 }),
  5: Object.freeze({ sell_enable: false, sell_price: 0 }),
});

// Mapping from shop.conf.sq IAP-backed room item_id (100..113) to room_id (2..5).
export const IAP_SHOP_ITEM_TO_ROOM_ID = Object.freeze({
  100: 2,
  101: 3,
  102: 4,
  103: 5,
  110: 2,
  111: 3,
  112: 4,
  113: 5,
});

// Derived from iaps.conf.sq (+ legacy default com.cyberstep.cssp.rm1).
export const IAP_PRODUCTS = Object.freeze({
  rm6: Object.freeze({ add_rm: 60, bonus_rm: 0, room_id: -1 }),
  rm36: Object.freeze({ add_rm: 240, bonus_rm: 120, room_id: -1 }),
  rm75: Object.freeze({ add_rm: 480, bonus_rm: 270, room_id: -1 }),
  rm140: Object.freeze({ add_rm: 900, bonus_rm: 500, room_id: -1 }),
  rm320: Object.freeze({ add_rm: 1900, bonus_rm: 1300, room_id: -1 }),
  rm440: Object.freeze({ add_rm: 2500, bonus_rm: 1900, room_id: -1 }),
  rm120: Object.freeze({ add_rm: 60000, bonus_rm: 0, room_id: -1 }),
  rm480: Object.freeze({ add_rm: 250000, bonus_rm: 0, room_id: -1 }),
  rm960: Object.freeze({ add_rm: 570000, bonus_rm: 0, room_id: -1 }),
  rm1800: Object.freeze({ add_rm: 1100000, bonus_rm: 0, room_id: -1 }),
  rm3600: Object.freeze({ add_rm: 2400000, bonus_rm: 0, room_id: -1 }),
  rm5000: Object.freeze({ add_rm: 3500000, bonus_rm: 0, room_id: -1 }),
  "cyberstep.cssp.rm120": Object.freeze({ add_rm: 60000, bonus_rm: 0, room_id: -1 }),
  "cyberstep.cssp.rm480": Object.freeze({ add_rm: 250000, bonus_rm: 0, room_id: -1 }),
  "cyberstep.cssp.rm960": Object.freeze({ add_rm: 570000, bonus_rm: 0, room_id: -1 }),
  "cyberstep.cssp.rm1800": Object.freeze({ add_rm: 1100000, bonus_rm: 0, room_id: -1 }),
  "cyberstep.cssp.rm3600": Object.freeze({ add_rm: 2400000, bonus_rm: 0, room_id: -1 }),
  "cyberstep.cssp.rm5000": Object.freeze({ add_rm: 3500000, bonus_rm: 0, room_id: -1 }),
  "cyberstep.cssp.rm9800": Object.freeze({ add_rm: 7200000, bonus_rm: 0, room_id: -1 }),
  "com.cyberstep.cssp.rm1": Object.freeze({ add_rm: 100, bonus_rm: 0, room_id: -1 }),
  "com.cyberstep.cssp.room2": Object.freeze({ add_rm: 0, bonus_rm: 0, room_id: 2 }),
  "com.cyberstep.cssp.room3": Object.freeze({ add_rm: 0, bonus_rm: 0, room_id: 3 }),
  "com.cyberstep.cssp.room4": Object.freeze({ add_rm: 0, bonus_rm: 0, room_id: 4 }),
  "com.cyberstep.cssp.room5": Object.freeze({ add_rm: 0, bonus_rm: 0, room_id: 5 }),
  "com.cyberstep.cssp.room2s": Object.freeze({ add_rm: 0, bonus_rm: 0, room_id: 2 }),
  "com.cyberstep.cssp.room3s": Object.freeze({ add_rm: 0, bonus_rm: 0, room_id: 3 }),
  "com.cyberstep.cssp.room4s": Object.freeze({ add_rm: 0, bonus_rm: 0, room_id: 4 }),
  "com.cyberstep.cssp.room5s": Object.freeze({ add_rm: 0, bonus_rm: 0, room_id: 5 }),
});

// Derived from items.conf.sq.
export const ITEM_SETTINGS = Object.freeze({
  1: Object.freeze({ kind: "shorten", targets: Object.freeze([4, 5]), value: 30 }),
  10: Object.freeze({ kind: "add", targets: Object.freeze([11]), value: 100 }),
  11: Object.freeze({ kind: "add", targets: Object.freeze([12]), value: 100 }),
  12: Object.freeze({ kind: "add", targets: Object.freeze([13]), value: 100 }),
  20: Object.freeze({ kind: "add", targets: Object.freeze([10]), value: 10 }),
  30: Object.freeze({ kind: "boost", type: "period", slot: 0, value: 10, time: 10 }),
  31: Object.freeze({ kind: "boost", type: "period", slot: 0, value: 10, time: 10 }),
  32: Object.freeze({ kind: "boost", type: "count", slot: 0, value: 10, time: 3 }),
  40: Object.freeze({ kind: "boost", type: "period", slot: 1, value: 30, time: 10 }),
  41: Object.freeze({ kind: "boost", type: "period", slot: 1, value: 30, time: 10 }),
  42: Object.freeze({ kind: "boost", type: "count", slot: 1, value: 30, time: 3 }),
});

// Derived from rental_costumes.conf.sq.
export const RENTAL_COSTUME_SETTINGS = Object.freeze({
  1: Object.freeze({ costume_id: 202001, time: 30, price: 500 }),
  2: Object.freeze({ costume_id: 204001, time: 60, price: 600 }),
  3: Object.freeze({ costume_id: 207001, time: 600, price: 700 }),
});

// Derived from game_rule.conf.sq motion_rewards.
export const MOTION_REWARDS = Object.freeze([
  Object.freeze({ need_motion: 1, num: 50 }),
  Object.freeze({ need_motion: 10, num: 50 }),
  Object.freeze({ need_motion: 20, num: 50 }),
  Object.freeze({ need_motion: 30, num: 50 }),
  Object.freeze({ need_motion: 40, num: 50 }),
  Object.freeze({ need_motion: 50, num: 50 }),
  Object.freeze({ need_motion: 60, num: 50 }),
  Object.freeze({ need_motion: 70, num: 50 }),
  Object.freeze({ need_motion: 80, num: 50 }),
  Object.freeze({ need_motion: 90, num: 50 }),
  Object.freeze({ need_motion: 100, num: 50 }),
]);

/**
 * Unlocks roomId (1..5) on ud, creating its initial furnitures (so UserData.sk.sq:1657
 * never hits a missing _tmp_amt_table[uid] entry), room_edits, room_slots, and first panel mission.
 */
export function unlockRoomInUser(ud, roomId) {
  const rid = Math.trunc(Number(roomId));
  const initFurnitures = ROOM_INIT_FURNITURES[rid];
  if (!initFurnitures) return null;

  if (!Array.isArray(ud.room_edits)) ud.room_edits = [];
  if (!Array.isArray(ud.room_slots)) ud.room_slots = [];
  if (!Array.isArray(ud.furnitures)) ud.furnitures = [];
  if (!Array.isArray(ud.panel_missions)) ud.panel_missions = [];

  if (ud.room_edits.some((r) => Number(r.room_id) === rid)) {
    return null;
  }

  const layouts = [];
  const wireLayouts = [];
  for (const [fid, x, z, angle] of initFurnitures) {
    const fuid = allocUid(ud);
    ud.furnitures.push({
      furniture_id: fid,
      uid: fuid,
      exp: 0,
      level: 1,
      current_view_index: 0,
      product_type: 0,
      room_id: rid,
    });
    layouts.push([fuid, x, 0, z, angle]);
    wireLayouts.push({
      rid,
      id: fid,
      uid: fuid,
      pos: JSON.stringify([x, 0, z]),
      angle,
    });
  }

  const firstPanelId = ROOM_FIRST_PANEL_ID[rid] ?? -1;
  const newPanelIds = [];
  if (firstPanelId > 0 && !ud.panel_missions.some((pm) => Number(pm.id) === firstPanelId)) {
    const entry = createPanelMissionEntry(firstPanelId);
    if (entry) {
      ud.panel_missions.push(entry);
      newPanelIds.push(firstPanelId);
    }
  }

  ud.room_edits.push({
    uid: rid,
    room_id: rid,
    layouts,
    panel_mission_id: firstPanelId,
    gmoney: 0,
  });
  ud.room_slots.push({
    room_uid: rid,
    reside_charas: [],
  });

  return {
    roomId: rid,
    wireLayouts,
    newPanelIds,
    firstPanelId,
  };
}
