// Rendering and event wiring. What the screen shows is worked out from the
// store, the downloads and the player every time one of them changes; the
// elements are then brought into line, touching only what differs.

import { clock } from './format.js';
import { createStore } from './store.js';
import { rowState, levelSummary, dockDetail } from './model.js';
import { createDownloads } from './downloads.js';
import { createPlayer } from './player.js';

const TOAST_MS = 6000;
const SKIP_SECONDS = 10;
const SVG = 'http://www.w3.org/2000/svg';
const MESSAGES = {
  network: 'Download stopped. Check the connection and try again.',
  space: 'Not enough space on this phone.',
};

const $ = (id) => document.getElementById(id);
const el = {
  offline: $('offline'),
  install: $('install'),
  installAdd: $('install-add'),
  installDismiss: $('install-dismiss'),
  levels: $('levels'),
  scroll: document.querySelector('.scroll'),
  summaryTitle: $('summary-title'),
  summaryDetail: $('summary-detail'),
  downloadLevel: $('download-level'),
  downloadNote: $('download-note'),
  cancelDownload: $('cancel-download'),
  levelMeter: $('level-meter'),
  lessons: $('lessons'),
  rowTemplate: $('lesson-row'),
  dock: $('dock'),
  dockOpen: $('dock-open'),
  dockTitle: $('dock-title'),
  dockDetail: $('dock-detail'),
  dockMeter: $('dock-meter'),
  dockPlay: $('dock-play'),
  player: $('player'),
  playerClose: $('player-close'),
  playerLevel: $('player-level'),
  playerTitle: $('player-title'),
  scrubber: $('scrubber'),
  elapsed: $('elapsed'),
  remaining: $('remaining'),
  prev: $('prev'),
  prevTitle: $('prev-title'),
  back10: $('back10'),
  play: $('play'),
  fwd10: $('fwd10'),
  next: $('next'),
  nextTitle: $('next-title'),
  removeDialog: $('remove-dialog'),
  removeText: $('remove-text'),
  toast: $('toast'),
  audio: $('audio'),
};

// One store for the whole app: it answers from memory after its first read.
const store = createStore();

let levels = [];
let allLessons = [];
const where = new Map();   // lesson id -> { lesson, level, index }
let downloads = null;
let player = null;
let started = false;

let selected = null;       // the level whose units are listed
const rows = new Map();    // lesson id -> the row's elements, for the selected level
let online = navigator.onLine !== false;
let playerOpen = false;
let scrubbing = false;
let playbackKey = '';      // which lesson is loaded and whether it is done; a change repaints everything
let removing = null;       // the lesson the remove dialog is asking about
let installEvent = null;
let toastTimer = 0;

// ---- Small helpers: write only what changed ----

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function setAttr(node, name, value) {
  if (value === null) {
    if (node.hasAttribute(name)) node.removeAttribute(name);
  } else if (node.getAttribute(name) !== value) {
    node.setAttribute(name, value);
  }
}

function setHidden(node, hidden) {
  if (node.hidden !== hidden) node.hidden = hidden;
}

function setDisabled(node, disabled) {
  if (node.disabled !== disabled) node.disabled = disabled;
}

function setGlyph(button, name) {
  setAttr(button.querySelector('use'), 'href', `#i-${name}`);
}

function smallIcon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'icon icon--small');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

function fractionOf(part, whole) {
  return whole > 0 ? Math.min(1, Math.max(0, part / whole)) : 0;
}

function percentOf(part, whole) {
  return `${(fractionOf(part, whole) * 100).toFixed(2)}%`;
}

function toast(text) {
  el.toast.textContent = text;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.hidden = true; }, TOAST_MS);
}

// ---- State ----

function neighbours(lesson) {
  const { level, index } = where.get(lesson.id);
  return { prev: level.lessons[index - 1] ?? null, next: level.lessons[index + 1] ?? null, level };
}

function isSaved(lesson) {
  return Boolean(lesson) && downloads.saved().has(lesson.id);
}

// The loaded lesson's position comes from the player, which is ahead of the store by up to five seconds.
function progressOf(lesson) {
  const progress = store.progress(lesson.id);
  if (player.lesson?.id === lesson.id) progress.t = player.time;
  return progress;
}

function stateOf(lesson) {
  return rowState(lesson, {
    progress: progressOf(lesson),
    saved: isSaved(lesson),
    download: downloads.status().get(lesson.id),
    online,
    current: player.lesson?.id === lesson.id,
  });
}

// ---- Level tabs ----

function buildTabs() {
  el.levels.replaceChildren(...levels.map((level) => {
    const tab = document.createElement('button');
    tab.className = 'tab';
    tab.type = 'button';
    tab.setAttribute('role', 'tab');
    tab.dataset.level = String(level.n);
    tab.setAttribute('aria-label', level.title);
    tab.textContent = String(level.n);
    tab.addEventListener('click', () => selectLevel(level));
    return tab;
  }));
}

