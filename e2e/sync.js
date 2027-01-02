// Zwei getrennte Browser (PC und Handy) gegen `wrangler dev` mit lokaler D1. Start: npm run e2e
// Braucht Playwright mit Chromium (npm install --no-save playwright && npx playwright install chromium).
// Alle Daten sind erfunden.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "./server.js";

const { chromium, devices } = createRequire(import.meta.url)("playwright");
const tmp = mkdtempSync(join(tmpdir(), "nashcalc-e2e-files-"));
const server = await startServer();
const pcBrowser = await chromium.launch(), phoneBrowser = await chromium.launch();
const problems = [];

async function device(browser, options) {
  const context = await browser.newContext({ ...options, acceptDownloads: true, serviceWorkers: "block" }); // den Service Worker prüft pwa.js
  return { context, page: await open(context, "/login", true) };
}
async function open(context, path = "/", login = false) {
  const page = await context.newPage();
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("dialog", (d) => d.accept());
  await page.goto(server.base + path);
  if (login) await signIn(page);
  return page;
}
async function signIn(page) {
  await page.fill("#password", server.password);
  await page.click("button[type=submit]");
  await page.waitForURL(`${server.base}/`);
}
const until = async (page, fn, arg, what) => {
  try { await page.waitForFunction(fn, arg, { timeout: 15000 }); }
  catch { throw new Error(`Nicht eingetreten: ${what}. Anzeige: ${await page.evaluate(() => document.querySelector(".sync-st")?.textContent).catch(() => "?")}`); }
};
const synced = (page) => until(page, () => sync.state === "ok" && !pendingCount(), null, "Synced");
// Abgleichen und das Ergebnis gleich zeigen (die App wartet sonst nach dem Tippen ein paar Sekunden damit).
const syncNow = async (page) => { await page.evaluate(() => syncNow()); await synced(page); await page.evaluate(() => { lastTyped = 0; return applyRemote(); }); };
const names = (page) => page.evaluate(() => lib.entries.map((e) => e.meta.situation).sort());
const setSituation = (page, name) => page.fill(".sp-title-in", name);
const makeScenario = async (page, name) => {
  await page.evaluate(() => openEditor(newEditor({ character: "Ryu" })));
  await setSituation(page, name);
  await page.click(".save-grp .b2");
  await until(page, (n) => lib.entries.some((e) => e.meta.situation === n), name, `${name} gespeichert`);
};
const setPayoff = (page, name, value) => page.evaluate(async ([n, v]) => {
  const e = lib.entries.find((x) => x.meta.situation === n);
  await writeScenario(e.dirs, e.file, { ...e.data, payoffs: [v, "0", "0", "0"] });
  await loadLibrary();
}, [name, value]);
const payoff = (page, name) => page.evaluate((n) => lib.entries.find((x) => x.meta.situation === n)?.data.payoffs[0], name);
const upload = async (page, button, file) => {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.click(button)]);
  await chooser.setFiles(file);
  await page.waitForSelector("dialog[open]");
  return page.innerText("dialog[open]");
};

const steps = [];
const step = (name, fn) => steps.push([name, fn]);
let pc, phone;

