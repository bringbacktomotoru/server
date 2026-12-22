import { describe, expect, it, vi } from "vitest";
import { serializeUserdata } from "../src/domain/userData.js";
import { ensureHandlersRegistered, getMainHandler } from "../src/handlers/index.js";
import { MemoryStore } from "../src/storage/memoryStore.js";
import { MAIN_CMD } from "../src/constants.js";

const uid = "mail-regression";
const config = { debugMode: false };

async function call(store, cmd, params = null) {
  return getMainHandler(cmd)({ store, uid, params, config });
}

describe("mail persistence and client protocol", () => {
  it("returns stored messages only and serializes all MailData fields in order", async () => {
    ensureHandlersRegistered();
    const store = new MemoryStore();
    const mail = {
      mail_id: 451,
      limit_time: 123456,
      message_type: 7,
      title: "Stored title",
      message: "Stored sender/message",
      item_kind: 3,
      item_id: 27,
      item_amount: 12,
      item_target_id: 9,
      is_read: false,
      has_item: true,
    };
    await store.savePlayer(uid, { version: 3, friend_code: 100000001, mails: [mail] });
    const saveSpy = vi.spyOn(store, "savePlayer");

    expect((await call(store, MAIN_CMD.RECEIVE_NEW_MAIL)).mails).toEqual([mail]);
    expect(saveSpy).not.toHaveBeenCalled();
    const flat = serializeUserdata({
      friend_code: 100000001,
      mails: [mail],
    });
    const idIndex = flat.indexOf(451);
    expect(flat.slice(idIndex, idIndex + 11)).toEqual([
      451, 123456, 7, "Stored title", "Stored sender/message", 3, 27, 12, 9, false, true,
    ]);
  });

  it("persists read state, credits GM once, replays within 600s without double-credit, and stops after 600s", async () => {
    ensureHandlersRegistered();
    const store = new MemoryStore();
    const mail = {
      mail_id: 451, limit_time: 123456, message_type: 7, title: "T", message: "M",
      item_kind: 3, item_id: 27, item_amount: 12, item_target_id: 9,
      is_read: false, has_item: true,
    };
    await store.savePlayer(uid, { version: 3, friend_code: 100000001, gmoney: 5000, mails: [mail] });

    await call(store, MAIN_CMD.SET_READ_MAIL_FLAG, 451);
    expect((await store.getPlayer(uid)).mails[0].is_read).toBe(true);
    const claimed = await call(store, MAIN_CMD.RECEIVE_MAIL_ITEM, 451);
    expect(claimed.reward).toBe("[451,3,27,12,9]");
    expect((await store.getPlayer(uid)).gmoney).toBe(5012);

    // Immediate replay returns the same reward tuple without crediting again.
    expect((await call(store, MAIN_CMD.RECEIVE_MAIL_ITEM, 451)).reward).toBe("[451,3,27,12,9]");
    expect((await store.getPlayer(uid)).gmoney).toBe(5012);

    // After the 600s idempotent replay window expires, returns "".
    const current = await store.getPlayer(uid);
    current.mails[0].claimed_at -= 601;
    await store.savePlayer(uid, current);
    expect((await call(store, MAIN_CMD.RECEIVE_MAIL_ITEM, 451)).reward).toBe("");

    const saved = (await store.getPlayer(uid)).mails[0];
    expect(saved).toMatchObject({ has_item: false, is_read: true, item_amount: 12, item_id: 27 });
  });

  it("claims and deletes only eligible entries in the requested index range", async () => {
    ensureHandlersRegistered();
    const store = new MemoryStore();
    await store.savePlayer(uid, {
      version: 3, friend_code: 100000001,
      mails: [
        { mail_id: 1, item_kind: 1, item_id: 5, item_amount: 2, has_item: true },
        { mail_id: 2, item_kind: 1, item_id: 6, item_amount: 3, has_item: true },
        { mail_id: 3, item_amount: 0, has_item: false },
      ],
    });
    const batch = await call(store, MAIN_CMD.RECEIVE_ALL_MAIL_ITEM, { start_idx: 1, end_idx: 2 });
    expect(batch.rewards).toEqual(['[2,1,6,3,0,1]']);
    expect((await store.getPlayer(uid)).mails[1].has_item).toBe(false);
    const deleted = await call(store, MAIN_CMD.DELETE_MAILS, { start_idx: 0, end_idx: 2 });
    expect(deleted.idxes).toEqual([2, 1]);
    expect((await store.getPlayer(uid)).mails.map((m) => m.mail_id)).toEqual([1]);
  });
});
