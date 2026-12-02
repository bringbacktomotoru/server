import { gachaPool, gachaSetting } from "./gachaCatalog.js";

/**
 * Plans a normal (non-step) gacha draw without applying it to player state.
 * Selection intentionally follows the helper's cumulative-rate read: choose
 * the first row whose accumulated weight is greater than the random index.
 * This describes the helper behavior, not a claim about the original server.
 */
export function planNormalGacha(params, randomIndex) {
  if (
    !Array.isArray(params) ||
    params.length !== 2 ||
    params[0] !== 1 ||
    !Number.isInteger(params[1]) ||
    params[1] < 0 ||
    params[1] > 1
  ) {
    return null;
  }

  const setting = gachaSetting(params[0]);
  const option = setting?.options[params[1]];
  const pool = setting && gachaPool(setting.poolId);
  if (!option || !pool?.length) return null;
  if (typeof randomIndex !== "function") {
    throw new TypeError("randomIndex must be a function");
  }

  const totalRate = pool.reduce((total, [, , , rate]) => total + rate, 0);
  const items = [];
  for (let draw = 0; draw < option.amount; draw += 1) {
    const index = randomIndex(totalRate);
    if (!Number.isInteger(index) || index < 0 || index >= totalRate) {
      throw new RangeError(`random index must be an integer from 0 to ${totalRate - 1}`);
    }

    let cumulativeRate = 0;
    let selected;
    for (const row of pool) {
      cumulativeRate += row[3];
      if (cumulativeRate > index) {
        selected = row;
        break;
      }
    }
    items.push(selected);
  }

  return { price: option.price, currency: option.currency, items };
}
