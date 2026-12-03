import { EPOCH_201511 } from "../constants.js";
import { gachaPool, gachaSetting } from "./gachaCatalog.js";

const JST_OFFSET_SEC = 9 * 3600;

function jstDate(serverTime) {
  return new Date((Math.trunc(Number(serverTime)) + EPOCH_201511 + JST_OFFSET_SEC) * 1000);
}

export function isOtherDay(t1, t2) {
  if (t1 < 0) return true;
  const d1 = jstDate(t1);
  const d2 = jstDate(t2);
  return (
    d1.getUTCFullYear() !== d2.getUTCFullYear() ||
    d1.getUTCMonth() !== d2.getUTCMonth() ||
    d1.getUTCDate() !== d2.getUTCDate()
  );
}

export function isOtherMonth(t1, t2) {
  if (t1 < 0) return true;
  const d1 = jstDate(t1);
  const d2 = jstDate(t2);
  return d1.getUTCFullYear() !== d2.getUTCFullYear() || d1.getUTCMonth() !== d2.getUTCMonth();
}

export function cryptoRandomIndex(bound) {
  if (!Number.isInteger(bound) || bound <= 0) {
    throw new RangeError("bound must be a positive integer");
  }
  const limit = Math.floor(0x100000000 / bound) * bound;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % bound;
  }
}

function drawFromPool(pool, amount, randomIndex) {
  if (typeof randomIndex !== "function") {
    throw new TypeError("randomIndex must be a function");
  }
  const totalRate = pool.reduce((total, [, , , rate]) => total + rate, 0);
  const items = [];
  for (let draw = 0; draw < amount; draw += 1) {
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
  return items;
}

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

  return {
    price: option.price,
    currency: option.currency,
    items: drawFromPool(pool, option.amount, randomIndex),
  };
}

export function getEffectiveStepCount(gachaRecord, resetType, now, version = 1) {
  if (!gachaRecord || Number(gachaRecord.gacha_version) !== version) return 0;
  const lastTime = Number(gachaRecord.step_last_time ?? -1);
  if (lastTime < 0) return 0;
  if (resetType === 1 && isOtherDay(lastTime, now)) return 0;
  if (resetType === 3 && isOtherMonth(lastTime, now)) return 0;
  return Math.max(0, Math.trunc(Number(gachaRecord.count ?? 0)));
}

/**
 * Plans a step-up gacha draw (gid=2 Happiness Gacha) using persisted GachaData.
 */
export function planStepGacha(gid, gachaRecord, now, randomIndex) {
  if (!Number.isInteger(gid) || gid !== 2) return null;
  const setting = gachaSetting(gid);
  const pool = setting && gachaPool(setting.poolId);
  if (!setting?.options?.length || !pool?.length) return null;

  const version = 1;
  const stepCount = getEffectiveStepCount(gachaRecord, setting.step_reset_type ?? 0, now, version);
  const stepIndex = Math.min(stepCount, setting.options.length - 1);
  const option = setting.options[stepIndex];

  return {
    gid,
    version,
    stepCount,
    price: option.price,
    currency: option.currency,
    items: drawFromPool(pool, option.amount, randomIndex),
  };
}

/**
 * Plans a limit gacha draw if the gacha setting defines limit_price.
 */
export function planLimitGacha(gid, gachaRecord, now, randomIndex) {
  if (!Number.isInteger(gid)) return null;
  const setting = gachaSetting(gid);
  const limitInfo = setting?.limit_price;
  const pool = setting && gachaPool(setting.poolId);
  if (!limitInfo || !pool?.length) return null;

  const version = 1;
  const sameVersion = gachaRecord && Number(gachaRecord.gacha_version) === version;
  const limitCount = sameVersion
    ? (limitInfo.daily === 1 && isOtherDay(Number(gachaRecord.limit_last_time ?? -1), now)
        ? 0
        : Math.max(0, Math.trunc(Number(gachaRecord.limit_count ?? 0))))
    : 0;
  if (limitInfo.limit >= 0 && limitCount >= limitInfo.limit) return null;

  return {
    gid,
    version,
    price: limitInfo.price,
    currency: limitInfo.type === 1 ? "gm" : "rm",
    daily: limitInfo.daily === 1,
    items: drawFromPool(pool, limitInfo.num ?? 1, randomIndex),
  };
}