step("App startet nach dem Login leer, auch am Handy", async () => {
  pc = await device(pcBrowser, { viewport: { width: 1280, height: 800 } });
  phone = await device(phoneBrowser, devices["iPhone 13"]);
  for (const d of [pc, phone]) { await synced(d.page); assert.deepEqual(await names(d.page), []); }
  assert.equal(await phone.page.locator(".sync-float").isVisible(), true);
  assert.equal(await phone.page.innerText(".sync-float"), "Synced");
  assert.equal(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

step("Szenario, Combo, Move und Lab wandern in beide Richtungen", async () => {
  await makeScenario(pc.page, "Testlage");
  await pc.page.evaluate(async () => {
    lib.combos.Ryu = [{ id: "c1", character: "Ryu", route: "2MP > 5HP", name: "Testcombo", dmg: 1000, hit: "normal", drink: null, family: null }];
    await saveCombos("Ryu");
    movesOf("Ryu").push({ ...newLibMove("Testmove", "strike"), id: "m1" });
    await saveMoves("Ryu");
    labStore("Ryu").labs.Generic = { adv: 3, maxD: 10, pay: {}, edits: {}, atk: ["m1"], dfn: [] };
    saveLab("Ryu");
  });
  await pc.page.waitForTimeout(500);
  await synced(pc.page); // ohne Zutun, kurz nach der Änderung
  await syncNow(phone.page);
  assert.deepEqual(await phone.page.evaluate(() => [lib.entries[0].path, lib.combos.Ryu[0].name, lib.moves.Ryu[0].name, lib.timing.Ryu.labs.Generic.atk[0]]),
    [await pc.page.evaluate(() => lib.entries[0].path), "Testcombo", "Testmove", "m1"]);
  await makeScenario(phone.page, "Vom Handy");
  await syncNow(phone.page); await syncNow(pc.page);
  assert.deepEqual(await names(pc.page), ["Testlage", "Vom Handy"]);
});

step("Verschiedene Combos auf zwei Geräten bleiben beide erhalten", async () => {
  for (const [d, id] of [[pc, "cpc"], [phone, "cphone"]]) await d.page.evaluate(async (i) => {
    lib.combos.Ryu.push({ id: i, character: "Ryu", route: "5HP", name: i, dmg: 1, hit: "normal", drink: null, family: null });
    await saveCombos("Ryu");
  }, id);
  await syncNow(pc.page); await syncNow(phone.page); await syncNow(pc.page);
  for (const d of [pc, phone]) assert.deepEqual(await d.page.evaluate(() => lib.combos.Ryu.map((c) => c.id).sort()), ["c1", "cpc", "cphone"]);
});

step("Konflikt: die neuere Änderung gewinnt auf beiden Geräten", async () => {
  await phone.context.setOffline(true);
  await setPayoff(phone.page, "Testlage", "111"); // älter, kommt später an
  await pc.page.waitForTimeout(1200);
  await setPayoff(pc.page, "Testlage", "222");
  await syncNow(pc.page);
  await phone.context.setOffline(false);
  await syncNow(phone.page); await syncNow(pc.page);
  assert.deepEqual([await payoff(pc.page, "Testlage"), await payoff(phone.page, "Testlage")], ["222", "222"]);
});

step("Gelöschtes taucht nicht wieder auf, der Papierkorb ist auf beiden Geräten", async () => {
  await phone.context.setOffline(true);
  await setPayoff(phone.page, "Vom Handy", "5"); // ältere Änderung an etwas, das gleich gelöscht wird
  await pc.page.waitForTimeout(1200);
  await pc.page.evaluate(() => deleteScenarioWithUndo(lib.entries.find((e) => e.meta.situation === "Vom Handy"), render));
  await syncNow(pc.page);
  await phone.context.setOffline(false);
  await syncNow(phone.page); await syncNow(pc.page);
  for (const d of [pc, phone]) {
    assert.deepEqual(await names(d.page), ["Testlage"]);
    assert.equal(await d.page.evaluate(() => trashList().length), 1);
  }
  await phone.page.evaluate(() => { location.hash = "#/deleted"; });
  await phone.page.click("text=Restore");
  await until(phone.page, () => lib.entries.length === 2, null, "wiederhergestellt");
  await syncNow(phone.page); await syncNow(pc.page);
  assert.deepEqual(await names(pc.page), ["Testlage", "Vom Handy"]);
  assert.equal(await pc.page.evaluate(() => trashList().length), 0);
});

step("Offline geändert, App geschlossen: beim nächsten Öffnen mit Netz wird übertragen", async () => {
  await phone.context.setOffline(true);
  await makeScenario(phone.page, "Ohne Netz");
  await until(phone.page, () => document.querySelector(".sync-float").textContent === "Offline · 1 pending", null, "Offline mit 1 pending");
  await phone.page.close();
  await phone.context.setOffline(false);
  phone.page = await open(phone.context);
  await synced(phone.page);
  await syncNow(pc.page);
  assert.ok((await names(pc.page)).includes("Ohne Netz"));
});

step("Beim Zurückkehren in die App wird abgeglichen", async () => {
  await setPayoff(pc.page, "Testlage", "333");
  await syncNow(pc.page);
  await phone.page.waitForTimeout(2100);
  await phone.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await until(phone.page, () => lib.entries.find((e) => e.meta.situation === "Testlage").data.payoffs[0] === "333", null, "neuer Stand am Handy");
});

step("Offen und sichtbar: fremde Änderung erscheint ohne Zutun, die Anzeige flackert nicht", async () => {
  // dazu ein Tab, der sich für unsichtbar hält: er darf in der Zeit nichts anfragen
  const hidden = await open(pc.context);
  await synced(hidden);
  await hidden.evaluate(() => Object.defineProperty(document, "visibilityState", { get: () => "hidden" }));
  let hiddenCalls = 0, phoneCalls = 0;
  hidden.on("request", (r) => { if (r.url().includes("/api/")) hiddenCalls++; });
  await syncNow(phone.page);
  phone.page.on("request", (r) => { if (r.url().includes("/api/")) phoneCalls++; });
  await phone.page.evaluate(() => {
    window.seen = new Set();
    new MutationObserver(() => seen.add(document.querySelector(".sync-float").textContent)).observe(document.querySelector(".sync-float"), { childList: true });
  });
  await setPayoff(pc.page, "Testlage", "334");
  await phone.page.waitForFunction(() => lib.entries.find((e) => e.meta.situation === "Testlage").data.payoffs[0] === "334", null, { timeout: 30000 });
  assert.deepEqual(await phone.page.evaluate(() => [...seen]), ["Synced"]);
  assert.ok(phoneCalls <= 2, `${phoneCalls} Anfragen`);
  assert.equal(hiddenCalls, 0);
  // nach Fehlern, ohne Netz oder abgemeldet greift der 20-Sekunden-Takt nicht
  assert.deepEqual(await phone.page.evaluate(() => {
    const old = { ...sync };
    const due = (over) => { Object.assign(sync, { last: 0, timer: null, running: null }, over); const r = pollDue(); Object.assign(sync, old); return r; };
    return [due({}), due({ fails: 1 }), due({ state: "login" }), due({ last: Date.now() - 15000 })];
  }), [true, false, false, false]);
  await phone.context.setOffline(true);
  assert.equal(await phone.page.evaluate(() => { const { last } = sync; sync.last = 0; const r = pollDue(); sync.last = last; return r; }), false);
  await phone.context.setOffline(false);
  await hidden.close();
});

step("Ungespeichertes übersteht fremde Änderung, Löschung und Neuladen", async () => {
  const p = phone.page;
  await p.evaluate(() => openEditor(editorFromEntry(lib.entries.find((e) => e.meta.situation === "Ohne Netz"))));
  await setSituation(p, "Mein Entwurf");
  await pc.page.evaluate(() => deleteScenarioWithUndo(lib.entries.find((e) => e.meta.situation === "Ohne Netz"), render));
  await syncNow(pc.page);
  await syncNow(p);
  await until(p, () => location.hash === "#/edit", null, "Entwurf ist jetzt neu");
  assert.equal(await p.inputValue(".sp-title-in"), "Mein Entwurf");
  await p.waitForTimeout(300);
  await p.close();
  phone.page = await open(phone.context);
  await phone.page.waitForSelector(".sp-title-in");
  assert.equal(await phone.page.inputValue(".sp-title-in"), "Mein Entwurf");
  await phone.page.click(".save-grp .b2");
  await until(phone.page, () => lib.entries.some((e) => e.meta.situation === "Mein Entwurf"), null, "gespeichert");
  await syncNow(phone.page); await syncNow(pc.page);
  assert.deepEqual(await names(pc.page), ["Mein Entwurf", "Testlage", "Vom Handy"]);
});

step("Anmeldung abgelaufen: nichts geht verloren, nach neuem Login geht es weiter", async () => {
  await phone.context.clearCookies();
  await setPayoff(phone.page, "Testlage", "444");
  await until(phone.page, () => document.querySelector(".sync-float").textContent === "Sign in to sync · 1 pending", null, "Hinweis zum Anmelden");
  await phone.page.click(".sync-float");
  await phone.page.fill("dialog[open] input[type=password]", server.password);
  await phone.page.click("dialog[open] button[type=submit]");
  await synced(phone.page);
  await syncNow(phone.page); await syncNow(pc.page);
  assert.equal(await payoff(pc.page, "Testlage"), "444");
});

// Unter Android teilen sich installierte App und Browser-Tab Speicher und Sync-Sperre, und das System bremst den Tab im Hintergrund.
step("Ein gebremster Tab im Hintergrund hält die offene App nicht auf", async () => {
  const p = phone.page;
  const hide = (page) => page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }); document.dispatchEvent(new Event("visibilitychange")); });
  const change = async (value) => { // Dauer vom Speichern bis «Synced»
    const began = Date.now();
    await setPayoff(p, "Testlage", value);
    await until(p, () => pendingCount() === 0 && sync.state === "ok" && !sync.running, null, "abgeglichen");
    return Date.now() - began;
  };
  await syncNow(p);
  // 1. Der Tab bleibt stehen, sobald er aus IndexedDB liest: seine Transaktion bliebe offen
  const tab = await open(phone.context);
  await synced(tab);
  await hide(tab);
  await tab.evaluate(() => {
    const getAll = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...a) { const r = getAll.apply(this, a); for (const t = Date.now(); Date.now() - t < 6000;); return r; };
  });
  const slowStore = await change("501");
  assert.ok(slowStore < 4000, `${slowStore} ms mit belegtem Speicher`);
  await tab.evaluate(() => { delete document.visibilityState; document.dispatchEvent(new Event("visibilitychange")); });
  await until(tab, () => lib.entries.find((e) => e.meta.situation === "Testlage").data.payoffs[0] === "501", null, "Tab holt beim Zurückkehren auf");
  await tab.close();
  // 2. Der Tab wird mitten in einem Abgleich eingefroren und gibt die Sperre nicht mehr her
  const frozen = await open(phone.context);
  await synced(frozen);
  await frozen.route("**/api/sync/**", () => { /* bleibt ohne Antwort */ });
  await frozen.evaluate(() => { syncNow(); });
  await until(frozen, async () => (await navigator.locks.query()).held.some((l) => l.name === "nashcalc-sync"), null, "Sperre belegt");
  await hide(frozen);
  await (await phone.context.newCDPSession(frozen)).send("Page.setWebLifecycleState", { state: "frozen" });
  const slowLock = await change("502");
  assert.ok(slowLock < 8000, `${slowLock} ms mit belegter Sperre`);
  const next = await change("503"); // danach wieder ohne Wartezeit
  assert.ok(next < 4000, `${next} ms danach`);
  await frozen.close();
  await syncNow(pc.page);
  assert.equal(await payoff(pc.page, "Testlage"), "503");
});

