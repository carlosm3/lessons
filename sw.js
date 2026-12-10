// Keeps the app's own files on the phone so it opens with no connection.
// The audio is not handled here: the page stores it in its own cache and
// plays it from there, and that cache is never touched by this file.

// Replaced with a fingerprint of the deployed files at deploy time.
const VERSION = '2ea7ba1c64b2';

const SHELL = `shell-${VERSION}`;
const FILES = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'player.js',
  'downloads.js',
  'model.js',
  'store.js',
  'format.js',
  'lessons.json',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
];

// A response that arrived through a redirect cannot answer a navigation, so
// it is stored as a plain copy of itself.
async function plain(response) {
  if (!response.redirected) return response;
  return new Response(await response.blob(), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

// All or nothing: every file is fetched fresh, past the browser's HTTP cache,
// and nothing is stored unless all of them arrived. A failed install leaves
// the previous version in charge.
async function precache() {
  const responses = await Promise.all(FILES.map(async (file) => {
    const response = await fetch(new Request(file, { cache: 'reload' }));
    if (!response.ok) throw new Error(`${file}: ${response.status}`);
    return plain(response);
  }));
  const cache = await caches.open(SHELL);
  await Promise.all(FILES.map((file, i) => cache.put(file, responses[i])));
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

// Older copies of the app's files go; every other cache stays.
async function dropOldShells() {
  const names = await caches.keys();
  await Promise.all(names
    .filter((name) => name.startsWith('shell-') && name !== SHELL)
    .map((name) => caches.delete(name)));
}

self.addEventListener('activate', (event) => {
  event.waitUntil(dropOldShells().then(() => self.clients.claim()));
});

// The stored copy first, then the network. A page load that finds neither
// gets the stored index.html. The stored copy is found by address alone:
// a query string or a Vary header must not make the app miss its own files.
async function respond(request) {
  const cache = await caches.open(SHELL);
  const stored = await cache.match(request, { ignoreSearch: true, ignoreVary: true });
  if (stored) return stored;
  try {
    return await fetch(request);
  } catch (error) {
    const index = request.mode === 'navigate' ? await cache.match('index.html', { ignoreVary: true }) : undefined;
    if (index) return index;
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(respond(request));
});