function selectLevel(level) {
  if (level === selected) return;
  store.setLevel(level.n);
  showLevel(level);
  el.scroll.scrollTop = 0;
  render();
}

function showLevel(level) {
  selected = level;
  for (const tab of el.levels.children) {
    tab.setAttribute('aria-selected', String(tab.dataset.level === String(level.n)));
  }
  rows.clear();
  el.lessons.replaceChildren(...level.lessons.map(buildRow));
}

// ---- Lesson rows ----

// A row is built once and then repainted in place, so a tap that is under way
// when a download reports progress still lands on the same button.
function buildRow(lesson) {
  const li = el.rowTemplate.content.firstElementChild.cloneNode(true);
  li.dataset.id = lesson.id;
  const row = {
    lesson,
    li,
    main: li.querySelector('.lesson__main'),
    meta: li.querySelector('.lesson__meta'),
    storage: li.querySelector('.lesson__storage'),
    label: document.createTextNode(''),
    listenMark: null,    // the glyphs now in the row; null until its first paint
    storageMark: null,
  };
  li.querySelector('.lesson__title').textContent = lesson.title;
  row.meta.replaceChildren(row.label);
  row.main.addEventListener('click', () => tapLesson(lesson));
  row.storage.addEventListener('click', () => tapStorage(lesson));
  rows.set(lesson.id, row);
  return li;
}

function setMark(container, name) {
  container.querySelector('svg')?.remove();
  if (name) container.prepend(smallIcon(name));
}

function paintRow(row) {
  const { lesson, li } = row;
  const state = stateOf(lesson);
  const saved = state.storage === 'saved';

  li.classList.toggle('lesson--current', state.current);
  setAttr(li, 'aria-current', state.current ? 'true' : null);
  li.classList.toggle('lesson--not-saved', !saved);
  li.classList.toggle('lesson--queued', state.storage === 'queued');
  li.classList.toggle('lesson--downloading', state.storage === 'downloading');
  li.classList.toggle('lesson--done', state.listen === 'done');

  // The check and the pie go with the words "Done" and "12:34 of 29:58", which only a saved lesson shows.
  const listenMark = !saved || state.listen === 'new' ? '' : state.listen === 'done' ? 'done' : 'pie';
  if (row.listenMark !== listenMark) {
    row.listenMark = listenMark;
    setMark(row.meta, listenMark);
  }
  if (listenMark === 'pie') {
    row.meta.firstElementChild.style.setProperty('--fraction', fractionOf(progressOf(lesson).t, lesson.seconds).toFixed(3));
  }
  if (row.label.data !== state.label) row.label.data = state.label;

  setDisabled(row.main, !state.playable && !state.downloadable);

  const storageMark = saved ? 'saved' : state.downloadable ? 'download' : state.storage === 'downloading' ? 'ring' : '';
  if (row.storageMark !== storageMark) {
    row.storageMark = storageMark;
    setMark(row.storage, storageMark);
    setHidden(row.storage, storageMark === '');
    setDisabled(row.storage, storageMark === 'ring');
    setAttr(row.storage, 'aria-label', {
      saved: `Saved on this phone. Remove ${lesson.title}`,
      download: `Download ${lesson.title}`,
      ring: 'Downloading',
    }[storageMark] ?? null);
  }
  if (storageMark === 'ring') {
    const download = downloads.status().get(lesson.id);
    row.storage.firstElementChild.style.setProperty('--fraction', fractionOf(download.loaded, download.total || lesson.bytes).toFixed(3));
  }
}

function tapLesson(lesson) {
  const state = stateOf(lesson);
  if (state.playable) playLesson(lesson, true);
  else if (state.downloadable) downloads.enqueue([lesson]);
}

function tapStorage(lesson) {
  const state = stateOf(lesson);
  if (state.storage === 'saved') askToRemove(lesson);
  else if (state.downloadable) downloads.enqueue([lesson]);
}

// Loads and plays; `open` also brings up the player. A lesson whose file has
// gone is dropped from the saved set by the downloads, which repaints the list.
async function playLesson(lesson, open) {
  try {
    if (await player.load(lesson, { play: true }) && open) openPlayer();
  } catch {
    render();
  }
}

// ---- Level summary ----