step("Serverfehler: bleibt ausstehend, wachsender Abstand, kleinere Pakete", async () => {
  let calls = 0;
  await pc.context.route("**/api/sync/**", (r) => { calls++; return r.fulfill({ status: 503, body: "error code: 1102" }); });
  await setPayoff(pc.page, "Testlage", "555");
  await until(pc.page, () => sync.state === "error", null, "Error");
  assert.equal(await pc.page.evaluate(() => document.querySelector(".sb-tools .sync-st").textContent), "Sync error · 1 pending");
  const first = calls;
  await setPayoff(pc.page, "Testlage", "556"); // löst keinen zusätzlichen Versuch aus
  await pc.page.waitForTimeout(2500);
  assert.equal(calls, first);
  await until(pc.page, () => sync.fails >= 2, null, "zweiter Versuch");
  assert.ok(await pc.page.evaluate(() => sync.bytes) < 128 * 1024);
  await pc.context.unroute("**/api/sync/**");
  await syncNow(pc.page); await syncNow(phone.page);
  assert.equal(await payoff(phone.page, "Testlage"), "556");
});

const month = (m, league, shift = 0) => {
  const chars = Array.from({ length: 32 }, (_, i) => `Figur ${i}`).concat("Ryu");
  return { month: m, league, chars: Object.fromEntries(chars.map((c, i) => [c, { total: 50, vs: Object.fromEntries(chars.map((o, j) => [o, { v: 40.1 + ((i * 7 + j * 3 + shift) % 200) / 10, low: j % 5 === 0 }])) }])) };
};
step("Zu langer Name: verständliche Meldung, die Eingabe bleibt", async () => {
  const p = phone.page, name = "Lang ".repeat(60).trim();
  const before = await p.evaluate(() => store.docs.size);
  await p.evaluate(() => openEditor(newEditor({ character: "Ryu" })));
  await setSituation(p, name);
  await p.click(".save-grp .b2");
  await until(p, () => /name is too long/.test(document.getElementById("toast").textContent), null, "Meldung zum Namen");
  assert.equal(await p.inputValue(".sp-title-in"), name);
  assert.deepEqual(await p.evaluate(() => [store.docs.size, ed.dirty || !ed.orig, pendingCount()]), [before, true, 0]);
  await setSituation(p, "Kurz"); // gekürzt geht es ohne weitere Eingabe
  await p.click(".save-grp .b2");
  await until(p, () => lib.entries.some((e) => e.meta.situation === "Kurz"), null, "gekürzt gespeichert");
  await p.evaluate(() => deleteScenarioWithUndo(lib.entries.find((e) => e.meta.situation === "Kurz"), () => { ed = null; location.hash = "#/"; }));
  await syncNow(p); await syncNow(pc.page);
});

