import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import vm from "node:vm";

const file = (path) => new URL(`../public${path}`, import.meta.url);
const html = readFileSync(file("/index.html"), "utf8");
const manifest = JSON.parse(readFileSync(file("/manifest.webmanifest"), "utf8"));
const pngSize = (path) => { const b = readFileSync(file(path)); return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`; };

test("Manifest: eigenständiges Fenster, Icons in den genannten Grössen", () => {
  assert.deepEqual([manifest.display, manifest.start_url, manifest.scope, manifest.id], ["standalone", "/", "/", "/"]);
  for (const { src, sizes } of manifest.icons) assert.equal(pngSize(src), sizes, src);
  assert.deepEqual(manifest.icons.map((i) => `${i.sizes} ${i.purpose}`), ["192x192 any", "512x512 any", "512x512 maskable"]);
  assert.equal(pngSize("/icons/apple-touch-icon.png"), "180x180");
});

test("index.html: Manifest mit Cookie, alle Dateien vorhanden, nichts von Google", () => {
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest" crossorigin="use-credentials">/);
  const used = [...html.matchAll(/(?:href="|url\()(\/[\w./-]+\.\w+)/g)].map((m) => m[1]);
  assert.ok(used.length >= 5);
  for (const path of used) assert.ok(existsSync(file(path)), path);
  assert.deepEqual(readdirSync(file("/fonts")).filter((f) => f.endsWith(".woff2")).sort(), used.filter((p) => p.startsWith("/fonts/")).map((p) => p.slice(7)).sort());
  assert.ok(existsSync(file("/fonts/OFL.txt")));
  assert.doesNotMatch(html, /fonts\.(googleapis|gstatic)/);
});

// ── Service Worker mit nachgebautem Cache und Netz ──

const ORIGIN = "https://nashcalc.test";
const PAGE = '<html><style>src: url(/fonts/a-1.woff2)</style>';
function answer(body, { status = 200, type = "text/html; charset=utf-8", kind = "basic", redirected = false } = {}) {
  const res = new Response(body, { status, headers: { "Content-Type": type } });
  return Object.defineProperties(res, { type: { value: kind }, redirected: { value: redirected } });
}
const fontFile = () => answer("FONT", { type: "font/woff2" });
// Wie eine Umleitung bei redirect: "manual" beim Service Worker ankommt
const redirect = () => ({ status: 0, type: "opaqueredirect", redirected: false, headers: new Headers() });

function start(net) {
  const stores = new Map(), on = {}, timers = [];
  const pathOf = (r) => new URL(typeof r === "string" ? r : r.url, ORIGIN).pathname;
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return { put: async (k, r) => { m.set(pathOf(k), await r.text()); }, keys: async () => [...m.keys()].map((k) => ({ url: ORIGIN + k })), delete: async (k) => m.delete(pathOf(k)) };
  };
  const world = { net, stored: () => [...stores.values()].flatMap((m) => [...m.keys()]).sort(), page: () => [...stores.values()][0]?.get("/"), slow: () => timers.splice(0).forEach((f) => f()) };
  const context = {
    Response, URL, Set, Promise,
    setTimeout: (f, ms, v) => timers.push(() => f(v)),
    fetch: async (r) => world.net(pathOf(r)),
    caches: { open, has: async (n) => stores.has(n), keys: async () => [...stores.keys()], delete: async (n) => stores.delete(n),
      match: async (k, { cacheName }) => { const t = stores.get(cacheName)?.get(pathOf(k)); return t === undefined ? undefined : new Response(t); } },
    self: { addEventListener: (n, f) => { on[n] = f; }, location: { origin: ORIGIN }, skipWaiting() {}, clients: { claim: async () => {} } },
  };
  vm.runInNewContext(readFileSync(file("/sw.js"), "utf8"), context);
  world.request = (path, { method = "GET", mode = "navigate" } = {}) => {
    let out = null;
    const waits = [];
    on.fetch({ request: { url: new URL(path, ORIGIN).href, method, mode }, respondWith: (p) => { out = p; }, waitUntil: (p) => waits.push(p) });
    return out && { res: out, done: Promise.all(waits) };
  };
  world.ask = (data) => new Promise((res) => on.message({ data, ports: [{ postMessage: res }], waitUntil() {} }));
  return world;
}
const online = (path) => (path === "/" ? answer(PAGE) : fontFile());

test("Service Worker rührt /api/, /login, /logout und alles übrige nicht an", () => {
  const sw = start(() => { throw new Error("nicht erlaubt"); });
  for (const path of ["/api/sync/pull?since=0", "/login", "/logout", "/manifest.webmanifest", "/icons/icon-192.png", "/sw.js", "/index.html", "/fonts/OFL.txt", "https://fremd.test/"]) {
    for (const mode of ["navigate", "cors"]) assert.equal(sw.request(path, { mode }), null, path);
  }
  assert.equal(sw.request("/", { method: "POST" }), null);
  assert.equal(sw.request("/", { mode: "cors" }), null);
});

test("Auf Verlangen der Seite werden App und genannte Schriften gespeichert, alte Schriften entfernt", async () => {
  const sw = start(online);
  assert.equal(await sw.ask("store"), true);
  assert.deepEqual(sw.stored(), ["/", "/fonts/a-1.woff2"]);
  sw.net = (path) => (path === "/" ? answer(PAGE.replace("a-1", "b-2")) : fontFile());
  assert.equal(await sw.ask("store"), true);
  assert.deepEqual(sw.stored(), ["/", "/fonts/b-2.woff2"]);
});

test("Nie gespeichert: Umleitung, Fehlerseite, falscher Typ, fremde oder unvollständige Antwort", async () => {
  const broken = () => answer(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("<html>")); }, pull(c) { c.error(new Error("abgebrochen")); } }));
  for (const bad of [redirect, broken, () => answer("x", { status: 401 }), () => answer("x", { status: 503 }), () => answer("x", { status: 206 }), () => answer(PAGE, { redirected: true }),
    () => answer("x", { type: "text/plain" }), () => answer("x", { kind: "cors" }), () => { throw new Error("kein Netz"); }]) {
    const sw = start(bad);
    assert.equal(await sw.ask("store"), false);
    const r = sw.request("/");
    await Promise.allSettled([r.res, r.done]);
    const f = sw.request("/fonts/a-1.woff2", { mode: "cors" });
    await f.res.catch(() => {});
    assert.deepEqual(sw.stored(), [], String(bad));
  }
});

test("Seite: zuerst Netz, bei Ausfall oder Serverfehler die gespeicherte, Umleitung geht durch", async () => {
  const sw = start(online);
  await sw.ask("store");
  sw.net = () => answer("<html>neu");
  assert.equal(await (await sw.request("/").res).text(), "<html>neu");
  sw.net = () => { throw new Error("kein Netz"); };
  assert.equal(await (await sw.request("/").res).text(), "<html>neu");
  for (const status of [500, 503, 429]) {
    sw.net = () => answer("Fehler", { status });
    assert.equal(await (await sw.request("/").res).text(), "<html>neu");
  }
  sw.net = redirect;
  assert.equal((await sw.request("/").res).type, "opaqueredirect");
  assert.equal(sw.page(), "<html>neu");
});

test("Langsames Netz: nach der Wartezeit die gespeicherte, der Download wird trotzdem fertig", async () => {
  const sw = start(online);
  await sw.ask("store");
  let arrive;
  sw.net = () => new Promise((res) => { arrive = () => res(answer("<html>neu")); });
  const r = sw.request("/");
  await new Promise(setImmediate);
  sw.slow();
  assert.equal(await (await r.res).text(), PAGE);
  arrive();
  await r.done;
  assert.equal(sw.page(), "<html>neu");
});

test("Abmelden: Speicher leer, ein noch laufender Download speichert nichts mehr", async () => {
  const sw = start(online);
  await sw.ask("store");
  let arrive;
  sw.net = () => new Promise((res) => { arrive = () => res(answer(PAGE)); });
  const r = sw.request("/");
  await new Promise(setImmediate);
  assert.equal(await sw.ask("clear"), true);
  arrive();
  await r.done;
  assert.deepEqual(sw.stored(), []);
});