function renderSummary() {
  const summary = levelSummary(selected, {
    progressOf: (id) => store.progress(id),
    saved: downloads.saved(),
    downloads: downloads.status(),
    online,
  });
  setText(el.summaryTitle, summary.title);
  setText(el.summaryDetail, summary.detail);

  const downloading = summary.downloading;
  setHidden(el.cancelDownload, !downloading);
  setHidden(el.levelMeter, !downloading);
  if (downloading) {
    el.levelMeter.style.setProperty('--value', `${(downloading.fraction * 100).toFixed(2)}%`);
    setAttr(el.levelMeter, 'aria-valuenow', String(Math.round(downloading.fraction * 100)));
  }

  const action = summary.action;
  setHidden(el.downloadLevel, !action);
  if (action) {
    setText(el.downloadLevel, action.label);
    setDisabled(el.downloadLevel, !action.enabled);
  }
  setText(el.downloadNote, action ? action.note : '');
}

// ---- Dock and player ----

function renderPlayback() {
  const lesson = player.lesson;
  setHidden(el.dock, !lesson);
  if (!lesson) {
    if (playerOpen) closePlayer();
    return;
  }

  const { prev, next, level } = neighbours(lesson);
  const playing = player.playing;
  const time = player.time;
  const duration = player.duration;

  setText(el.dockTitle, `${level.title} · ${lesson.title}`);
  setText(el.dockDetail, dockDetail({ t: time }, lesson, playing));
  el.dockMeter.style.setProperty('--value', percentOf(time, duration));
  setGlyph(el.dockPlay, playing ? 'pause' : 'play');
  setAttr(el.dockPlay, 'aria-label', playing ? 'Pause'
    : time >= 1 ? `Continue ${lesson.title} from ${clock(time)}` : `Play ${lesson.title}`);

  if (!playerOpen) return;

  setText(el.playerLevel, level.title);
  if (el.playerTitle.dataset.id !== lesson.id) {
    el.playerTitle.dataset.id = lesson.id;
    const count = document.createElement('span');
    count.textContent = `of ${level.lessons.length}`;
    el.playerTitle.replaceChildren(`${lesson.title} `, count);
  }

  const length = Math.floor(duration);
  setAttr(el.scrubber, 'max', String(length));
  if (!scrubbing) {
    const value = String(Math.min(length, Math.floor(time)));
    if (el.scrubber.value !== value) el.scrubber.value = value;
    paintTimes(Number(value), length);
  }

  setGlyph(el.play, playing ? 'pause' : 'play');
  setAttr(el.play, 'aria-label', playing ? 'Pause' : 'Play');
  paintNeighbour(el.prev, el.prevTitle, prev, 'Previous');
  paintNeighbour(el.next, el.nextTitle, next, 'Next');
}

function paintTimes(t, length) {
  setText(el.elapsed, clock(t));
  setText(el.remaining, `−${clock(length - t)}`);
  setAttr(el.scrubber, 'aria-valuetext', `${clock(t)} of ${clock(length)}`);
}

function paintNeighbour(button, title, lesson, word) {
  setHidden(button, !lesson);
  setDisabled(button, !isSaved(lesson));
  setText(title, lesson ? lesson.title : '');
  setAttr(button, 'aria-label', lesson ? `${word}, ${lesson.title}` : null);
}

// Opening adds a history entry, so the phone's back button closes the player
// instead of leaving the app. Every way of closing goes through that entry.
function openPlayer() {
  if (playerOpen || !player.lesson) return;
  history.pushState({ player: true }, '');
  setPlayerOpen(true);
}

function closePlayer() {
  if (history.state?.player) history.back();
  else setPlayerOpen(false);
}

function setPlayerOpen(open) {
  if (playerOpen === open) return;
  playerOpen = open;
  scrubbing = false;
  el.player.hidden = !open;
  if (started) renderPlayback();
  (open ? el.playerClose : el.dockOpen).focus({ preventScroll: true });
}

addEventListener('popstate', () => {
  const wanted = history.state?.player === true;
  if (wanted && !player?.lesson) history.back();   // forward into a player that has nothing to show
  else setPlayerOpen(wanted);
});
// A reload keeps the entry's state; the app always starts on the list.
if (history.state?.player) history.back();

// ---- Painting ----

function render() {
  if (!started) return;
  renderSummary();
  for (const row of rows.values()) paintRow(row);
  renderPlayback();
}

// The player reports about four times a second while playing. Only a change of
// lesson, or the lesson being finished, touches more than the dock, the player
// and the current row.
function onPlayerChange() {
  if (!started) return;
  const lesson = player.lesson;
  const key = lesson ? `${lesson.id} ${store.progress(lesson.id).done}` : '';
  if (key !== playbackKey) {
    playbackKey = key;
    render();
    return;
  }
  const row = lesson && rows.get(lesson.id);
  if (row) paintRow(row);
  renderPlayback();
}

// ---- Controls ----

el.downloadLevel.addEventListener('click', () => {
  if (selected) downloads.enqueue(selected.lessons.filter((lesson) => !isSaved(lesson)));
});
el.cancelDownload.addEventListener('click', () => downloads.cancel());

