const DB_NAME = 'vice-horizon';
const DB_VERSION = 1;
const STORE_NAME = 'saves';
const PRIMARY_KEY = 'primary';
const LOCAL_KEY = 'vice-horizon-save-v4';
const LEGACY_LOCAL_KEYS = ['vice-horizon-save-v3', 'vice-horizon-save-v2'];
export const SAVE_SCHEMA_VERSION = 4;

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function isValidSave(value) {
  return Boolean(value && typeof value === 'object' && value.schemaVersion === SAVE_SCHEMA_VERSION);
}

const migrations = {
  1: (save) => ({
    ...save,
    schemaVersion: 2,
    checkpoint: save.checkpoint ?? 'legacy',
    career: save.career ?? {
      level: 1,
      xp: 0,
      completedContracts: 0,
      failedContracts: 0,
      completedRaces: 0,
      raceWins: 0,
      bestRaceTime: 0,
      totalEarned: 0,
      totalSpent: 0,
      upgrades: { engine: 0, tires: 0, brakes: 0 },
    },
  }),
  2: (save) => ({
    ...save,
    schemaVersion: 3,
    environment: save.environment ?? { timeOfDay: 14.6, weather: 'clear', weatherTimer: 125 },
    weapon: save.weapon?.inventory ? save.weapon : {
      id: 'pistol',
      equipped: Boolean(save.weapon?.equipped),
      inventory: {
        pistol: { ammo: save.weapon?.ammo ?? 12, reserve: save.weapon?.reserve ?? 72 },
        smg: { ammo: 24, reserve: 96 },
      },
    },
  }),
  3: (save) => ({
    ...save,
    schemaVersion: 4,
    appearance: save.appearance ?? {
      head: 'coast-casual',
      top: 'coast-casual',
      outer: 'none',
      bottom: 'coast-casual',
      shoes: 'coast-casual',
      accessory: 'shades',
    },
    wardrobeUnlocks: save.wardrobeUnlocks ?? [
      'outer:none',
      'outer:neon-shell',
      'accessory:none',
      'accessory:shades',
      'accessory:chain',
    ],
    colorwayId: save.colorwayId ?? 'original',
    police: save.police ?? {
      phase: save.heat?.level > 0 ? 'pursuit' : 'clear',
      searchTimer: 0,
      searchDuration: 0,
      searchCenter: null,
      lastKnown: null,
      searchRadius: 58,
      bustedCount: 0,
    },
    map: save.map ?? { waypoint: null, filter: 'all' },
    settings: save.settings ?? {},
    interior: save.interior ?? { lastId: null },
  }),
};

function migrateSave(value) {
  if (!value || typeof value !== 'object') return null;
  let save = clone(value);
  while (Number(save.schemaVersion) < SAVE_SCHEMA_VERSION) {
    const migration = migrations[save.schemaVersion];
    if (!migration) return null;
    save = migration(save);
  }
  return isValidSave(save) ? save : null;
}

/**
 * Versioned save storage with a synchronous localStorage mirror.
 *
 * IndexedDB is the primary store, but mobile browsers may terminate the page
 * immediately after pagehide. The localStorage mirror is written first so a
 * checkpoint is never lost while waiting for an IndexedDB transaction.
 */
export class SaveStore {
  constructor() {
    this.dbPromise = null;
  }

  openDatabase() {
    if (!('indexedDB' in window)) return Promise.resolve(null);
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve) => {
      let request;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch {
        resolve(null);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    });
    return this.dbPromise;
  }

  readLocal() {
    let newest = null;
    for (const key of [LOCAL_KEY, ...LEGACY_LOCAL_KEYS]) {
      try {
        const raw = window.localStorage.getItem(key);
        if (!raw) continue;
        const parsed = migrateSave(JSON.parse(raw));
        if (parsed && (!newest || (parsed.savedAt ?? 0) > (newest.savedAt ?? 0))) newest = parsed;
      } catch {
        // Try the next storage mirror.
      }
    }
    return newest;
  }

  writeLocal(save) {
    try {
      window.localStorage.setItem(LOCAL_KEY, JSON.stringify(save));
      return true;
    } catch {
      return false;
    }
  }

  async readDatabase() {
    const db = await this.openDatabase();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const transaction = db.transaction(STORE_NAME, 'readonly');
        const request = transaction.objectStore(STORE_NAME).get(PRIMARY_KEY);
        request.onsuccess = () => resolve(migrateSave(request.result));
        request.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async read() {
    const [databaseSave, localSave] = await Promise.all([
      this.readDatabase().catch(() => null),
      Promise.resolve(this.readLocal()),
    ]);
    if (!databaseSave) return clone(localSave);
    if (!localSave) return clone(databaseSave);
    return clone((localSave.savedAt ?? 0) > (databaseSave.savedAt ?? 0) ? localSave : databaseSave);
  }

  async write(save) {
    if (!isValidSave(save)) throw new Error('Refusing to write an incompatible save schema.');
    const record = clone(save);
    record.savedAt = Date.now();
    const localWritten = this.writeLocal(record);
    const db = await this.openDatabase();
    if (!db) {
      if (!localWritten) throw new Error('Browser storage is unavailable.');
      return record;
    }
    const databaseWritten = await new Promise((resolve) => {
      try {
        const transaction = db.transaction(STORE_NAME, 'readwrite');
        transaction.objectStore(STORE_NAME).put(record, PRIMARY_KEY);
        transaction.oncomplete = () => resolve(true);
        transaction.onerror = () => resolve(false);
        transaction.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    if (!databaseWritten && !localWritten) throw new Error('Browser storage is unavailable.');
    return record;
  }

  async clear() {
    try {
      window.localStorage.removeItem(LOCAL_KEY);
      for (const key of LEGACY_LOCAL_KEYS) window.localStorage.removeItem(key);
    } catch {
      // Storage can be disabled in private mode.
    }
    const db = await this.openDatabase();
    if (!db) return;
    await new Promise((resolve) => {
      try {
        const transaction = db.transaction(STORE_NAME, 'readwrite');
        transaction.objectStore(STORE_NAME).delete(PRIMARY_KEY);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => resolve();
        transaction.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}

export function saveSummary(save) {
  if (!isValidSave(save)) return null;
  return {
    savedAt: save.savedAt ?? 0,
    playTime: save.playTime ?? 0,
    cash: save.cash ?? 0,
    level: save.career?.level ?? 1,
    xp: save.career?.xp ?? 0,
    completedContracts: save.career?.completedContracts ?? 0,
    checkpoint: save.checkpoint ?? 'manual',
  };
}
