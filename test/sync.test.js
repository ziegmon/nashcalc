import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker, { createToken } from "../worker/index.js";

const ORIGIN = "https://nashcalc.test";
const PASSWORD = randomBytes(24).toString("hex");
const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);

// D1 mit node:sqlite nachgebildet: nur, was der Worker benutzt. batch() ist wie bei D1 eine Transaktion.
function fakeD1() {
  const sqlite = new DatabaseSync(":memory:");
  const run = ({ sql, args }) => {
    assert.ok(args.length <= 100 && sql.length <= 100_000, "D1-Limit");
    for (const a of args) assert.ok(typeof a !== "string" || Buffer.byteLength(a) <= 2_000_000, "D1-Limit");
    return { results: sqlite.prepare(sql).all(...args).map((r) => ({ ...r })) };
  };
  const statement = (sql, args = []) => ({
    sql, args, bind: (...a) => statement(sql, a),
    run: async () => run({ sql, args }), first: async () => run({ sql, args }).results[0] ?? null,
  });
  return {
    sqlite, prepare: (sql) => statement(sql),
    async batch(list) {
      sqlite.exec("BEGIN");
      try { const out = list.map(run); sqlite.exec("COMMIT"); return out; } catch (e) { sqlite.exec("ROLLBACK"); throw e; }
    },
  };
}
const setup = () => ({ LOGIN_PASSWORD: PASSWORD, DB: fakeD1(), ASSETS: { fetch: async () => new Response("APP") } });
async function call(env, path, { expires = now() + 90 * DAY, headers, ...init } = {}) {
  return worker.fetch(new Request(ORIGIN + path, { ...init, headers: { Cookie: `__Host-nashcalc=${await createToken(PASSWORD, expires)}`, Origin: ORIGIN, ...headers } }), env);
}

// Erfundene Testdaten
const scenario = (name) => ({ attacker_moves: ["Test A"], defender_moves: ["Test B"], payoffs: ["1"], context: { situation: name } });
const change = (key, value, over = {}) => ({ key, at: Date.now(), rev: randomUUID(), base: null, deleted: value === null, value, ...over });
const encode = (changes, at = Date.now()) => [JSON.stringify({ now: at, changes: changes.map(({ value: _, ...c }) => c) }),
  ...changes.filter((c) => !c.deleted).map((c) => (typeof c.value === "string" ? c.value : JSON.stringify(c.value)))].join("\n");
const post = (env, body) => call(env, "/api/sync/push", { method: "POST", body });
async function push(env, changes, at) {
  const res = await post(env, encode(changes, at));
  const body = await res.text();
  assert.equal(res.status, 200, body);
  return JSON.parse(body).results.map((r) => r.state);
}
async function pullPage(env, query) {
  const res = await call(env, `/api/sync/pull?${query}`);
  assert.equal(res.status, 200);
  const lines = (await res.text()).split("\n");
  const head = JSON.parse(lines[0]);
  let n = 1;
  const docs = head.docs.map((d) => ({ ...d, value: d.deleted ? null : JSON.parse(lines[n++]) }));
  assert.equal(n, lines.length);
  return { ...head, docs };
}
const pull = (env, since = 0) => pullPage(env, `since=${since}`);
const versions = (env) => env.DB.sqlite.prepare("SELECT key, rev, data FROM versions").all();
const KEY = "scenario/ryu/offense/test.json";

test("alle API-Wege verlangen die Anmeldung, auch ohne Zugriff auf die Datenbank", async () => {
  const env = setup();
  for (const [path, method] of [["/api/sync/pull", "GET"], ["/api/sync/push", "POST"], ["/api/sync", "GET"], ["/api/", "DELETE"]]) {
    const res = await worker.fetch(new Request(ORIGIN + path, { method, headers: { Origin: ORIGIN } }), env);
    assert.equal(res.status, 401, path);
  }
  assert.equal(env.DB.sqlite.prepare("SELECT count(*) AS n FROM sqlite_master").get().n, 0);
  assert.equal((await call(env, "/api/sync/push", { method: "POST", headers: { Origin: "https://evil.test" }, body: "x" })).status, 403);
});

test("unbekannte Wege, falsche Methode, fehlende Datenbank", async () => {
  const env = setup();
  assert.equal((await call(env, "/api/x")).status, 404);
  assert.equal((await call(env, "/api/sync/push")).status, 405);
  assert.equal((await call(env, "/api/sync/pull", { method: "POST" })).status, 405);
  assert.equal((await call({ ...env, DB: undefined }, "/api/sync/pull")).status, 503);
});

