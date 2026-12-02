import { describe, expect, it, vi } from "vitest";
import { gachaPool } from "../src/domain/gachaCatalog.js";
import { planNormalGacha } from "../src/domain/gachaDraw.js";

describe("planNormalGacha", () => {
  const pool = gachaPool(10002);
  const totalRate = pool.reduce((sum, [, , , rate]) => sum + rate, 0);

  it("selects the first and last cumulative-rate boundaries", () => {
    const first = vi.fn(() => 0);
    expect(planNormalGacha([1, 0], first).items).toEqual([pool[0]]);
    expect(first).toHaveBeenCalledWith(totalRate);

    const last = vi.fn(() => totalRate - 1);
    expect(planNormalGacha([1, 0], last).items).toEqual([pool.at(-1)]);
  });

  it("moves to the next row exactly at the first row's weight", () => {
    const draw = planNormalGacha([1, 0], (bound) => {
      expect(bound).toBe(totalRate);
      return pool[0][3];
    });
    expect(draw.items).toEqual([pool[1]]);
  });

  it("includes flag-zero rows in the draw pool", () => {
    const rowIndex = pool.findIndex(([, , , , , flag]) => flag === 0);
    const index = pool
      .slice(0, rowIndex)
      .reduce((sum, [, , , rate]) => sum + rate, 0);
    const draw = planNormalGacha([1, 0], () => index);
    expect(draw.items).toEqual([pool[rowIndex]]);
    expect(draw.items[0][5]).toBe(0);
  });

  it("plans ten independent draws with replacement and reports the ten-draw price", () => {
    const randomIndex = vi.fn(() => 0);
    const draw = planNormalGacha([1, 1], randomIndex);
    expect(draw).toEqual({
      price: 1350,
      currency: "rm",
      items: Array(10).fill(pool[0]),
    });
    expect(randomIndex).toHaveBeenCalledTimes(10);
    expect(randomIndex).toHaveBeenCalledWith(totalRate);
  });

  it("returns null for invalid params and never calls the RNG", () => {
    const randomIndex = vi.fn();
    for (const params of [
      null,
      [],
      [1],
      [1, 0, 1],
      [2, 0],
      [1, -1],
      [1, 2],
      [1, 0.5],
    ]) {
      expect(planNormalGacha(params, randomIndex)).toBeNull();
    }
    expect(randomIndex).not.toHaveBeenCalled();
  });

  it.each([-1, totalRate, 1.5, Number.NaN])(
    "throws RangeError when RNG returns invalid index %s",
    (value) => {
      expect(() => planNormalGacha([1, 0], () => value)).toThrow(RangeError);
    },
  );
});
