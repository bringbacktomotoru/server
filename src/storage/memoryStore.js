/**
 * In-memory persistence store implementing the same async interface as SqlStore.
 * Used for unit/E2E tests and zero-config local runs.
 */

export class MemoryStore {
  constructor() {
    this.players = new Map();
    this.playerSnapshots = new WeakMap();
    this.takeoverCodes = new Map();
    this.configs = new Map();
    this.reports = [];
  }

  async getPlayer(uuid) {
    const raw = this.players.get(uuid);
    if (!raw) return null;
    const player = JSON.parse(raw);
    this.playerSnapshots.set(player, { uuid, raw });
    return player;
  }

  async getPlayerWithRevision(uuid) {
    const userData = await this.getPlayer(uuid);
    return userData ? { userData, revision: this.playerSnapshots.get(userData).raw } : null;
  }

  async compareAndSwapPlayer(uuid, revision, userData) {
    if (this.players.get(uuid) !== revision) return false;
    const raw = JSON.stringify(userData);
    this.players.set(uuid, raw);
    this.playerSnapshots.set(userData, { uuid, raw });
    return true;
  }

  async savePlayer(uuid, userData) {
    const serialized = JSON.stringify(userData);
    const snapshot = userData && this.playerSnapshots.get(userData);
    if (snapshot?.uuid === uuid) {
      if (this.players.get(uuid) !== snapshot.raw) {
        throw new Error(`Concurrent player update for ${uuid}`);
      }
    }
    this.players.set(uuid, serialized);
    if (userData && typeof userData === "object") {
      this.playerSnapshots.set(userData, { uuid, raw: serialized });
    }
  }

  async deletePlayer(uuid) {
    return this.players.delete(uuid);
  }

  async saveTakeoverCode(code, entry) {
    this.takeoverCodes.set(code, { ...entry });
  }

  async getTakeoverCode(code) {
    const entry = this.takeoverCodes.get(code);
    if (!entry) return null;
    const now = Math.floor(Date.now() / 1000);
    if (entry.expiresAt < now) {
      this.takeoverCodes.delete(code);
      return null;
    }
    return { ...entry };
  }

  async deleteTakeoverCode(code) {
    this.takeoverCodes.delete(code);
  }

  async getConfig(key) {
    return this.configs.has(key) ? structuredClone(this.configs.get(key)) : null;
  }

  async setConfig(key, value) {
    this.configs.set(key, structuredClone(value));
  }

  async saveReport(uuid, cmd, payload) {
    this.reports.push({
      uuid: uuid ?? null,
      cmd: cmd ?? null,
      payload: structuredClone(payload),
      createdAt: Math.floor(Date.now() / 1000),
    });
  }

  async ping() {
    return true;
  }
}
