// Installierte App: Start ohne Netz, neue Versionen, Anmeldung und Abmeldung mit echtem Service Worker in Chromium.
// Zwischen jedem Gerät und `wrangler dev` steht ein kleiner Proxy, der das Netz wirklich trennt, verlangsamt oder
// eine neue Version ausliefert. Start: npm run e2e (oder node e2e/pwa.js). Alle Daten sind erfunden.
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { startServer } from "./server.js";

const { chromium, devices } = createRequire(import.meta.url)("playwright");
const server = await startServer();
const browsers = [], problems = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// version: steht als window.testVersion in der Seite · slow: ms, bis die zweite Hälfte der Seite kommt · fail: Status statt Seite
async function network() {
  const upstream = new URL(server.base);
  const net = { version: 1, slow: 0, fail: 0, pages: 0 };
  const proxy = createServer((req, res) => {
    const isPage = req.method === "GET" && req.url === "/";
    if (isPage) net.pages++;
    if (isPage && net.fail) { res.writeHead(net.fail, { "Content-Type": "text/html" }).end("Fehlerseite"); return; }
    const headers = { ...req.headers, host: upstream.host };
    if (headers.origin === net.base) headers.origin = server.base;
    if (isPage) for (const k of ["accept-encoding", "if-none-match", "if-modified-since"]) delete headers[k];
    const up = request({ hostname: upstream.hostname, port: upstream.port, method: req.method, path: req.url, headers }, async (r) => {
      if (!isPage || r.statusCode !== 200) { res.writeHead(r.statusCode, r.rawHeaders); r.pipe(res); return; }
      const parts = [];
      for await (const d of r) parts.push(d);
      const html = Buffer.concat(parts).toString().replace('"use strict";', `"use strict"; window.testVersion = ${net.version};`);
      const out = { ...r.headers };
      for (const k of ["etag", "content-length", "transfer-encoding", "connection"]) delete out[k];
      res.writeHead(200, out);
      res.write(html.slice(0, html.length / 2));
      if (net.slow) await wait(net.slow);
      res.end(html.slice(html.length / 2));
    });
    up.on("error", () => res.destroy());
    req.pipe(up);
  });
  const listen = (port) => new Promise((done) => proxy.listen(port, "localhost", done));
  await listen(0);
  const { port } = proxy.address();
  net.base = `http://localhost:${port}`;
  net.cut = async () => { const closed = new Promise((done) => proxy.close(done)); proxy.closeAllConnections(); await closed; };
  net.restore = () => listen(port);
  net.stop = () => { proxy.close(); proxy.closeAllConnections(); };
  return net;
}
async function device(options) {
  const browser = await chromium.launch();
  browsers.push(browser);
  const d = { context: await browser.newContext(options), net: await network() };
  d.page = await d.context.newPage();
  return watch(d);
}
function watch(d) {
  d.page.on("pageerror", (e) => problems.push(e.message));
  d.page.on("dialog", (x) => x.accept());
  return d;
}
// App schliessen und neu starten. Genau ein Seitenaufruf, kein Neuladen.
async function restart(d) {
  const fresh = await d.context.newPage();
  await d.page.close();
  d.page = fresh;
  watch(d);
  return d.page.goto(`${d.net.base}/`);
}
async function signIn(d) {
  await d.page.fill("#password", server.password);
  await d.page.click("button[type=submit]");
  await d.page.waitForURL(`${d.net.base}/`);
}
const until = async (d, fn, arg, what) => {
  try { await d.page.waitForFunction(fn, arg, { timeout: 15000 }); }
  catch { throw new Error(`Nicht eingetreten: ${what}. Anzeige: ${await d.page.evaluate(() => document.querySelector(".sync-st")?.textContent).catch(() => "?")}`); }
};
const ready = (d) => until(d, () => lib.loaded, null, "App gestartet");
const synced = (d) => until(d, () => sync.state === "ok" && !pendingCount(), null, "Synced");
const syncNow = async (d) => { await d.page.evaluate(() => syncNow()); await synced(d); await d.page.evaluate(() => { lastTyped = 0; return applyRemote(); }); };
const version = (d) => d.page.evaluate(() => window.testVersion);
const names = (d) => d.page.evaluate(() => lib.entries.map((e) => e.meta.situation).sort());
// Alles, was irgendwo im Cache Storage liegt
const cached = (d) => d.page.evaluate(async () => {
  const out = [];
  for (const name of await caches.keys()) { const c = await caches.open(name); for (const r of await c.keys()) out.push([new URL(r.url).pathname, await (await c.match(r)).text()]); }
  return out;
});
const SHELL = ["/", "/fonts/ibm-plex-sans-latin-6.0.3.woff2", "/fonts/ibm-plex-sans-latin-ext-6.0.3.woff2"];
// Die App ist von selbst gespeichert, mit dieser Version und beiden Schriften
async function stored(d, v) {
  for (let i = 0; i < 50; i++) {
    const all = await cached(d);
    if (all.length === SHELL.length && all.find(([p]) => p === "/")?.[1].includes(`window.testVersion = ${v};`)) { assert.deepEqual(all.map(([p]) => p).sort(), SHELL); return; }
    await wait(100);
  }
  throw new Error(`App nicht gespeichert: ${(await cached(d)).map(([p]) => p)}`);
}
const offlineStart = async (d, v) => {
  await d.net.cut();
  await restart(d);
  await ready(d);
  assert.equal(await version(d), v);
};
const makeScenario = async (d, name) => {
  await d.page.evaluate(() => openEditor(newEditor({ character: "Ryu" })));
  await d.page.fill(".sp-title-in", name);
  await d.page.click(".save-grp .b2");
  await until(d, (n) => lib.entries.some((e) => e.meta.situation === n), name, `${name} gespeichert`);
};

