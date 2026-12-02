const prefix = `momentum-scanner:${self.registration.scope}:`;
const cacheName = prefix + version;
const shell = new URL("index.html", self.registration.scope).href;
const assets = new Set(files.map((file) => new URL(file, self.registration.scope).href));

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(assets)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith(prefix) && key !== cacheName).map((key) => caches.delete(key)),
  )));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    const url = new URL(request.url);
    if (url.pathname !== new URL(shell).pathname && url.pathname !== new URL(self.registration.scope).pathname) return;
    event.respondWith(caches.open(cacheName).then(async (cache) => (await cache.match(shell)) ?? fetch(request)));
  } else if (assets.has(request.url)) {
    event.respondWith(caches.open(cacheName).then(async (cache) => (await cache.match(request)) ?? fetch(request)));
  }
});
