// The one <audio> element: which lesson is in it, where it is, and keeping that
// place safe. A lesson is played from a blob read out of the download cache, so
// nothing here needs a connection.

import { resumeTime, SAVE_EVERY_MS } from './store.js';

const SKIP_SECONDS = 10;
// The longest the browser waits between two `timeupdate` events while playing.
// The periodic save allows for it, so two saves are never more than
// SAVE_EVERY_MS apart.
const TICK_MS = 250;

/**
 * @param {object} options
 * @param {HTMLAudioElement} options.audio
 * @param {object} options.store        from createStore
 * @param {object} options.downloads    from createDownloads
 * @param {(lesson: object) => { prev: object|null, next: object|null, level: object }} options.neighbours
 * @param {() => void} options.onChange lesson, playing, time or duration changed
 */
export function createPlayer({ audio, store, downloads, neighbours, onChange }) {
  let lesson = null;
  let objectUrl = null;
  let loads = 0;         // goes up with every load and unload; an older load that sees a newer number gives up
  let ready = false;     // the file is open and stands at the resume position; only then is its time worth saving
  let wantPlay = false;  // asked to play before the file was open
  let savedAt = 0;

  const session = globalThis.navigator?.mediaSession ?? null;
  const trackIds = { previoustrack: null, nexttrack: null };   // the lesson each lock-screen button leads to

  const now = () => performance.now();

  function time() {
    if (!lesson) return 0;
    return ready ? audio.currentTime : resumeTime(store.progress(lesson.id), lesson.seconds);
  }

  function duration() {
    if (!lesson) return 0;
    return ready && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : lesson.seconds;
  }

  function playing() {
    if (!lesson) return false;
    return ready ? !audio.paused : wantPlay;
  }

  // Never before the resume seek: until then the element reads 0:00, and
  // writing that down would lose her place.
  function save() {
    if (!lesson || !ready || audio.ended) return;
    store.savePosition(lesson.id, audio.currentTime);
    savedAt = now();
  }

  function start() {
    if (!lesson) return;
    wantPlay = true;
    // A refused or interrupted start leaves the element paused; the screen only has to catch up.
    Promise.resolve(audio.play()).catch(() => onChange());
  }

  async function load(next, { play = false } = {}) {
    const mine = ++loads;
    if (lesson && lesson.id === next.id) {   // already in the element: keep its place, do not reopen it
      if (play && !playing()) start();
      onChange();
      return true;
    }

    const blob = await downloads.blob(next);
    if (mine !== loads || !blob) return false;

    save();   // the lesson being left keeps its place
    ready = false;
    wantPlay = play;
    audio.pause();
    const previousUrl = objectUrl;
    objectUrl = URL.createObjectURL(blob);
    lesson = next;
    audio.src = objectUrl;   // the rest happens on `loadedmetadata`
    if (previousUrl) URL.revokeObjectURL(previousUrl);
    store.setCurrent(next.id);
    describe();
    onChange();
    return true;
  }

  function unload() {
    ++loads;   // a load still reading its file must not bring a lesson back
    if (!lesson) return;
    save();
    ready = false;
    wantPlay = false;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    lesson = null;
    store.setCurrent(null);
    describe();
    onChange();
  }

  function toggle() {
    if (!lesson) return;
    if (playing()) {
      wantPlay = false;
      audio.pause();
    } else {
      start();
    }
    onChange();
  }

  function seekTo(t) {
    if (!lesson || !Number.isFinite(t)) return;
    const target = Math.min(Math.max(t, 0), duration());
    if (ready) audio.currentTime = target;
    else store.savePosition(lesson.id, target);   // the file is not open yet; it will open here
    onChange();
  }

  function seekBy(delta) {
    seekTo(time() + delta);
  }

  // ---- Lock screen and headset buttons ----

  function handle(action, handler) {
    try {
      session.setActionHandler(action, handler);
    } catch {
      // This browser does not know the action.
    }
  }

  function describe() {
    if (!session) return;
    try {
      session.metadata = lesson
        ? new MediaMetadata({
            title: lesson.title,
            artist: neighbours(lesson).level.title,
            album: 'Spanish',
            artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
          })
        : null;
      if (!lesson) session.setPositionState?.();
    } catch {
      // Without metadata the lock screen shows the page title; playback is unaffected.
    }
    tracks();
  }

  // Previous and next exist only while that lesson is on the phone.
  function tracks() {
    if (!session) return;
    const { prev, next } = lesson ? neighbours(lesson) : { prev: null, next: null };
    track('previoustrack', prev);
    track('nexttrack', next);
  }

  function track(action, target) {
    const id = target && downloads.saved().has(target.id) ? target.id : null;
    if (trackIds[action] === id) return;
    trackIds[action] = id;
    handle(action, id ? () => { load(target, { play: true }).catch(() => {}); } : null);
  }

  function position() {
    if (!session?.setPositionState || !lesson || !ready) return;
    try {
      const length = duration();
      session.setPositionState({
        duration: length,
        playbackRate: audio.playbackRate || 1,
        position: Math.min(Math.max(audio.currentTime, 0), length),
      });
    } catch {
      // A duration the browser will not take; the lock screen goes without a position.
    }
  }

  if (session) {
    handle('play', () => start());
    handle('pause', () => { wantPlay = false; audio.pause(); });
    handle('seekbackward', () => seekBy(-SKIP_SECONDS));
    handle('seekforward', () => seekBy(SKIP_SECONDS));
  }

  // ---- The element's own events ----

  audio.addEventListener('loadedmetadata', () => {
    if (!lesson || ready) return;
    const length = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : lesson.seconds;
    const t = resumeTime(store.progress(lesson.id), length);
    if (t > 0) audio.currentTime = t;
    ready = true;
    savedAt = now();
    position();
    if (wantPlay) start();
    onChange();
  });

  audio.addEventListener('timeupdate', () => {
    if (!lesson || !ready) return;
    if (now() - savedAt >= SAVE_EVERY_MS - TICK_MS) save();
    tracks();
    onChange();
  });

  for (const type of ['pause', 'seeked']) {
    audio.addEventListener(type, () => {
      save();
      position();
      onChange();
    });
  }

  for (const type of ['play', 'playing']) {
    audio.addEventListener(type, () => {
      position();
      onChange();
    });
  }

  audio.addEventListener('durationchange', () => onChange());

  // The end: marked done, stopped, and rewound so that play starts it over.
  // The next lesson is not started.
  audio.addEventListener('ended', () => {
    if (!lesson || !ready) return;
    wantPlay = false;
    store.markDone(lesson.id);
    audio.currentTime = 0;
    position();
    onChange();
  });

  audio.addEventListener('error', () => {
    if (!lesson) return;
    wantPlay = false;
    onChange();
  });

  // Leaving the app. None of these is promised when the system kills it, which
  // is what the periodic save is for.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') save();
  });
  document.addEventListener('freeze', save);
  globalThis.addEventListener('pagehide', save);

  return {
    get lesson() { return lesson; },
    get playing() { return playing(); },
    get time() { return time(); },
    get duration() { return duration(); },
    load,
    toggle,
    seekBy,
    seekTo,
    unload,
  };
}
