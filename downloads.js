// Download queue. Fetches each lesson's audio whole, checks it, and keeps it in Cache Storage
// under its URL. Only complete, verified files are ever written, so "saved" always means playable.

const CACHE_NAME = 'audio-v1';
const RETRY_AFTER_MS = 2000;
const REPORT_EVERY_MS = 250;

/** Absolute URL of a lesson's audio. `base` may itself be relative to the page. */
export function urlFor(base, lesson) {
  return new URL(lesson.file, new URL(base, globalThis.location?.href)).href;
}

/**
 * @param {object} options
 * @param {string} options.base            audio base URL, from lessons.json
 * @param {CacheStorage} [options.caches]  defaults to globalThis.caches, looked up when first needed
 * @param {typeof fetch} [options.fetch]   defaults to globalThis.fetch
 * @param {StorageManager} [options.storage] defaults to navigator.storage
 * @param {() => void} options.onChange    saved() or status() changed
 * @param {(kind: 'network' | 'space') => void} options.onError  the queue stopped by itself
 * @param {(ms: number) => Promise<void>} [options.sleep]  the wait before a retry (tests replace it)
 * @param {() => number} [options.now]     millisecond clock for throttling progress reports
 */
export function createDownloads({
  base,
  caches,
  fetch,
  storage,
  onChange,
  onError,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => performance.now(),
}) {
  let saved = new Set(); // ids whose file is in the cache
  const status = new Map(); // id -> DownloadStatus, for queued and downloading lessons only
  let queue = []; // lessons still to fetch; the head is the one in flight
  let job = null; // the running pass over the queue, or null when idle
  let writes = 0; // goes up whenever the cache gains or loses a file
  let askedToPersist = false;

  const openCache = () => (caches ?? globalThis.caches).open(CACHE_NAME);
  // Called bare on purpose: the browser's fetch rejects any `this` other than the window.
  const request = (url, init) => (fetch ? fetch(url, init) : globalThis.fetch(url, init));

  async function refresh(lessons) {
    try {
      let found;
      let seen;
      do {
        // A download or removal that lands while the cache is being listed makes the list stale.
        seen = writes;
        const cache = await openCache();
        const urls = new Set((await cache.keys()).map((entry) => entry.url));
        found = new Set(
          lessons.filter((lesson) => urls.has(urlFor(base, lesson))).map((lesson) => lesson.id),
        );
      } while (seen !== writes);
      saved = found;
    } catch {
      // No Cache Storage, or it refused: keep what is known rather than stop the app opening.
    }
    return saved;
  }

  function enqueue(lessons) {
    let added = false;
    for (const lesson of lessons) {
      if (saved.has(lesson.id) || status.has(lesson.id)) continue;
      status.set(lesson.id, { state: 'queued' });
      queue.push(lesson);
      added = true;
    }
    if (!added) return;
    askToPersist();
    if (job) onChange();
    else start(); // announces the change itself, once the head is marked as downloading
  }

  function askToPersist() {
    if (askedToPersist) return;
    askedToPersist = true;
    try {
      const manager = storage ?? globalThis.navigator?.storage;
      Promise.resolve(manager?.persist?.()).catch(() => {});
    } catch {
      // The answer does not matter; downloading goes ahead either way.
    }
  }

  function start() {
    const mine = { controller: null, told: 0 };
    job = mine;
    run(mine).catch((error) => {
      // Only a throwing callback gets here. Leave the queue usable, and the error visible.
      if (job === mine) clear();
      throw error;
    });
  }

  function clear() {
    job = null;
    queue = [];
    status.clear();
  }

  function cancel() {
    if (!job) return;
    job.controller?.abort();
    clear();
    onChange();
  }

  // After every await, `job !== mine` means cancel() was called (and a new pass may have begun),
  // so this pass must stop without touching the queue.
  async function run(mine) {
    while (queue.length) {
      const lesson = queue[0];
      begin(lesson, mine);
      let result = await attempt(lesson, mine);
      if (job === mine && result === 'network') {
        begin(lesson, mine); // what had arrived is thrown away
        await sleep(RETRY_AFTER_MS);
        if (job === mine) result = await attempt(lesson, mine);
      }
      if (job !== mine) return;
      if (result !== 'saved') {
        clear();
        onChange();
        onError(result);
        return;
      }
    }
    job = null;
  }

  function begin(lesson, mine) {
    status.set(lesson.id, { state: 'downloading', loaded: 0, total: lesson.bytes });
    mine.told = now();
    onChange();
  }

  /** One try at one lesson. Resolves to 'saved', 'network' or 'space'; never rejects. */
  async function attempt(lesson, mine) {
    const controller = new AbortController();
    mine.controller = controller;
    const url = urlFor(base, lesson);

    let blob = null;
    try {
      blob = await receive(url, lesson, mine, controller.signal);
    } catch {
      // A dropped connection, an abort and a body that breaks off are all the same here.
    }
    controller.abort(); // lets go of a response that was turned down part-way
    if (!blob || job !== mine) return 'network';

    try {
      const cache = await openCache();
      await cache.put(
        url,
        new Response(blob, {
          headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(blob.size) },
        }),
      );
    } catch (error) {
      return error?.name === 'QuotaExceededError' ? 'space' : 'network';
    }

    // The file is on the phone, so it counts even if cancel() arrived during the write.
    saved.add(lesson.id);
    writes++;
    if (job === mine) {
      queue.shift();
      status.delete(lesson.id);
    }
    onChange();
    return 'saved';
  }

  /** The lesson's bytes as a Blob, or null unless the response is ok, audio, and exactly the right size. */
  async function receive(url, lesson, mine, signal) {
    const response = await request(url, { signal, cache: 'no-store' });
    const type = response.headers.get('Content-Type') ?? '';
    if (!response.ok || !type.trim().toLowerCase().startsWith('audio/') || !response.body) return null;

    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (job !== mine) return null;
      loaded += value.byteLength;
      if (loaded > lesson.bytes) return null;
      chunks.push(value);
      status.set(lesson.id, { state: 'downloading', loaded, total: lesson.bytes });
      const t = now();
      if (t - mine.told >= REPORT_EVERY_MS) {
        mine.told = t;
        onChange();
      }
    }
    return loaded === lesson.bytes ? new Blob(chunks, { type: 'audio/mpeg' }) : null;
  }

  async function remove(lesson) {
    const cache = await openCache();
    await cache.delete(urlFor(base, lesson));
    writes++;
    if (saved.delete(lesson.id)) onChange();
  }

  async function blob(lesson) {
    let hit;
    try {
      const cache = await openCache();
      hit = await cache.match(urlFor(base, lesson));
    } catch {
      return null;
    }
    if (hit) return hit.blob();
    // The browser may clear files behind our back; stop calling this one saved.
    if (saved.delete(lesson.id)) {
      writes++;
      onChange();
    }
    return null;
  }

  return {
    refresh,
    /** Live view: read it, do not modify it. */
    saved: () => saved,
    /** Live view: read it, do not modify it. */
    status: () => status,
    enqueue,
    cancel,
    remove,
    blob,
  };
}