test("Tabellen entstehen von selbst, auch bei gleichzeitigem ersten Zugriff, mit Schema-Version", async () => {
  const env = setup();
  const second = { ...env, DB: { ...env.DB } }; // zweite Instanz, gleiche Datenbank
  const res = await Promise.all([call(env, "/api/sync/pull"), call(second, "/api/sync/pull")]);
  assert.deepEqual(res.map((r) => r.status), [200, 200]);
  assert.equal(env.DB.sqlite.prepare("SELECT value FROM meta WHERE name = 'schema_version'").get().value, "1");
  await push(env, [change(KEY, scenario("bleibt"))]);
  assert.equal((await pull({ ...env, DB: { ...env.DB } })).docs.length, 1);
  // ein älterer Worker fasst eine neuere Datenbank nicht an
  env.DB.sqlite.exec("UPDATE meta SET value = '99' WHERE name = 'schema_version'");
  assert.equal((await call({ ...env, DB: { ...env.DB } }, "/api/sync/pull")).status, 500);
});

test("Push und Pull für jede Art, Inhalt kommt unverändert zurück", async () => {
  const env = setup();
  const all = {
    [KEY]: { ...scenario("Umlaute äöü · 🥋 \"' \\ \n"), n: 52.300000000000004 },
    "combo/ryu/c1": { id: "c1", route: "2MP > 5HP" }, "move/ryu/m1": { id: "m1", name: "Test" },
    "timing/ryu/generic": { atk: [], dfn: [] }, "matchup/2020-01|Master": { month: "2020-01", league: "Master", chars: {} },
    "trash/d1": { at: 1, dirs: ["ryu"], file: "x.json", data: scenario("weg") },
  };
  assert.deepEqual(await push(env, Object.entries(all).map(([k, v]) => change(k, v))), Array(6).fill("won"));
  const { docs, more } = await pull(env);
  assert.equal(more, false);
  assert.deepEqual(Object.fromEntries(docs.map((d) => [d.key, d.value])), all);
});

test("ungültige Eingaben werden abgelehnt", async () => {
  const env = setup();
  const v = scenario("x");
  const ok = change(KEY, v);
  const bad = {
    "kein JSON": "hallo", "leer": "", "null": "null", "keine Änderungen": JSON.stringify({ now: 1, changes: [] }),
    "ohne Uhrzeit": JSON.stringify({ changes: [] }),
    "Inhalt fehlt": encode([ok]).split("\n")[0], "Inhalt zu viel": `${encode([ok])}\n{}`, "doppelt": encode([ok, change(KEY, v)]),
    "Zeit": encode([{ ...ok, at: "1" }]), "rev": encode([{ ...ok, rev: "'; DROP TABLE docs; --" }]), "base": encode([{ ...ok, base: 5 }]), "deleted": encode([{ ...ok, deleted: 0 }]),
  };
  const badKeys = ["", "scenario/", "scenario/../x.json", "scenario/a/../x.json", "scenario/x.txt", "foo/x", "__proto__/x", "constructor/x", "combo/ryu", "combo/ryu/a b", "matchup/2020-13|Master", `scenario/${"x".repeat(600)}.json`];
  for (const key of [7, null, {}]) bad[`key ${key}`] = encode([{ ...ok, key }]);
  for (const [name, body] of Object.entries(bad)) assert.equal((await post(env, body)).status, 400, name);
  for (const key of badKeys) for (const value of [v, null]) assert.deepEqual(await push(env, [change(key, value)]), ["invalid"], key);
  assert.equal((await post(env, new Uint8Array([0xff, 0xfe, 0xfd]))).status, 400);
  for (const q of ["since=-1", "since=x", "since=1;DROP", "limit=x", "since="]) assert.equal((await call(env, `/api/sync/pull?${q}`)).status, 400, q);
  assert.equal((await pull(env)).docs.length, 0);
});

test("Inhalt passt nicht zur Art: nur dieser Datensatz fällt durch", async () => {
  const env = setup();
  const states = await push(env, [change("combo/ryu/a", "{kaputt"), change("combo/ryu/b", { id: 1 }), change("combo/ryu/c", "[]"), change("combo/ryu/d", "null"), change("combo/ryu/e", { id: "e", route: "5HP" })]);
  assert.deepEqual(states, ["invalid", "invalid", "invalid", "invalid", "won"]);
  assert.deepEqual((await pull(env)).docs.map((d) => d.key), ["combo/ryu/e"]);
});