step("Abgelehnter Datensatz blockiert nichts und lässt sich ganz löschen", async () => {
  const p = pc.page;
  // so, wie ihn eine frühere Fassung der App gespeichert hätte; dazu einer, der dort schon gelöscht wurde
  await p.evaluate(async () => {
    const row = (name, data) => ({ key: `scenario/ryu/offense/${name.repeat(250)}.json`, data, at: Date.now(), rev: crypto.randomUUID(), base: null, dirty: 1 });
    await idbTx("readwrite", ({ docs }) => {
      docs.put(row("x", JSON.stringify({ attacker_moves: ["Test"], defender_moves: ["Test"], payoffs: ["1"], context: { situation: "Abgelehnt" } })));
      docs.put(row("y", null));
    });
    await loadStore(); await loadLibrary();
  });
  await setPayoff(p, "Testlage", "777");
  await p.evaluate(() => syncNow());
  await until(p, () => sync.state === "error" && pendingCount() === 1, null, "nur der abgelehnte ist noch ausstehend");
  await syncNow(phone.page);
  assert.equal(await payoff(phone.page, "Testlage"), "777");
  // Ein Backup lässt ihn aus und nennt ihn beim Namen. Was nur auf den Abgleich wartet, ist dabei.
  await pc.context.setOffline(true);
  await setPayoff(p, "Testlage", "778");
  const [dl] = await Promise.all([p.waitForEvent("download"), p.evaluate(() => exportBackup())]);
  const file = join(tmp, "ohne-abgelehnten.json");
  await dl.saveAs(file);
  const hint = await p.innerText("dialog[open]");
  assert.match(hint, /Not in the backup/);
  assert.match(hint, /Scenarios: Ryu · Offense · Abgelehnt/);
  assert.doesNotMatch(hint, /Testlage/);
  const docs = JSON.parse(readFileSync(file, "utf8")).docs;
  assert.equal(docs.find((d) => d.data.context?.situation === "Testlage").data.payoffs[0], "778");
  assert.equal(docs.length, await p.evaluate(() => [...store.docs.values()].filter((r) => r.data !== null).length - 1));
  assert.equal(await p.evaluate((f) => readBackup(f).length, { nashcalc: "backup", version: 1, docs }), docs.length);
  if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, "export-hinweis.png") });
  await p.click("dialog .b2");
  await pc.context.setOffline(false);
  const trash = await p.evaluate(() => trashList().length);
  await p.evaluate(() => deleteScenarioWithUndo(lib.entries.find((e) => e.meta.situation === "Abgelehnt"), render));
  await synced(p);
  await syncNow(p);
  assert.deepEqual(await p.evaluate(async () => [(await idbTx("readonly", ({ docs }) => idbReq(docs.getAllKeys()))).filter((k) => !docKind(k)).length, trashList().length]), [0, trash]);
  assert.ok(!(await names(p)).includes("Abgelehnt"));
});

