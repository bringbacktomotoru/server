function safeNonNegative(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function parseLayoutEdit(params) {
  if (!Array.isArray(params) || params.length !== 7) return null;
  const [uid, roomIndex, x, y, z, angle, viewIndex] = params;
  if (!safeNonNegative(uid) || !safeNonNegative(roomIndex)
      || !safeNonNegative(viewIndex) || !Number.isSafeInteger(angle)
      || ![x, y, z].every((value) => typeof value === "number" && Number.isFinite(value))) {
    return null;
  }
  return { uid, roomIndex, x, y, z, angle, viewIndex };
}

export function parseLayoutRemove(params) {
  if (!Array.isArray(params) || params.length !== 2) return null;
  const [uid, roomIndex] = params;
  return safeNonNegative(uid) && safeNonNegative(roomIndex) ? { uid, roomIndex } : null;
}

function ownedFurniture(ud, uid, roomUid) {
  return (Array.isArray(ud.furnitures) ? ud.furnitures : []).find((item) =>
    item && item.uid === uid
      && (item.room_id ?? item.room_idx ?? 1) === roomUid);
}

function targetRoom(ud, roomIndex) {
  const roomUid = ud.room_slots?.[roomIndex]?.room_uid;
  if (!safeNonNegative(roomUid)) return null;
  const room = (Array.isArray(ud.room_edits) ? ud.room_edits : [])
    .find((entry) => entry?.uid === roomUid);
  return room ? { room, roomUid } : null;
}

export function editFurnitureLayout(ud, request) {
  const target = targetRoom(ud, request.roomIndex);
  if (!target) return false;
  const furniture = ownedFurniture(ud, request.uid, target.roomUid);
  if (!furniture) return false;
  if (!Array.isArray(target.room.layouts)) target.room.layouts = [];
  const layout = [request.uid, request.x, request.y, request.z, request.angle];
  const index = target.room.layouts.findIndex((entry) => Array.isArray(entry) && entry[0] === request.uid);
  if (index < 0) target.room.layouts.push(layout);
  else target.room.layouts[index] = layout;
  furniture.current_view_index = request.viewIndex;
  return true;
}

export function removeFurnitureLayout(ud, request) {
  const target = targetRoom(ud, request.roomIndex);
  if (!target || !ownedFurniture(ud, request.uid, target.roomUid)) return false;
  if (!Array.isArray(target.room.layouts)) return "unchanged";
  if (!target.room.layouts.some((entry) => Array.isArray(entry) && entry[0] === request.uid)) {
    return "unchanged";
  }
  target.room.layouts = target.room.layouts.filter(
    (entry) => !Array.isArray(entry) || entry[0] !== request.uid,
  );
  return "changed";
}
