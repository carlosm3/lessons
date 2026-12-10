// What the screen says, worked out from plain data. Pure; no DOM.

import { clock, minutes, minutesLeft, megabytes } from './format.js';

const NO_PROGRESS = { t: 0, done: false };

// Where the lesson's file is. A file that is on the phone counts as saved even
// if a download status for it still lingers.
function storageOf(saved, download) {
  if (saved) return 'saved';
  if (download?.state === 'downloading') return 'downloading';
  if (download?.state === 'queued') return 'queued';
  return 'absent';
}

// How far she is through the lesson. A finished lesson that is being replayed
// reads as in progress only while it is the current one.
function listenOf(progress, current) {
  if (progress.t > 0 && (!progress.done || current)) return 'progress';
  return progress.done ? 'done' : 'new';
}

function percent(download, lesson) {
  const total = download.total > 0 ? download.total : lesson.bytes;
  if (!(total > 0) || !(download.loaded > 0)) return 0;
  return Math.min(100, Math.floor((download.loaded * 100) / total));
}

function sumBytes(lessons) {
  return lessons.reduce((sum, lesson) => sum + lesson.bytes, 0);
}

// One row of the lesson list.
export function rowState(lesson, { progress = NO_PROGRESS, saved, download, online, current }) {
  const storage = storageOf(saved, download);
  const listen = listenOf(progress, current);

  let label;
  if (storage === 'downloading') label = `Downloading ${percent(download, lesson)}%`;
  else if (storage === 'queued') label = 'Queued';
  else if (storage === 'absent') label = online ? minutes(lesson.seconds) : 'Not on this phone';
  else if (listen === 'progress') label = `${clock(progress.t)} of ${clock(lesson.seconds)}`;
  else if (listen === 'done') label = 'Done';
  else label = minutes(lesson.seconds);

  return {
    listen,
    storage,
    label,
    playable: storage === 'saved',
    downloadable: storage === 'absent' && Boolean(online),
    current: Boolean(current),
  };
}

// The block above the lesson list: either the running download, or what is
// done and saved with the button that downloads the rest.
export function levelSummary(level, { progressOf, saved, downloads, online }) {
  const lessons = level.lessons;
  const count = lessons.length;
  const total = sumBytes(lessons);
  const savedLessons = lessons.filter((lesson) => saved.has(lesson.id));
  const savedBytes = sumBytes(savedLessons);

  const pending = lessons.filter((lesson) => !saved.has(lesson.id) && downloads.has(lesson.id));
  if (pending.length > 0) {
    // The unit in transfer; when the level's units are all still waiting, the first of them.
    const active = pending.find((lesson) => downloads.get(lesson.id).state === 'downloading') ?? pending[0];
    const partial = pending.reduce((sum, lesson) => {
      const loaded = downloads.get(lesson.id).loaded;
      return sum + (loaded > 0 ? Math.min(loaded, lesson.bytes) : 0);
    }, 0);
    const loaded = savedBytes + partial;
    return {
      title: `Downloading unit ${active.n} of ${count}`,
      detail: `${megabytes(loaded)} of ${megabytes(total)}`,
      action: null,
      downloading: { fraction: total > 0 ? Math.min(1, loaded / total) : 0 },
    };
  }

  const done = lessons.filter((lesson) => progressOf(lesson.id).done).length;
  const k = savedLessons.length;

  let detail;
  if (k === 0) detail = 'Nothing saved on this phone yet';
  else if (k === count) detail = `All ${count} saved on this phone · ${megabytes(savedBytes)}`;
  else detail = `${k} saved on this phone · ${megabytes(savedBytes)}`;

  let action = null;
  if (k < count) {
    action = {
      label: k === 0 ? `Download all ${count}` : `Download the other ${count - k}`,
      enabled: Boolean(online),
      note: online ? megabytes(total - savedBytes) : 'Needs internet',
    };
  }

  return { title: `${done} of ${count} done`, detail, action, downloading: null };
}

// The second line of the dock.
export function dockDetail(progress, lesson, playing) {
  const detail = `${clock(progress.t)} · ${minutesLeft(progress.t, lesson.seconds)}`;
  return playing ? detail : `Paused at ${detail}`;
}