const steps = [];
const step = (name, fn) => steps.push([name, fn]);
let phone, pc;

step("Erster Besuch mit Login, dann sofort Start ohne Netz, samt Schrift", async () => {
  phone = await device(devices["iPhone 13"]);
  await phone.page.goto(`${phone.net.base}/`);
  assert.equal(new URL(phone.page.url()).pathname, "/login");
  await signIn(phone);
  await stored(phone, 1);
  await offlineStart(phone, 1);
  assert.deepEqual(await phone.page.evaluate(async () => (await document.fonts.load('600 13px "IBM Plex Sans"', "Aş")).map((f) => f.status)), ["loaded", "loaded"]);
  await until(phone, () => document.querySelector(".sync-float").textContent === "Offline", null, "Offline angezeigt");
});

step("Offline ändern, schliessen, offline wieder öffnen, später abgleichen", async () => {
  await makeScenario(phone, "Ohne Netz");
  await restart(phone);
  await ready(phone);
  assert.deepEqual(await names(phone), ["Ohne Netz"]);
  assert.equal(await phone.page.evaluate(() => pendingCount()), 1);
  await phone.net.restore();
  await syncNow(phone);
  pc = await device({ viewport: { width: 1280, height: 800 } });
  await pc.page.goto(`${pc.net.base}/login`);
  await signIn(pc);
  await synced(pc);
  await until(pc, () => lib.entries.length === 1, null, "Szenario am zweiten Gerät");
  assert.deepEqual(await names(pc), ["Ohne Netz"]);
});

step("Manifest wird mit Cookie geladen und ist gültig, nichts verletzt die CSP", async () => {
  const cdp = await pc.context.newCDPSession(pc.page);
  const { url, errors, data } = await cdp.send("Page.getAppManifest");
  assert.equal(url, `${pc.net.base}/manifest.webmanifest`);
  assert.deepEqual(errors, []);
  assert.equal(JSON.parse(data).display, "standalone");
  assert.deepEqual((await cdp.send("Page.getInstallabilityErrors")).installabilityErrors.map((e) => e.errorId).filter((e) => e !== "in-incognito"), []);
  const blocked = [];
  pc.page.on("console", (m) => { if (/Content Security Policy/.test(m.text())) blocked.push(m.text()); });
  await pc.page.goto(`${pc.net.base}/#/settings`);
  await pc.page.reload();
  await synced(pc);
  await wait(500);
  assert.deepEqual(blocked, []);
});

step("Neue Version: mit Netz sofort da, danach auch ohne Netz", async () => {
  phone.net.version = 2;
  await restart(phone);
  await ready(phone);
  assert.equal(await version(phone), 2);
  await stored(phone, 2);
  await wait(300);
  assert.equal(await phone.page.evaluate(() => /new version/.test(document.getElementById("toast").textContent)), false);
  await offlineStart(phone, 2);
  await phone.net.restore();
});

step("Langsames Netz: nach kurzer Zeit die gespeicherte Version, dann ein Hinweis auf die neue", async () => {
  phone.net.version = 3;
  phone.net.slow = 6000;
  const began = Date.now();
  await restart(phone);
  await ready(phone);
  const took = Date.now() - began;
  assert.ok(took > 2500 && took < 5500, `${took} ms`);
  assert.equal(await version(phone), 2);
  await phone.page.evaluate(() => openEditor(newEditor({ character: "Ryu" })));
  await phone.page.fill(".sp-title-in", "Entwurf");
  await stored(phone, 3);
  phone.net.slow = 0;
  await phone.page.click("#toast.show >> text=Reload");
  await until(phone, () => window.testVersion === 3 && lib.loaded, null, "neue Version nach Reload");
  await phone.page.waitForSelector(".sp-title-in");
  assert.equal(await phone.page.inputValue(".sp-title-in"), "Entwurf");
});

