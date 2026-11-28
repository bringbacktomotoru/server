import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COSTUME_HEALTH_VALUES,
  WORK_ACTIONS,
  WORK_CHARACTERS,
  WORK_HEALTH_TABLES,
  WORK_SETTINGS,
} from "../src/domain/workCatalog.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const gameConf = path.resolve(here, "../../../game/game/squirrel/project/conf");
const settingsPath = path.join(gameConf, "costume_action.conf.sq");
const costumesPath = path.join(gameConf, "costumes.conf.sq");
const healthPath = path.join(gameConf, "costume_health.conf.sq");
const clientSourcesExist =
  fs.existsSync(settingsPath) && fs.existsSync(costumesPath) && fs.existsSync(healthPath);
const typeIds = { ITEM_TYPE_FREERM: 2, ITEM_TYPE_GM: 3, ITEM_TYPE_FURNITURE: 5, ITEM_TYPE_MOTION: 9 };

function parseBlocks(text, prefix) {
  return [...text.matchAll(new RegExp(`^${prefix}\\[(\\d+)\\]\\s*<-[^\\n]*\\n([\\s\\S]*?)^\\}\\)`, "gm"))];
}

describe.skipIf(!clientSourcesExist)("work catalog parity with game/ client configuration", () => {
  it("matches every shipped action preset and weighted reward row", () => {
    const source = fs.readFileSync(settingsPath, "utf8");
    const blocks = parseBlocks(source, "costume_action_settings");
    expect(blocks).toHaveLength(57);
    for (const [, id, body] of blocks) {
      const setting = WORK_SETTINGS[id];
      expect(setting, `missing action preset ${id}`).toBeDefined();
      for (const [key, sourceKey] of [
        ["time", "time"],
        ["health", "use_health"],
        ["gm", "reward_gm"],
        ["costumeExp", "costume_exp"],
        ["roomExp", "room_exp"],
      ]) {
        expect(setting[key], `${id}.${key}`).toBe(Number(body.match(new RegExp(`\\b${sourceKey}\\s*=\\s*(\\d+)`))?.[1]));
      }
      const rewards = [...body.matchAll(
        /\{\s*kind\s*=\s*(ITEM_TYPE_[A-Z]+)\s*,\s*id\s*=\s*(-?\d+)\s*,\s*num\s*=\s*(-?\d+)\s*,\s*rate\s*=\s*(-?\d+)\s*,\s*rank\s*=\s*(-?\d+)\s*\}/g,
      )].map(([, kind, idValue, num, rate, rank]) => [
        typeIds[kind],
        Number(idValue),
        Number(num),
        Number(rate),
        Number(rank),
      ]);
      expect(setting.rewards, `reward rows for preset ${id}`).toEqual(rewards);
    }
  });

  it("matches all costume action indices, character IDs and health tables", () => {
    const source = fs.readFileSync(costumesPath, "utf8");
    const blocks = parseBlocks(source, "costume_settings");
    expect(blocks).toHaveLength(289);
    for (const [, id, body] of blocks) {
      const actions = body.match(/\bactions\s*=\s*\[([^\]]*)\]/);
      expect(WORK_ACTIONS[id], `actions for costume ${id}`).toEqual(
        actions?.[1].split(",").map((value) => Number(value.trim())) ?? [],
      );
      expect(WORK_CHARACTERS[id], `character for costume ${id}`).toBe(
        Number(body.match(/\bchara_id\s*=\s*(\d+)/)?.[1]),
      );
      expect(WORK_HEALTH_TABLES[id], `health table for costume ${id}`).toBe(
        Number(body.match(/\bhealth_table_id\s*=\s*(\d+)/)?.[1]),
      );
    }
  });

  it("matches both health arrays used by the client", () => {
    const source = fs.readFileSync(healthPath, "utf8");
    const arrays = [...source.matchAll(/\[([\d,\s]+)\]/g)].map(([, values]) =>
      values.split(",").map((value) => Number(value.trim())).filter(Number.isFinite),
    );
    expect(COSTUME_HEALTH_VALUES).toEqual(arrays);
  });
});