test("gemischtes Paket: ein unerlaubter Schlüssel hält die übrigen nicht auf", async () => {
  const env = setup();
  const list = [change("combo/ryu/a", { id: "a", route: "5HP" }), change(`scenario/${"x".repeat(241)}.json`, scenario("zu lang")),
    change("combo/ryu/b", null), change("quatsch/x", null), change(KEY, scenario("gut"))];
  const res = await post(env, encode(list));
  assert.equal(res.status, 200);
  const states = new Map(JSON.parse(await res.text()).results.map((r) => [r.rev, r.state]));
  assert.deepEqual(list.map((c) => states.get(c.rev)), ["won", "invalid", "won", "invalid", "won"]);
  const { docs } = await pull(env);
  assert.deepEqual(docs.map((d) => [d.key, d.value]), [["combo/ryu/a", list[0].value], ["combo/ryu/b", null], [KEY, list[4].value]]);
  // kaputte Kopfdaten betreffen weiter das ganze Paket
  assert.equal((await post(env, encode([change("combo/ryu/c", null), { ...change("quatsch/x", null), rev: "?" }]))).status, 400);
});

test("Grössen: 256 KB pro Anfrage, ein grosser Datensatz geht allein, über 1 MB nicht", async () => {
  const env = setup();
  const big = (kb) => ({ ...scenario("gross"), pad: "x".repeat(kb * 1024) });
  const a = change("scenario/a.json", big(150)), b = change("scenario/b.json", big(150)), c = change("scenario/c.json", big(900));
  assert.equal((await post(env, encode([a, b]))).status, 413);
  assert.equal((await post(env, encode([change("scenario/d.json", big(1100))]))).status, 413);
  assert.equal((await post(env, encode(Array.from({ length: 91 }, (_, i) => change(`combo/ryu/c${i}`, null))))).status, 413);
  for (const x of [a, b, c]) assert.deepEqual(await push(env, [x]), ["won"]);
  const seen = [];
  let since = 0, more = true, pages = 0;
  while (more) {
    const p = await pull(env, since);
    seen.push(...p.docs.map((d) => d.key));
    ({ next: since, more } = p);
    pages++;
  }
  assert.deepEqual(seen, [a.key, b.key, c.key]);
  assert.equal(pages, 3);
});

test("Blättern liefert alles genau einmal", async () => {
  const env = setup();
  const keys = Array.from({ length: 450 }, (_, i) => `combo/ryu/c${i}`);
  for (let i = 0; i < keys.length; i += 90) await push(env, keys.slice(i, i + 90).map((k) => change(k, { id: "x", route: "y".repeat(300) })));
  const seen = [];
  let since = 0, more = true;
  while (more) { const p = await pullPage(env, `since=${since}&limit=20000`); seen.push(...p.docs.map((d) => d.key)); ({ next: since, more } = p); }
  assert.deepEqual(seen.sort(), keys.sort());
  assert.deepEqual(await pull(env, since), { docs: [], next: since, more: false });
});

for (const newerFirst of [false, true]) {
  test(`Konflikt: die neuere Änderung gewinnt, ${newerFirst ? "auch wenn die ältere später ankommt" : "sie kommt zuletzt an"}`, async () => {
    const env = setup();
    const t = Date.now();
    await push(env, [change(KEY, scenario("Anfang"), { at: t - 90000, rev: "anfang-0001" })]);
    const older = change(KEY, scenario("älter"), { at: t - 60000, base: "anfang-0001", rev: "aelter-0001" });
    const newer = change(KEY, scenario("neuer"), { at: t - 30000, base: "anfang-0001", rev: "neuer-00001" });
    const before = (await pull(env)).next;
    const states = [];
    for (const c of newerFirst ? [newer, older] : [older, newer]) states.push(...await push(env, [c], t));
    assert.deepEqual(states, newerFirst ? ["won", "lost"] : ["won", "won"]);
    const after = await pull(env, before);
    assert.equal(after.docs[0].value.context.situation, "neuer");
    assert.deepEqual(versions(env).map((v) => v.rev).sort(), ["aelter-0001", "anfang-0001"]);
    // Das unterlegene Gerät hat die stärkere Fassung vielleicht schon übersprungen und bekommt sie noch einmal
    if (newerFirst) { await push(env, [older], t); assert.equal((await pull(env, after.next)).docs[0].rev, newer.rev); }
  });
}

