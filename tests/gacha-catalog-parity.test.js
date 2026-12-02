import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { gachaPool, gachaSetting } from "../src/domain/gachaCatalog.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const gameRoot = path.resolve(here, "../../game/game/squirrel/project");

describe("gacha catalog", () => {
  it("exposes the two real settings and purchase tiers in source order", () => {
    expect(gachaSetting(1)).toEqual({
      poolId: 10002,
      options: [
        { amount: 1, price: 150, currency: "rm" },
        { amount: 10, price: 1350, currency: "rm" },
      ],
    });
    expect(gachaSetting(2)).toEqual({
      poolId: 10001,
      options: [5000, 10000, 30000, 50000, 100000].map((price) => ({
        amount: 1,
        price,
        currency: "gm",
      })),
      step_reset_type: 3,
    });
    expect(gachaSetting(3)).toBeNull();
  });

  it("keeps every pool row, original order, and immutable data", () => {
    const happiness = gachaPool(10001);
    const aurora = gachaPool(10002);

    expect(happiness).toHaveLength(52);
    expect(aurora).toHaveLength(21);
    expect(aurora[0]).toEqual([4, 1104001, 1, 15, 5, 1]);
    expect(aurora[18]).toEqual([5, 3901, 1, 80, 3, 0]);
    expect(happiness[0]).toEqual([5, 101, 1, 15, 4, 1]);
    expect(happiness[45]).toEqual([5, 1703, 1, 15, 3, 0]);
    expect(happiness.every((row) => Object.isFrozen(row))).toBe(true);
    expect(Object.isFrozen(happiness)).toBe(true);
    expect(gachaPool(99999)).toBeNull();
  });

  it("reports source row totals and kind/flag counts per pool", () => {
    const counts = (rows) => rows.reduce((result, [kind, , , , , flag]) => {
      const key = `${kind}:${flag}`;
      result[key] = (result[key] ?? 0) + 1;
      return result;
    }, {});

    expect(counts(gachaPool(10001))).toEqual({ "5:1": 45, "5:0": 7 });
    expect(counts(gachaPool(10002))).toEqual({
      "4:1": 9,
      "5:1": 9,
      "5:0": 3,
    });
  });
});

describe("optional source parity", () => {
  const sourceAvailable =
    existsSync(path.join(gameRoot, "conf/gacha_items.conf.sq")) &&
    existsSync(path.join(gameRoot, "src/common/Constants.sk.sq"));

  it.skipIf(!sourceAvailable)(
    "matches all source rows and ITEM_TYPE values in source order",
    () => {
      const source = readFileSync(
        path.join(gameRoot, "conf/gacha_items.conf.sq"),
        "utf8",
      );
      const constants = readFileSync(
        path.join(gameRoot, "src/common/Constants.sk.sq"),
        "utf8",
      );
      const kindValues = Object.fromEntries(
        [...constants.matchAll(/const ITEM_TYPE_(COSTUME|FURNITURE) = (\d+);/g)]
          .map(([, kind, value]) => [kind, Number(value)]),
      );

      for (const poolId of [10001, 10002]) {
        const block = source.match(
          new RegExp(`gacha_items_settings\\[${poolId}\\][\\s\\S]*?items\\s*=\\s*\\[([\\s\\S]*?)\\];`),
        );
        expect(block, `missing source pool ${poolId}`).not.toBeNull();
        const sourceRows = [
          ...block[1].matchAll(
            /\{\s*kind\s*=\s*ITEM_TYPE_(COSTUME|FURNITURE),\s*id\s*=\s*(\d+),\s*num\s*=\s*(\d+),\s*rate\s*=\s*(\d+),\s*rank\s*=\s*(\d+),\s*flag\s*=\s*(\d+)\s*\}/g,
          ),
        ].map(([, kind, id, amount, rate, rank, flag]) => [
          kindValues[kind],
          Number(id),
          Number(amount),
          Number(rate),
          Number(rank),
          Number(flag),
        ]);

        expect(gachaPool(poolId)).toEqual(sourceRows);
      }
    },
    "game source checkout is missing",
  );
});
