// Progress and settings, kept as one JSON object under a single key.
//
// The stored data is read once, when the store is created, and every field is
// checked on the way in: anything missing or malformed becomes its default.
// After that the store answers from memory and writes the whole object back on
// every change. A storage that is absent, unreadable or refuses writes never
// throws to the caller; the session then simply runs from memory.

const KEY = 'lessons.v1';

// How often the player saves the position while a lesson plays.
export const SAVE_EVERY_MS = 5000;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanTime(t) {
  return typeof t === 'number' && Number.isFinite(t) && t > 0 ? t : 0;
}

function read(storage) {
  const state = { progress: Object.create(null), current: null, level: 1, installDismissed: false };
  let data;
  try {
    data = JSON.parse(storage.getItem(KEY));
  } catch {
    return state;
  }
  if (!isRecord(data)) return state;

  if (isRecord(data.progress)) {
    for (const [id, entry] of Object.entries(data.progress)) {
      if (isRecord(entry)) state.progress[id] = { t: cleanTime(entry.t), done: entry.done === true };
    }
  }
  if (typeof data.current === 'string') state.current = data.current;
  if (Number.isInteger(data.level) && data.level >= 1) state.level = data.level;
  state.installDismissed = data.installDismissed === true;
  return state;
}

function defaultStorage() {
  try {
    return globalThis.localStorage;   // the getter itself can throw when storage is blocked
  } catch {
    return null;
  }
}

export function createStore(storage = defaultStorage()) {
  const state = read(storage);

  function write() {
    try {
      storage.setItem(KEY, JSON.stringify(state));
    } catch {
      // Full, blocked or missing storage: keep going from memory.
    }
  }

  function progress(id) {
    const entry = state.progress[id];
    return entry ? { t: entry.t, done: entry.done } : { t: 0, done: false };
  }

  return {
    progress,

    // Keeps `done` as it was. A time that is not a number is ignored, so a bad
    // reading can never overwrite a good position.
    savePosition(id, t) {
      if (typeof t !== 'number' || !Number.isFinite(t)) return;
      state.progress[id] = { t: cleanTime(t), done: progress(id).done };
      write();
    },

    markDone(id) {
      state.progress[id] = { t: 0, done: true };
      write();
    },

    current: () => state.current,
    setCurrent(id) {
      state.current = typeof id === 'string' ? id : null;
      write();
    },

    level: () => state.level,
    setLevel(n) {
      if (!Number.isInteger(n) || n < 1) return;
      state.level = n;
      write();
    },

    installDismissed: () => state.installDismissed,
    dismissInstall() {
      state.installDismissed = true;
      write();
    },
  };
}

// Where to start a lesson: its saved position, or the beginning when that
// position is within 5 seconds of the end (or is not a usable time at all).
export function resumeTime(progress, seconds) {
  const t = cleanTime(progress?.t);
  return t >= seconds - 5 ? 0 : t;
}
