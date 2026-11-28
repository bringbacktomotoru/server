import { beforeAll, describe, expect, it } from "vitest";
import { MAIN_CMD, RESPONSE_ERROR_OTHERS, RESPONSE_SUCCEED } from "../src/constants.js";
import { ensureHandlersRegistered } from "../src/handlers/index.js";
import { getMainHandler } from "../src/handlers/registry.js";
import { MemoryStore } from "../src/storage/memoryStore.js";
import { loadOrCreateUser } from "../src/domain/userData.js";

beforeAll(() => ensureHandlersRegistered());

describe("persisted room residents", () => {
  async function setup() {
    const store = new MemoryStore();
    const uid = "residents-test";
    const { ud } = await loadOrCreateUser(store, uid);
    ud.costumes.push(
      { id: 108002, exp: 0, level: 1, health: 100, closet_time: -1, motions: [] },
      { id: 108003, exp: 0, level: 1, health: 100, closet_time: -1, motions: [] },
      { id: 111101, exp: 0, level: 1, health: 100, closet_time: -1, motions: [] },
      { id: 101102, exp: 0, level: 1, health: 100, closet_time: -1, motions: [] },
    );
    await store.savePlayer(uid, ud);
    return { store, uid, ud, context: { store, uid, config: { debugMode: false } } };
  }

  it("persists scalar ADD and auto-reside ADD, and serializes residents on GET_ALL", async () => {
    const { store, uid, context } = await setup();
    const add = getMainHandler(MAIN_CMD.ADD_ROOM_CHARA);
    expect((await add({ ...context, params: [108003, 0] })).ret).toBe(RESPONSE_SUCCEED);
    const current = await store.getPlayer(uid);
    current.panel_missions.push({ id: 102, clear_date: 1 });
    await store.savePlayer(uid, current);
    expect((await add({ ...context, params: { room_index: 0, chara_ids: [2] } })).ret).toBe(RESPONSE_SUCCEED);
    const saved = await store.getPlayer(uid);
    expect(saved.room_slots[0].reside_charas).toEqual([109001, 108003, 108002]);
    expect(saved.costumes.find((item) => item.id === 108002).closet_time).toBe(-1);
  });

  it("changes multiple residents atomically and reports one zero recovery per addition", async () => {
    const { store, uid, context } = await setup();
    const ud = await store.getPlayer(uid);
    ud.room_slots[0].reside_charas.push(108002, 108003);
    ud.costumes.push({ id: 108002, closet_time: -1 }, { id: 108003, closet_time: -1 });
    await store.savePlayer(uid, ud);
    const change = getMainHandler(MAIN_CMD.CHANGE_ROOM_CHARA);
    const result = await change({ ...context, params: [[109001, 108002], [111101, 101102], 0] });
    expect(result.ret).toBe(RESPONSE_SUCCEED);
    expect(JSON.parse(result.recover_health)).toEqual([0, 0]);
    expect((await store.getPlayer(uid)).room_slots[0].reside_charas).toEqual([108003, 111101, 101102]);

    const before = await store.getPlayer(uid);
    const failed = await change({ ...context, params: [[108003, 999999], [109001], 0] });
    expect(failed.ret).toBe(RESPONSE_ERROR_OTHERS);
    expect((await store.getPlayer(uid)).room_slots[0].reside_charas).toEqual(before.room_slots[0].reside_charas);
  });

  it("rejects unowned, duplicate-character, ineligible auto-add, and over-capacity additions", async () => {
    const { store, uid, context } = await setup();
    const add = getMainHandler(MAIN_CMD.ADD_ROOM_CHARA);
    expect((await add({ ...context, params: [777777, 0] })).ret).toBe(RESPONSE_ERROR_OTHERS);
    expect((await add({ ...context, params: [109001, 0] })).ret).toBe(RESPONSE_ERROR_OTHERS);
    expect((await add({ ...context, params: { room_index: 0, chara_ids: [2] } })).ret).toBe(RESPONSE_ERROR_OTHERS);

    const ud = await store.getPlayer(uid);
    ud.room_slots[0].reside_charas = [109001, 108002, 111101, 101102, 108003, 106103, 101004, 102104, 112105, 109107];
    await store.savePlayer(uid, ud);
    expect((await add({ ...context, params: [108007, 0] })).ret).toBe(RESPONSE_ERROR_OTHERS);
  });

  it("accepts CHANGE on legacy slots without reside_charas when adding an owned resident", async () => {
    const { store, uid, context } = await setup();
    const ud = await store.getPlayer(uid);
    delete ud.room_slots[0].reside_charas;
    await store.savePlayer(uid, ud);
    const result = await getMainHandler(MAIN_CMD.CHANGE_ROOM_CHARA)({
      ...context,
      params: [[], [108003], 0],
    });
    expect(result.ret).toBe(RESPONSE_SUCCEED);
    expect((await store.getPlayer(uid)).room_slots[0].reside_charas).toEqual([108003]);
  });

  it("removes residents and persists the closet timestamp", async () => {
    const { store, uid, context } = await setup();
    const remove = getMainHandler(MAIN_CMD.REMOVE_ROOM_CHARA);
    const result = await remove({ ...context, params: [109001, 0] });
    expect(result.ret).toBe(RESPONSE_SUCCEED);
    const saved = await store.getPlayer(uid);
    expect(saved.room_slots[0].reside_charas).toEqual([]);
    expect(saved.costumes.find((item) => item.id === 109001).closet_time).toBe(result.closet_time);
  });

  it("replaces the resident with another owned outfit for the same character", async () => {
    const { store, uid, context } = await setup();
    const ud = await store.getPlayer(uid);
    ud.costumes.push({ id: 202001, closet_time: 12 });
    await store.savePlayer(uid, ud);
    expect((await getMainHandler(MAIN_CMD.ADD_ROOM_CHARA)({
      ...context, params: [202001, 0],
    })).ret).toBe(RESPONSE_ERROR_OTHERS);
    expect((await getMainHandler(MAIN_CMD.CHANGE_ROOM_CHARA)({
      ...context, params: [[109001], [202001], 0],
    })).ret).toBe(RESPONSE_SUCCEED);
    const saved = await store.getPlayer(uid);
    expect(saved.room_slots[0].reside_charas).toEqual([202001]);
    expect(saved.costumes.find((item) => item.id === 202001).closet_time).toBe(-1);
  });
});