step("Matchups-Datei mit rund 1,4 MB: Vorschau, Übernahme, zweites Gerät", async () => {
  const months = {};
  for (let i = 0; i < 24; i++) { const m = `${2020 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`; months[`${m}|Master`] = month(m, "Master"); }
  const file = join(tmp, "matchups.json");
  // ein Monat ist schon da, mit anderen Zahlen; einer ist genau gleich
  await pc.page.evaluate(async ([a, b]) => { await putDocs([{ key: "matchup/2020-01|Master", value: a }, { key: "matchup/2020-02|Master", value: b }]); await loadLibrary(); }, [month("2020-01", "Master", 9), months["2020-02|Master"]]);
  writeFileSync(file, JSON.stringify({ months }, null, 2));
  const size = readFileSync(file).length;
  assert.ok(size > 1.3e6, `Datei hat nur ${size} Bytes`);
  await pc.page.evaluate(() => { location.hash = "#/matchups"; });
  const text = await upload(pc.page, "text=Import file", file);
  assert.match(text, /NEW\n+Mar 2020 · Master/);
  assert.match(text, /REPLACED\n+Jan 2020 · Master\n+UNCHANGED\n+Feb 2020 · Master/);
  assert.equal(await pc.page.evaluate(() => Object.keys(lib.matchups.months).length), 2); // noch nichts übernommen
  await pc.page.click("text=Import 23 months");
  await until(pc.page, () => Object.keys(lib.matchups.months).length === 24, null, "übernommen");
  await syncNow(pc.page); await syncNow(phone.page);
  assert.equal(await phone.page.evaluate(() => JSON.stringify(lib.matchups.months)), JSON.stringify(months));
  await pc.page.click("text=+ Import month"); // der bisherige Weg
  await pc.page.fill(".mu-paste", JSON.stringify({ nashcalc: "buckler-dia", month: "2022-01", league: "MASTER", rows: [{ name: "RYU", slug: "ryu", vals: { __total: { v: 5 }, ryu: { v: 5.1, low: false } } }] }));
  await pc.page.evaluate(() => { const m = document.querySelector("dialog input[type=month]"); m.type = "text"; m.value = "2022-13"; }); // wie in Browsern ohne Monatsfeld
  await pc.page.click("dialog .btn.primary");
  assert.match(await pc.page.innerText("#toast"), /01 to 12/);
  await pc.page.fill("dialog input.inp:not(textarea)", "2022-01");
  await pc.page.click("dialog .btn.primary");
  await until(pc.page, () => Object.keys(lib.matchups.months).length === 25, null, "Monat eingefügt");
  await syncNow(pc.page); await syncNow(phone.page);
  assert.equal(await phone.page.evaluate(() => lib.matchups.months["2022-01|Master"].chars.Ryu.total), 50);
});

