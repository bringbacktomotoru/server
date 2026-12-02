import { FURNITURE_SETTINGS } from "./furnitureCatalog.js";
import { allocUid } from "./userData.js";
import { SHOP_SETTINGS } from "./shopCatalog.js";

const safeNonNegative = (value) => Number.isSafeInteger(value) && value >= 0;

export function purchasePlacedFurniture(ud, params) {
  if (!ud || !Array.isArray(params) || params.length !== 6) return null;
  const [shopId, roomIndex, x, y, z, angle] = params;
  if (!safeNonNegative(shopId) || !safeNonNegative(roomIndex)
      || !Number.isSafeInteger(angle)
      || ![x, y, z].every((value) => typeof value === "number" && Number.isFinite(value))) return null;

  const entry = SHOP_SETTINGS[shopId];
  if (!entry) return null;
  const setting = {
    type: entry.type, itemId: entry.item_id, priceType: entry.price_type ?? 0,
    price: entry.price, roomId: entry.room_id, limit: entry.limit ?? -1,
  };
  if (setting.type !== 1 || ![0, 1].includes(setting.priceType)
      || !Number.isFinite(setting.price) || setting.price < 0
      || !safeNonNegative(setting.itemId) || !Object.hasOwn(FURNITURE_SETTINGS, setting.itemId)) return null;
  const roomUid = ud.room_slots?.[roomIndex]?.room_uid;
  if (!safeNonNegative(roomUid)) return null;
  if (setting.roomId > 0 && setting.roomId !== roomUid) return null;
  const room = Array.isArray(ud.room_edits) ? ud.room_edits.find((entry) => entry?.uid === roomUid) : null;
  if (!room) return null;

  const furnitures = Array.isArray(ud.furnitures) ? ud.furnitures : [];
  if (furnitures.length >= 1000) return null;
  const records = ud.purchase_records && typeof ud.purchase_records === "object"
    ? ud.purchase_records : {};
  const purchased = Number(records[shopId] ?? 0);
  if (setting.limit >= 0 && (!Number.isFinite(purchased) || purchased >= setting.limit)) return null;

  const price = setting.price;
  let nextRoomGm;
  let nextGm;
  let nextFree;
  let nextRm;
  const gm = room.gmoney === undefined && roomIndex === 0
    ? (ud.gmoney ?? 0) : (room.gmoney ?? 0);
  const free = ud.freerm ?? 0;
  const rm = ud.rmoney ?? 0;
  if (![gm, free, rm].every((balance) => Number.isFinite(balance) && balance >= 0)
      || gm + free + rm < price) return null;
  const gmSpent = Math.min(gm, price);
  const freeSpent = Math.min(free, price - gmSpent);
  const rmSpent = price - gmSpent - freeSpent;
  if (gmSpent > 0) {
    nextRoomGm = gm - gmSpent;
    if (roomIndex === 0) nextGm = nextRoomGm;
  }
  if (freeSpent > 0) nextFree = free - freeSpent;
  if (rmSpent > 0) nextRm = rm - rmSpent;

  const next = structuredClone(ud);
  const nextRoom = next.room_edits.find((entry) => entry?.uid === roomUid);
  const buyUid = allocUid(next);
  if (!Array.isArray(next.furnitures)) next.furnitures = [];
  next.furnitures.push({
    furniture_id: setting.itemId,
    uid: buyUid,
    exp: 0,
    level: 1,
    current_view_index: 0,
    product_type: 0,
    room_id: roomUid,
  });
  if (!Array.isArray(nextRoom.layouts)) nextRoom.layouts = [];
  nextRoom.layouts.push([buyUid, x, y, z, angle]);
  if (nextRoomGm !== undefined) nextRoom.gmoney = nextRoomGm;
  if (nextGm !== undefined) next.gmoney = nextGm;
  if (nextFree !== undefined) next.freerm = nextFree;
  if (nextRm !== undefined) next.rmoney = nextRm;
  if (setting.limit > 0) {
    next.purchase_records ??= {};
    next.purchase_records[shopId] = purchased + 1;
  }
  return { userData: next, buyUid };
}