test("falsch gehende Uhr: Serverzeit gleicht aus, direkt aufgebaute Änderung gewinnt immer", async () => {
  const env = setup();
  const t = Date.now();
  // Uhr geht eine Stunde vor, Änderung ist in Wahrheit eine Minute alt
  await push(env, [change(KEY, scenario("vorgehend"), { at: t + 3600e3 - 60e3, rev: "vorgehend-1" })], t + 3600e3);
  assert.ok((await pull(env)).docs[0].at <= Date.now() - 59e3);
  assert.deepEqual(await push(env, [change(KEY, scenario("normal"), { at: t, rev: "normal-0001" })], t), ["won"]);
  assert.deepEqual(await push(env, [change(KEY, scenario("aufgebaut"), { at: t - 9e6, base: "normal-0001" })], t), ["won"]);
  // Zukunft wird auf jetzt begrenzt
  await push(env, [change("combo/ryu/z", { id: "z", route: "x" }, { at: t + 1e9 })], t);
  assert.ok((await pull(env)).docs.every((d) => d.at <= Date.now() + 1));
});

test("doppelt gesendet ändert nichts", async () => {
  const env = setup();
  const c = change(KEY, scenario("einmal"));
  assert.deepEqual(await push(env, [c]), ["won"]);
  const { next } = await pull(env);
  assert.deepEqual(await push(env, [c]), ["same"]);
  assert.equal((await pull(env, next)).docs.length, 0);
  assert.equal(versions(env).length, 0);
});

test("Gelöschtes bleibt als Marke, eine ältere Kopie holt es nicht zurück", async () => {
  const env = setup();
  const t = Date.now();
  const first = change(KEY, scenario("weg"), { at: t - 90000 });
  await push(env, [first], t);
  await push(env, [change(KEY, null, { at: t - 30000, base: first.rev })], t);
  assert.deepEqual(await push(env, [change(KEY, scenario("alte Kopie"), { at: t - 60000, base: first.rev })], t), ["lost"]);
  assert.deepEqual(await push(env, [first], t), ["lost"]);
  const { docs } = await pull(env);
  assert.equal(docs.length, 1);
  assert.equal(docs[0].deleted, true);
  assert.equal(docs[0].value, null);
  assert.equal(versions(env).length, 2); // gelöschte Fassung und alte Kopie
  // bewusst neu gespeichert
  assert.deepEqual(await push(env, [change(KEY, scenario("neu"), { at: t })], t), ["won"]);
  assert.equal((await pull(env)).docs[0].value.context.situation, "neu");
});

test("überschriebene Fassungen verschwinden nach 30 Tagen, Löschmarken nicht", async () => {
  const env = setup();
  const a = change(KEY, scenario("a")), b = change(KEY, null, { base: a.rev });
  await push(env, [a]); await push(env, [b]);
  const age = (days) => env.DB.sqlite.prepare("UPDATE versions SET saved_at = ?").run(Date.now() - days * DAY * 1000);
  age(29);
  await push(env, [change("combo/ryu/x", null)]);
  assert.equal(versions(env).length, 1);
  age(31);
  await push(env, [change("combo/ryu/y", null)]);
  assert.equal(versions(env).length, 0);
  assert.ok((await pull(env)).docs.some((d) => d.key === KEY && d.deleted));
});

test("Datenbankfehler: 500 ohne Einzelheiten, nichts halb geschrieben", async (t) => {
  const env = setup();
  await pull(env);
  const batch = env.DB.batch;
  env.DB.batch = (list) => batch([...list, { sql: "SELECT * FROM gibtsnicht", args: [] }]);
  t.mock.method(console, "error", () => {});
  const res = await post(env, encode([change(KEY, scenario("x"))]));
  assert.equal(res.status, 500);
  assert.doesNotMatch(await res.text(), /gibtsnicht/);
  env.DB.batch = batch;
  assert.equal((await pull(env)).docs.length, 0);
});

test("Cookie: älter als ein Tag wird verlängert, jüngere und Logout nicht", async () => {
  const env = setup();
  const age = (days) => ({ expires: now() + 90 * DAY - days * DAY });
  for (const path of ["/", "/api/sync/pull", "/api/x"]) {
    assert.equal((await call(env, path, age(0.9))).headers.get("Set-Cookie"), null, path);
    const set = (await call(env, path, age(1.1))).headers.get("Set-Cookie");
    assert.match(set, /^__Host-nashcalc=\d+\.[0-9a-f]{64}; Max-Age=7776000; Path=\/; HttpOnly; Secure; SameSite=Lax$/, path);
    assert.ok(Math.abs(Number(set.slice(16).split(".")[0]) - now() - 90 * DAY) <= 2);
  }
  assert.match((await call(env, "/logout", { method: "POST", ...age(50) })).headers.get("Set-Cookie"), /^__Host-nashcalc=; Max-Age=0/);
  assert.equal((await call(env, "/api/sync/pull", age(91))).headers.get("Set-Cookie"), null);
});