step("Backup: Export, Änderungen, Einlesen stellt alles auf beiden Geräten wieder her", async () => {
  const dump = (page) => page.evaluate(() => JSON.stringify([...store.docs.values()].filter((r) => r.data !== null).map((r) => [r.key, r.data]).sort()));
  const before = await dump(pc.page);
  await pc.page.evaluate(() => { location.hash = "#/settings"; });
  const [dl] = await Promise.all([pc.page.waitForEvent("download"), pc.page.click("text=Export")]);
  const file = join(tmp, "backup.json");
  await dl.saveAs(file);
  await phone.page.evaluate(async () => { // am anderen Gerät ändern und löschen
    const [a, b] = lib.entries;
    await putDocs([{ key: `scenario/${a.path}` }, { key: `scenario/${b.path}`, value: { ...b.data, payoffs: ["9"] } }, { key: "combo/ryu/c1" }]);
  });
  await syncNow(phone.page);
  // pc kennt das noch nicht, sein Stand ist gleich dem Backup; es muss trotzdem überall gelten
  const text = await upload(pc.page, "button:has-text('Restore')", file);
  assert.match(text, /NEW\n+None\n+REPLACED\n+None\n+UNCHANGED\n+Scenarios: 3/);
  await pc.page.click("dialog .b2");
  await until(pc.page, () => !document.querySelector("dialog"), null, "eingelesen");
  await syncNow(pc.page); await syncNow(phone.page);
  assert.equal(await dump(pc.page), before);
  assert.equal(await dump(phone.page), before);
  const refused = (docs) => pc.page.evaluate((d) => { try { readBackup({ nashcalc: "backup", version: 1, docs: d }); return ""; } catch (e) { return e.message; } }, docs);
  const sc = { attacker_moves: [], defender_moves: [] }, bin = { dirs: [], file: "x.json", at: Date.now(), data: sc };
  assert.equal(await refused([{ key: "scenario/x.json", data: sc }, { key: "trash/d1", data: bin }]), "");
  assert.match(await refused([{ key: `scenario/${`${"x".repeat(99)}/`.repeat(5)}x.json`, data: sc }]), /can't be read/);
  assert.match(await refused([{ key: "trash/d1", data: { ...bin, data: [] } }]), /can't be read/);
  writeFileSync(file, JSON.stringify({ nashcalc: "backup", version: 1, docs: [{ key: "scenario/../x.json", data: {} }] }));
  const [chooser] = await Promise.all([pc.page.waitForEvent("filechooser"), pc.page.click("button:has-text('Restore')")]);
  await chooser.setFiles(file);
  await until(pc.page, () => /can't be read/.test(document.getElementById("toast").textContent), null, "fehlerhaftes Backup abgelehnt");
});

step("Log out löscht die lokale Kopie, nach dem Login kommt alles vom Server", async () => {
  const before = await names(phone.page);
  await phone.page.evaluate(() => setSideHidden(false));
  await phone.page.click("text=Log out");
  await phone.page.waitForURL("**/login");
  assert.equal(await phone.page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open("nashcalc");
    r.onsuccess = () => { const t = r.result.transaction(["docs", "kv"]); const a = t.objectStore("docs").count(), b = t.objectStore("kv").count(); t.oncomplete = () => { r.result.close(); res(a.result + b.result); }; };
  })), 0);
  await signIn(phone.page);
  await synced(phone.page);
  await until(phone.page, (n) => lib.entries.length === n, before.length, "Daten vom Server");
  assert.deepEqual(await names(phone.page), before);
});

let failed = false;
try {
  for (const [name, fn] of steps) { await fn(); console.log(`ok - ${name}`); }
  assert.deepEqual(problems, [], "Fehler auf der Seite");
  if (process.env.E2E_SHOTS) for (const [n, d] of [["pc", pc], ["phone", phone]]) for (const v of ["", "matchups", "settings"]) {
    await d.page.evaluate((x) => { location.hash = `#/${x}`; }, v);
    await d.page.waitForTimeout(300);
    await d.page.screenshot({ path: join(process.env.E2E_SHOTS, `${n}-${v || "home"}.png`) });
  }
} catch (e) {
  failed = true;
  console.error(e, problems, server.log().slice(-1500));
} finally {
  await Promise.all([pcBrowser.close(), phoneBrowser.close()]);
  server.stop();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
