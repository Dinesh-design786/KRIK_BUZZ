const key = "krikbuzz-v1",
  files = ["/", "/style.css", "/app.js"];
self.oninstall = (e) =>
  e.waitUntil(caches.open(key).then((c) => c.addAll(files)));
self.onfetch = (e) => {
  const u = new URL(e.request.url);
  if (u.origin === location.origin && files.includes(u.pathname))
    e.respondWith(fetch(e.request).catch(() => caches.match(u.pathname)));
};
