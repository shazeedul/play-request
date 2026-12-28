// The web app's offline cache (built to sw.js by vite.config.ts, which fills in the file list). The network comes first,
// so a new release is seen at once; the cache answers only when there is no network. Only this app's own files are kept,
// never the requests you send.
const CACHE = "play-request";
const FILES = __FILES__;

self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // Only files of the build: an API served from the same site is left to the network.
  const own = FILES.some((f) => new URL(f, self.location).href === url.origin + url.pathname);
  if (e.request.method !== "GET" || !own) return;
  e.respondWith(fetch(e.request).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) ?? Response.error()));
});