el.dockPlay.addEventListener('click', () => player.toggle());
el.dockOpen.addEventListener('click', () => openPlayer());
el.playerClose.addEventListener('click', () => closePlayer());
el.play.addEventListener('click', () => player.toggle());
el.back10.addEventListener('click', () => player.seekBy(-SKIP_SECONDS));
el.fwd10.addEventListener('click', () => player.seekBy(SKIP_SECONDS));
el.prev.addEventListener('click', () => stepTo('prev'));
el.next.addEventListener('click', () => stepTo('next'));

function stepTo(side) {
  const target = player.lesson && neighbours(player.lesson)[side];
  if (isSaved(target)) playLesson(target, false);
}

// Dragging shows the time under the thumb; the lesson moves on release.
el.scrubber.addEventListener('input', () => {
  scrubbing = true;
  paintTimes(Number(el.scrubber.value), Number(el.scrubber.max));
});
function endScrub() {
  if (!scrubbing) return;
  scrubbing = false;
  player.seekTo(Number(el.scrubber.value));
}
el.scrubber.addEventListener('change', endScrub);
// A drag that ends where it began fires no `change`.
for (const type of ['pointerup', 'pointercancel', 'touchend', 'blur']) {
  el.scrubber.addEventListener(type, () => setTimeout(endScrub));
}

// ---- Removing a download ----

function askToRemove(lesson) {
  removing = lesson;
  el.removeText.textContent = `Remove ${lesson.title} from this phone?`;
  el.removeDialog.returnValue = '';   // it would otherwise still hold the last answer when closed with the back button
  el.removeDialog.showModal();
}

el.removeDialog.addEventListener('close', async () => {
  const lesson = removing;
  removing = null;
  if (!lesson || el.removeDialog.returnValue !== 'remove') return;
  if (player.lesson?.id === lesson.id) player.unload();   // saves the position first; progress stays in the store
  try {
    await downloads.remove(lesson);
  } catch {
    // The file could not be deleted, so it is still listed as saved.
  }
  render();
});

// ---- Connection ----

function setOnline() {
  online = navigator.onLine !== false;
  el.offline.hidden = online;
  render();
}
addEventListener('online', setOnline);
addEventListener('offline', setOnline);
el.offline.hidden = online;

// Back in view: the browser may have cleared files while the app was away.
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !started) return;
  await downloads.refresh(allLessons);
  render();
});

// ---- Install banner ----

function showInstall() {
  const standalone = matchMedia('(display-mode: standalone)').matches;
  el.install.hidden = !installEvent || standalone || store.installDismissed();
}

addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();   // our own banner instead of the browser's
  installEvent = event;
  showInstall();
});
addEventListener('appinstalled', () => {
  installEvent = null;
  store.dismissInstall();
  showInstall();
});
el.installAdd.addEventListener('click', () => {
  const event = installEvent;
  installEvent = null;   // the browser lets it be used once, and sends a new one if she says no
  showInstall();
  try {
    Promise.resolve(event?.prompt()).catch(() => {});
  } catch {
    // The browser no longer offers it.
  }
});
el.installDismiss.addEventListener('click', () => {
  store.dismissInstall();
  showInstall();
});

// ---- Start-up ----

async function start() {
  const response = await fetch('lessons.json');
  if (!response.ok) throw new Error(`lessons.json: ${response.status}`);
  const data = await response.json();

  levels = data.levels;
  for (const level of levels) {
    level.lessons.forEach((lesson, index) => where.set(lesson.id, { lesson, level, index }));
    allLessons.push(...level.lessons);
  }

  downloads = createDownloads({
    base: data.base,
    onChange: render,
    onError: (kind) => toast(MESSAGES[kind] ?? MESSAGES.network),
  });
  player = createPlayer({ audio: el.audio, store, downloads, neighbours, onChange: onPlayerChange });
  await downloads.refresh(allLessons);

  buildTabs();
  showLevel(levels.find((level) => level.n === store.level()) ?? levels[0]);
  started = true;
  render();

  // Where she stopped, ready in the dock.
  const current = where.get(store.current())?.lesson;
  if (isSaved(current)) resume(current);
}

// A lesson that will not load leaves the list as it is, with no dock.
async function resume(lesson) {
  try {
    if (!await player.load(lesson, { play: false })) return;
  } catch {
    return;
  }
  const row = rows.get(lesson.id);
  if (!row) return;
  const box = el.scroll.getBoundingClientRect();
  const rect = row.li.getBoundingClientRect();
  el.scroll.scrollTop += rect.top - box.top - (box.height - rect.height) / 2;   // the current row, mid-list
}

start().catch((error) => {
  console.error(error);
  el.summaryTitle.textContent = 'The units could not be loaded';
  el.summaryDetail.textContent = 'Check the connection and open the app again';
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