step("Lange offene App bemerkt eine neue Version beim Zurückkehren, höchstens einmal pro Stunde", async () => {
  await stored(phone, 3);
  await until(phone, () => shell.last > 0, null, "geprüft");
  phone.net.version = 4;
  const back = () => phone.page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
  const before = phone.net.pages;
  await back();
  await wait(500);
  assert.equal(phone.net.pages, before);
  await phone.page.evaluate(() => { shell.last -= 3601 * 1000; });
  await back();
  await phone.page.waitForSelector("#toast.show >> text=Reload", { timeout: 15000 });
  assert.equal(await version(phone), 3); // nie von selbst neu geladen
});

step("Fremde Styles einer Browser-Erweiterung gelten nicht als neue Version", async () => {
  const d = await device({ viewport: { width: 1280, height: 800 } });
  // wie eine Erweiterung, die ihr <style> einfügt, bevor die Seite geladen ist
  await d.context.addInitScript(() => {
    const el = document.createElement("style");
    el.textContent = ".fremd { color: red; }";
    new MutationObserver((_, o) => { if (document.head) { o.disconnect(); document.head.prepend(el); } }).observe(document, { childList: true, subtree: true });
  });
  await d.page.goto(`${d.net.base}/login`);
  await signIn(d);
  await stored(d, 1);
  await until(d, () => shell.last > 0, null, "geprüft");
  await wait(500);
  assert.equal(await d.page.evaluate(() => document.querySelector("style").textContent), ".fremd { color: red; }");
  assert.equal(await d.page.locator("#toast.show").count(), 0);
  d.net.version = 2; // eine echte neue Version wird weiterhin gemeldet
  await d.page.evaluate(() => storeApp());
  await d.page.click("#toast.show >> text=Reload");
  await until(d, () => window.testVersion === 2 && shell.last > 0, null, "neue Version nach Reload");
  await wait(500);
  assert.equal(await d.page.locator("#toast.show").count(), 0);
  d.net.stop();
});

step("Abgelaufene Anmeldung und neue Version: Login-Seite, Daten und Entwurf bleiben, danach startet die neue ohne Netz", async () => {
  await phone.context.clearCookies();
  phone.net.version = 5;
  await restart(phone);
  assert.equal(new URL(phone.page.url()).pathname, "/login");
  assert.ok((await cached(phone)).some(([p]) => p === "/"), "gespeicherte App ist noch da");
  await signIn(phone);
  await stored(phone, 5);
  await until(phone, () => document.querySelector(".sp-title-in")?.value === "Entwurf", null, "Entwurf ist wieder da");
  assert.deepEqual(await names(phone), ["Ohne Netz"]);
  await offlineStart(phone, 5);
  assert.equal(await phone.page.inputValue(".sp-title-in"), "Entwurf");
  await phone.net.restore();
});

step("«Sign in to sync» im selben Fenster: Ungespeichertes und Undo bleiben", async () => {
  const p = phone.page;
  await syncNow(phone);
  await p.fill(".sp-title-in", "Entwurf 2");
  await p.evaluate(() => { if (histTimer !== null) histCommit(); window.sameWindow = true; });
  const undo = await p.evaluate(() => ed.hist.stack.length);
  assert.ok(undo > 1);
  await phone.context.clearCookies();
  await p.evaluate(() => syncNow());
  await until(phone, () => /^Sign in to sync/.test(document.querySelector(".sync-float").textContent), null, "Hinweis zum Anmelden");
  await p.click(".sync-float");
  const send = async (password) => { await p.fill("dialog[open] input[type=password]", password); await p.click("dialog[open] button[type=submit]"); };
  await send("falsch");
  await p.waitForSelector("dialog[open] >> text=Wrong password");
  if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, "pwa-anmelden.png") });
  await phone.net.cut();
  await send(server.password);
  await p.waitForSelector("dialog[open] >> text=No connection");
  await phone.net.restore();
  await send(server.password);
  await synced(phone);
  assert.equal(await p.locator("dialog").count(), 0);
  assert.deepEqual(await p.evaluate(() => [window.sameWindow, document.querySelector(".sp-title-in").value, ed.dirty, ed.hist.stack.length]), [true, "Entwurf 2", true, undo]);
  assert.equal(phone.context.pages().length, 1);
});

step("Serverfehler: die gespeicherte App startet, die Fehlerseite wird nicht gespeichert", async () => {
  phone.net.fail = 503;
  await restart(phone);
  await ready(phone);
  assert.equal(await version(phone), 5);
  await wait(500);
  phone.net.fail = 0;
  await stored(phone, 5);
});

