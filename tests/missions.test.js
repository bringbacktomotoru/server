import { beforeEach, describe, expect, it } from "vitest";
import { MAIN_CMD, RESPONSE_ERROR_OTHERS, RESPONSE_SUCCEED } from "../src/constants.js";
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
    expect((await reward({ ...ctx, params: { panel_mission_id: 101 } })).ret).toBe(RESPONSE_ERROR_OTHERS);
    expect((await store.getPlayer(ctx.uid)).panel_missions[0].received_reward).toBe(false);
    const user = await store.getPlayer(ctx.uid);
    user.panel_missions[0].missions.forEach((mission) => { mission.cleared = true; });
    user.panel_missions[0].all_cleared = true;
    await store.savePlayer(ctx.uid, user);
    const showed = await getMainHandler(MAIN_CMD.PANELMISSION_SHOWEDEVENT)({
      ...ctx,
      params: { panel_mission_id: 101 },
    });
    expect(showed.clear_date).toBeGreaterThanOrEqual(0);
    const first = await reward({ ...ctx, params: { panel_mission_id: 101 } });
    const replay = await reward({ ...ctx, params: { panel_mission_id: 101 } });
    expect(first.ret).toBe(RESPONSE_SUCCEED);
    expect(first).not.toHaveProperty("reward");
    expect(replay).not.toHaveProperty("reward");
    expect(JSON.parse(first.new_panel_mission_ids)).toEqual([102]);
    expect(first.set_panel_mission_id).toBe(102);
    expect(replay.new_panel_mission_ids).toBe("[]");
    expect(replay.set_panel_mission_id).toBe(102);
    const saved = await store.getPlayer(ctx.uid);
    expect(saved.panel_missions.map((pm) => pm.id)).toEqual([101, 102]);
    expect(saved.panel_missions[0].received_reward).toBe(true);
    expect(saved.panel_missions[0].clear_date).toBeGreaterThanOrEqual(0);
    expect(saved.panel_missions[1].missions.map((mission) => mission.id))
      .toEqual([110, 120, 130, 140, 150, 160, 170, 180, 190]);
    await getMainHandler(MAIN_CMD.PANELMISSION_SELECT)({
      ...ctx,
      params: { panel_mission_id: 101 },
    });
    expect((await store.getPlayer(ctx.uid)).room_edits[0].panel_mission_id).toBe(102);

    // Terminal panel 102 (no next panel) omits reward, new_panel_mission_ids, and set_panel_mission_id
    const forTerminal = await store.getPlayer(ctx.uid);
    forTerminal.panel_missions[1].missions.forEach((mission) => { mission.cleared = true; });
    forTerminal.panel_missions[1].all_cleared = true;
    await store.savePlayer(ctx.uid, forTerminal);
    const terminalFirst = await reward({ ...ctx, params: { panel_mission_id: 102 } });
    const terminalReplay = await reward({ ...ctx, params: { panel_mission_id: 102 } });
    for (const res of [terminalFirst, terminalReplay]) {
      expect(res.ret).toBe(RESPONSE_SUCCEED);
      expect(res).not.toHaveProperty("reward");
      expect(res).not.toHaveProperty("new_panel_mission_ids");
      expect(res).not.toHaveProperty("set_panel_mission_id");
    }
  });

  it("completes the opening board from production start, persisted placements, and real taps", async () => {
    const store = new MemoryStore();
    const ctx = { store, uid: "opening-board-e2e", config: { debugMode: false } };
    const select = getMainHandler(MAIN_CMD.PANELMISSION_SELECT);
    await select({ ...ctx, params: { panel_mission_id: 101 } });
    const user = await store.getPlayer(ctx.uid);
    user.costumes.push({ ...user.costumes[0], id: 108002 });
    user.furnitures.push(
      { furniture_id: 8407, uid: 3, room_id: 1 },
      { furniture_id: 8402, uid: 4, room_id: 1 },
      { furniture_id: 907, uid: 5, room_id: 1 },
    );
    user.room_edits[0].layouts.push([3, 0, 0, 0, 0], [4, 1, 0, 0, 0]);
    await store.savePlayer(ctx.uid, user);
    const progress = getMainHandler(MAIN_CMD.PANELMISSION_SEND_PROGRESS);
    await progress({ ...ctx, params: { mission_ids: [30, 40], progresses: [1, 1] } });
    for (let i = 0; i < 100; i++) {
      await getMainHandler(MAIN_CMD.COMUNICATION_TAP)(ctx);
    }
    const start = getMainHandler(MAIN_CMD.PRODUCT_START);
    const rejected = await start({ ...ctx, params: { uid: 999, costumeIds: [109001] } });
    expect(rejected.ret).not.toBe(RESPONSE_SUCCEED);
    expect((await store.getPlayer(ctx.uid)).panel_missions[0].missions.find((m) => m.id === 10).cleared).toBe(false);
    const nonPlantStart = await start({ ...ctx, params: { uid: 1, costumeIds: [108002], roomIndex: 0 } });
    expect(nonPlantStart.ret).toBe(RESPONSE_SUCCEED);
    expect((await store.getPlayer(ctx.uid)).panel_missions[0].missions.find((m) => m.id === 10).cleared).toBe(false);
    const started = await start({ ...ctx, params: { uid: 5, costumeIds: [109001], roomIndex: 0 } });
    expect(started.ret).toBe(RESPONSE_SUCCEED);
    const pm = (await store.getPlayer(ctx.uid)).panel_missions[0];
    expect(pm.missions.every((mission) => mission.cleared)).toBe(true);
    expect(pm.all_cleared).toBe(true);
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
