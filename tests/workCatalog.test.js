import { describe, expect, it } from "vitest";
import {
  WORK_ACTIONS,
  WORK_CHARACTERS,
  WORK_HEALTH_TABLES,
  WORK_SETTINGS,
  maxCostumeHealth,
} from "../src/domain/workCatalog.js";

describe("offline-shared work catalog", () => {
  it("contains all 57 presets and 289 costume/action relations", () => {
    expect(Object.keys(WORK_SETTINGS)).toHaveLength(57);
    expect(Object.keys(WORK_ACTIONS)).toHaveLength(289);
    expect(Object.values(WORK_ACTIONS).reduce((sum, actions) => sum + actions.length, 0)).toBe(867);
    for (const actions of Object.values(WORK_ACTIONS)) {
      expect(actions).toHaveLength(3);
      for (const id of actions) expect(WORK_SETTINGS[id]).toBeDefined();
    }
  });

  it("retains weighted reward rows, health-table IDs and client character mappings", () => {
    for (const setting of Object.values(WORK_SETTINGS)) {
      expect(setting.time).toBeGreaterThan(0);
      expect(setting.health).toBeGreaterThan(0);
      expect(setting.rewards.length).toBeGreaterThan(0);
      expect(setting.rewards.every((reward) => reward.length === 5 && reward[3] > 0)).toBe(true);
    }
    expect(WORK_ACTIONS[109001]).toEqual([1, 2, 3]);
    expect(WORK_ACTIONS[108002]).toEqual([1, 2, 4]);
    expect(WORK_HEALTH_TABLES[109001]).toBe(0);
    expect(WORK_HEALTH_TABLES[202001]).toBe(1);
    expect(WORK_CHARACTERS[202001]).toBe(1);
    expect(maxCostumeHealth(109001, 1)).toBe(2);
    expect(maxCostumeHealth(202001, 1)).toBe(10);
    expect(maxCostumeHealth(109001, 20)).toBe(600);
  });
});
