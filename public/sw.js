// Service Worker: lässt die App ohne Netz starten. Gespeichert werden nur die App-Seite "/" und ihre Schriften.
// Alles andere (/api/, /login, /logout, Manifest, Icons) geht unberührt am Service Worker vorbei.
"use strict";

const CACHE = "nashcalc-app-1";
const WAIT = 3000; // ms, danach kommt bei langsamem Netz die gespeicherte Fassung
const isFont = (path) => /^\/fonts\/[\w.-]+\.woff2$/.test(path);

// Zählt die Abmeldungen: was davor angefordert wurde, darf danach nicht mehr gespeichert werden.
let logouts = 0;
let loading = null; // laufender Download der App-Seite

// Nur eine vollständige, echte Antwort: nie eine Umleitung (abgelaufene Anmeldung), nie eine Fehlerseite.
const good = (res, type) => res.status === 200 && res.type === "basic" && !res.redirected && (res.headers.get("Content-Type") || "").startsWith(type);
const cached = (path) => caches.match(path, { cacheName: CACHE, ignoreVary: true });

async function save(path, res, since) {
  if (since !== logouts) return false;
  const cache = await caches.open(CACHE);
  // Wird der Speicher ab hier gelöscht, landet die Fassung im gelöschten und ist damit auch weg.
  if (since !== logouts) return false;
  await cache.put(path, res);
  return since === logouts;
}

// Lädt die App-Seite ganz, bevor sie gespeichert oder gezeigt wird.
function loadPage(request, init) {
  const since = logouts;
  const run = (async () => {
    const res = await fetch(request, init);
    if (!good(res, "text/html")) return { res, saved: false };
    const body = await res.blob();
    const copy = () => new Response(body, { status: 200, headers: res.headers });
    return { res: copy(), saved: await save("/", copy(), since).catch(() => false) };
  })();
  loading = run;
  const done = () => { if (loading === run) loading = null; };
  run.then(done, done);
  return run;
}

async function loadFont(request, path) {
  const since = logouts;
  const res = await fetch(request);
  if (!good(res, "font/woff2")) return { res, saved: false };
  const body = await res.blob();
  const copy = () => new Response(body, { status: 200, headers: res.headers });
  return { res: copy(), saved: await save(path, copy(), since).catch(() => false) };
}

// Zuerst Netz; fehlt es, ist es zu langsam oder streikt der Server, die gespeicherte Fassung.
async function page(run) {
  const old = await cached("/");
  if (!old) return (await run).res;
  const net = run.then(({ res }) => (res.status >= 500 || res.status === 429 ? old : res), () => old);
  return Promise.race([net, new Promise((done) => setTimeout(done, WAIT, old))]);
}

async function font(request, path) {
  return (await cached(path)) || (await loadFont(request, path)).res;
}

// Die Seite verlangt das nach jedem Start: beim ersten Besuch und nach einem Login kommt ihr Aufruf
// nicht hier durch. Speichert die aktuelle Seite und alle Schriften, die sie nennt.
async function store() {
  let saved = false;
  if (loading) ({ saved } = await loading.catch(() => ({ saved: false })));
  if (!saved) ({ saved } = await loadPage("/", { cache: "no-cache", redirect: "error" }));
  if (!saved) return false;
  const html = await (await cached("/"))?.text();
  if (!html) return false;
  const fonts = new Set(html.match(/\/fonts\/[\w.-]+\.woff2/g));
  const ok = await Promise.all([...fonts].map(async (path) => !!(await cached(path)) || (await loadFont(path, path)).saved));
  if (!ok.every(Boolean)) return false;
  // Schriften früherer Versionen
  const cache = (await caches.has(CACHE)) && (await caches.open(CACHE));
  if (cache) for (const { url } of await cache.keys()) {
    const { pathname } = new URL(url);
    if (pathname !== "/" && !fonts.has(pathname)) await cache.delete(url);
  }
  return true;
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (ev) => ev.waitUntil((async () => {
  for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));

self.addEventListener("fetch", (ev) => {
  const { request } = ev;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate" && url.pathname === "/") {
    const run = loadPage(request);
    ev.waitUntil(run.catch(() => { /* kein Netz */ })); // läuft weiter, auch wenn schon die gespeicherte kam
    ev.respondWith(page(run));
  } else if (isFont(url.pathname)) ev.respondWith(font(request, url.pathname));
});

self.addEventListener("message", (ev) => {
  const answer = (ok) => ev.ports[0]?.postMessage(ok);
  if (ev.data === "store") ev.waitUntil(store().catch(() => false).then(answer));
  if (ev.data === "clear") {
    logouts++;
    ev.waitUntil(caches.delete(CACHE).then(() => answer(true), () => answer(false)));
  }
});
