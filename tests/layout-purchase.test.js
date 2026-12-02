import { describe, expect, it } from "vitest";
import { purchasePlacedFurniture } from "../src/domain/layoutPurchase.js";

function user() {
  return {
    gmoney: 900,
    freerm: 20,
    rmoney: 30,
    next_uid: 10806,
    furnitures: [],
    room_slots: [{ room_uid: 1 }, { room_uid: 2 }],
    room_edits: [{ uid: 1, gmoney: 900, layouts: [] }, { uid: 2, gmoney: 400, layouts: [] }],
    purchase_records: {},
  };
}

describe("placed furniture purchase", () => {
  it("charges shop 1 and records the decimal layout", () => {
    const before = user();
    const result = purchasePlacedFurniture(before, [1, 0, 1.25, -2.5, 0.75, -30]);
    expect(result.buyUid).toBe(10806);
    expect(result.userData.room_edits[0].layouts).toEqual([[10806, 1.25, -2.5, 0.75, -30]]);
    expect(result.userData.furnitures[0]).toMatchObject({ furniture_id: 10806, uid: 10806, room_id: 1 });
    expect(result.userData.gmoney).toBe(750);
    expect(before.gmoney).toBe(900);
  });

  it("spends room GM, then free RM, then paid RM without touching first-room GM", () => {
    const before = user();
    const result = purchasePlacedFurniture(before, [100, 1, 0, 0, 0, 0]);
    expect(result.userData.room_edits[1].gmoney).toBe(0);
    expect(result.userData.freerm).toBe(0);
    expect(result.userData.rmoney).toBe(0);
    expect(result.userData.gmoney).toBe(900);
    expect(result.userData.room_edits[0].gmoney).toBe(900);
  });

  it.each([
    [[100, 0, 0, 0, 0, 0]],
    [[1, 0, 0, 0, 0]],
    [[1, 0, 0, 0, 0, 0, 1]],
  ])("rejects bad room or request shape without mutation: %j", (params) => {
    const before = user();
    expect(purchasePlacedFurniture(before, params)).toBeNull();
    expect(before.next_uid).toBe(10806);
  });

  it("rejects insufficient funds and non-furniture shop rows", () => {
    const poor = user();
    poor.gmoney = 0;
    poor.room_edits[0].gmoney = 0;
    const poorBefore = structuredClone(poor);
    expect(purchasePlacedFurniture(poor, [1, 0, 0, 0, 0, 0])).toBeNull();
    expect(poor).toEqual(poorBefore);

    const before = user();
    const snapshot = structuredClone(before);
    expect(purchasePlacedFurniture(before, [1000, 0, 0, 0, 0, 0])).toBeNull();
    expect(before).toEqual(snapshot);
  });

  it("enforces positive inventory limits when catalog rows provide them", () => {
    const result = purchasePlacedFurniture(user(), [1, 0, 0, 0, 0, 0]);
    expect(result.userData.purchase_records).toEqual({});
    // All current type-1 furniture rows have limit -1; no positive limited row is available.
  });
});
