import { beforeEach, describe, expect, it } from "vitest";
import { MAIN_CMD } from "../src/constants.js";
import { ensureHandlersRegistered } from "../src/handlers/index.js";
import { getMainHandler } from "../src/handlers/registry.js";
import { MemoryStore } from "../src/storage/memoryStore.js";

describe("panel mission persistence", () => {
  beforeEach(() => ensureHandlersRegistered());

  it("persists selected panel and monotonic mission progress", async () => {
    const store = new MemoryStore();
    const ctx = { store, uid: "mission-test", config: { debugMode: false } };
    await getMainHandler(MAIN_CMD.PANELMISSION_SELECT)({ ...ctx, params: { panel_mission_id: 101 } });
    await getMainHandler(MAIN_CMD.PANELMISSION_SEND_PROGRESS)({
      ...ctx,
      params: { mission_ids: [10, 40], progresses: [3, 5] },
    });
    await getMainHandler(MAIN_CMD.PANELMISSION_SEND_PROGRESS)({
      ...ctx,
      params: { mission_ids: [10], progresses: [1] },
    });
    const saved = await store.getPlayer(ctx.uid);
    expect(saved.room_edits[0].panel_mission_id).toBe(101);
    expect(saved.panel_missions[0].missions.slice(0, 2).map((m) => m.progress)).toEqual([0, 0]);
  });

  it("makes reward receipt idempotent and requires all-cleared state", async () => {
    const store = new MemoryStore();
    const ctx = { store, uid: "mission-reward-test", config: { debugMode: false } };
    await getMainHandler(MAIN_CMD.PANELMISSION_SELECT)({
      ...ctx,
      params: { panel_mission_id: 101 },
    });
    const reward = getMainHandler(MAIN_CMD.PANELMISSION_RECEIVE_REWARD);
    await reward({ ...ctx, params: { panel_mission_id: 101 } });
    expect((await store.getPlayer(ctx.uid)).panel_missions[0].received_reward).toBe(false);
    const user = await store.getPlayer(ctx.uid);
    user.panel_missions[0].all_cleared = true;
    await store.savePlayer(ctx.uid, user);
    await reward({ ...ctx, params: { panel_mission_id: 101 } });
    await reward({ ...ctx, params: { panel_mission_id: 101 } });
    expect((await store.getPlayer(ctx.uid)).panel_missions[0].received_reward).toBe(false);
  });

  it("counts server taps toward mission 20 and ignores unverified client progress", async () => {
    const store = new MemoryStore();
    const ctx = { store, uid: "mission-progress-test", config: { debugMode: false } };
    const progress = getMainHandler(MAIN_CMD.PANELMISSION_SEND_PROGRESS);
    await progress({
      ...ctx,
      params: { mission_ids: [20, 30], progresses: [100, 1] },
    });
    let pm = (await store.getPlayer(ctx.uid)).panel_missions[0];
    expect(pm.missions.find((m) => m.id === 20)).toMatchObject({ progress: 0, cleared: false });
    expect(pm.missions.find((m) => m.id === 30)).toMatchObject({ progress: 0, cleared: false });

    const tap = getMainHandler(MAIN_CMD.COMUNICATION_TAP);
    for (let i = 0; i < 100; i++) await tap(ctx);
    pm = (await store.getPlayer(ctx.uid)).panel_missions[0];
    expect(pm.missions.find((m) => m.id === 20)).toMatchObject({ progress: 100, cleared: true });
  });

  it("clears mission 30 only when furniture 8407 is actually placed", async () => {
    const store = new MemoryStore();
    const ctx = { store, uid: "mission-layout-test", config: { debugMode: false } };
    const progress = getMainHandler(MAIN_CMD.PANELMISSION_SEND_PROGRESS);
    await getMainHandler(MAIN_CMD.PANELMISSION_SELECT)({
      ...ctx,
      params: { panel_mission_id: 101 },
    });
    const user = await store.getPlayer(ctx.uid);
    user.furnitures.push({ furniture_id: 8407, uid: 3, room_id: 1 });
    await store.savePlayer(ctx.uid, user);
    await progress({ ...ctx, params: { mission_ids: [30], progresses: [1] } });
    expect((await store.getPlayer(ctx.uid)).panel_missions[0].missions.find((m) => m.id === 30))
      .toMatchObject({ progress: 0, cleared: false });

    const withPlacement = await store.getPlayer(ctx.uid);
    withPlacement.room_edits[0].layouts.push([3, 0, 0, 0, 0]);
    await store.savePlayer(ctx.uid, withPlacement);
    await progress({ ...ctx, params: { mission_ids: [30], progresses: [1] } });
    expect((await store.getPlayer(ctx.uid)).panel_missions[0].missions.find((m) => m.id === 30))
      .toMatchObject({ progress: 1, cleared: true });
  });
});