step("Im Speicher liegt nur die App, nichts aus /api/ und nichts vom Login", async () => {
  for (const d of [phone, pc]) {
    const all = await cached(d);
    assert.deepEqual(all.map(([p]) => p).sort(), SHELL);
    const text = all.find(([p]) => p === "/")[1];
    assert.ok(text.includes("const OWN_CODE") && !text.includes("Ohne Netz") && !text.includes("Passwort") && !text.includes(server.password));
  }
});

step("Aussparung und unterer Balken verdecken nichts, hoch und quer", async () => {
  const d = await device({ ...devices["iPhone 13"] });
  await d.page.goto(`${d.net.base}/login`);
  await signIn(d);
  await synced(d);
  const cdp = await d.context.newCDPSession(d.page);
  for (const [size, insets] of [[{ width: 390, height: 844 }, { top: 47, right: 0, bottom: 34, left: 0 }], [{ width: 844, height: 390 }, { top: 0, right: 47, bottom: 21, left: 47 }]]) {
    await d.page.setViewportSize(size);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
    await until(d, (i) => safe("t") === i.top && safe("l") === i.left, insets, "Aussparung simuliert");
    const check = async (what, ...selectors) => {
      await wait(350); // Einblenden des Toasts
      const bad = await d.page.evaluate(([list, i]) => list.flatMap((s) => {
        const els = [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length);
        if (!els.length) return [`${s} fehlt`];
        return els.map((e) => e.getBoundingClientRect()).filter((r) => r.top < i.top || r.left < i.left || r.right > innerWidth - i.right || r.bottom > innerHeight - i.bottom).map((r) => `${s} ${JSON.stringify(r)}`);
      }), [selectors, insets]);
      assert.deepEqual(bad, [], what);
      assert.equal(await d.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${what}: nicht breiter als der Bildschirm`);
      if (process.env.E2E_SHOTS) await d.page.screenshot({ path: join(process.env.E2E_SHOTS, `pwa-${size.width}-${what}.png`) });
    };
    await d.page.evaluate(() => { setSideHidden(true); location.hash = "#/settings"; toast("Testmeldung"); });
    await d.page.waitForSelector(".set-row");
    await check("zu", ".sb-open", ".sync-float", ".page-title", "#toast");
    await d.page.evaluate(() => setSideHidden(false));
    await check("offen", ".sb-brand", ".sb-collapse", ".sb-search");
    await d.page.evaluate(() => { const s = document.getElementById("side"); s.scrollTop = s.scrollHeight; });
    await check("unten", ".logout button");
    await d.page.evaluate(() => { const s = document.getElementById("side"); s.scrollTop = 0; setSideHidden(true); signInDialog(); });
    await check("dialog", "dialog[open]");
    await d.page.click("dialog[open] >> text=Cancel");
    await d.page.evaluate(() => openMenuAt(innerWidth, innerHeight, [["Eins", () => {}], ["Zwei", () => {}]]));
    await check("menu", ".menu-pop");
    await d.page.evaluate(() => closeMenu());
  }
  d.net.stop();
});

step("Log out während eines laufenden Downloads: nichts bleibt gespeichert, ohne Netz startet nichts", async () => {
  phone.net.slow = 6000;
  await restart(phone); // die gespeicherte kommt, der Download läuft noch
  await ready(phone);
  await phone.page.evaluate(() => { ed = null; setSideHidden(false); });
  await phone.page.click("text=Log out");
  await phone.page.waitForURL("**/login");
  assert.deepEqual(await cached(phone), []);
  await wait(5000);
  assert.deepEqual(await cached(phone), []);
  assert.equal(await phone.page.evaluate(async () => (await caches.keys()).length), 0);
  phone.net.slow = 0;
  await phone.net.cut();
  await assert.rejects(restart(phone), /ERR_CONNECTION_REFUSED|ERR_FAILED/);
  await phone.net.restore();
});

step("Log out, erneuter Login, dann sofort Start ohne Netz", async () => {
  await restart(phone);
  await signIn(phone);
  await synced(phone);
  await stored(phone, 5);
  await phone.page.evaluate(() => setSideHidden(false));
  await phone.page.click("text=Log out");
  await phone.page.waitForURL("**/login");
  assert.deepEqual(await cached(phone), []);
  await signIn(phone);
  await until(phone, () => lib.entries.length === 1, null, "Daten vom Server");
  await stored(phone, 5);
  await offlineStart(phone, 5);
  assert.deepEqual(await names(phone), ["Ohne Netz"]);
  await phone.net.restore();
});

let failed = false;
try {
  for (const [name, fn] of steps) { await fn(); console.log(`ok - ${name}`); }
  assert.deepEqual(problems, [], "Fehler auf der Seite");
} catch (e) {
  failed = true;
  console.error(e, problems, server.log().slice(-1500));
} finally {
  await Promise.all(browsers.map((b) => b.close()));
  server.stop();
}
process.exit(failed ? 1 : 0);
