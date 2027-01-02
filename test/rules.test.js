import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { syncApi } from "../worker/sync.js";

// Die App prüft vor dem Speichern dieselben Regeln wie der Server. Hier laufen beide über dieselben Beispiele.
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const html = read("../public/index.html"), server = read("../worker/sync.js");
const from = html.indexOf("const isObj ="), to = html.indexOf("// Throws with a message", from);
assert.ok(from > 0 && to > from, "Regeln in public/index.html nicht gefunden");
const limit = (source, name) => new RegExp(`const ${name} = ([\\d* ]+);`).exec(source)?.[1];
const app = new Function(`const MAX_KEY = ${limit(html, "MAX_KEY")}; ${html.slice(from, to)}; return { DOC_KINDS, docKind, docFits };`)();

// Nur was syncApi braucht; batch() ist eine Transaktion
function database() {
  const sqlite = new DatabaseSync(":memory:");
  const run = ({ sql, args }) => ({ results: sqlite.prepare(sql).all(...args) });
  const statement = (sql, args = []) => ({ sql, args, bind: (...a) => statement(sql, a), run: async () => run({ sql, args }), first: async () => run({ sql, args }).results[0] ?? null });
  return { prepare: (sql) => statement(sql), async batch(list) {
    sqlite.exec("BEGIN");
    try { const out = list.map(run); sqlite.exec("COMMIT"); return out; } catch (e) { sqlite.exec("ROLLBACK"); throw e; }
  } };
}
const DB = database();
async function serverTakes(key, value) {
  const head = { now: Date.now(), changes: [{ key, at: Date.now(), rev: randomUUID(), base: null, deleted: false }] };
  const url = new URL("https://nashcalc.test/api/sync/push");
  const { status, body } = await syncApi(new Request(url, { method: "POST", body: `${JSON.stringify(head)}\n${JSON.stringify(value)}` }), { DB }, url);
  assert.equal(status, 200, body);
  return JSON.parse(body).results[0].state !== "invalid";
}

const GOOD = {
  scenario: ["scenario/ryu/offense/x.json", { attacker_moves: [], defender_moves: [] }],
  combo: ["combo/ryu/c1", { id: "c1", route: "5HP" }],
  move: ["move/ryu/m1", { id: "m1", name: "Test" }],
  timing: ["timing/ryu/generic", { atk: [], dfn: [] }],
  matchup: ["matchup/2020-01|Master", { month: "2020-01", league: "Master", chars: {} }],
  trash: ["trash/d1", { dirs: [], file: "x.json", data: {}, at: 1 }],
};

test("App und Server haben dieselben Arten, Muster und Grenzen", () => {
  const patterns = (source) => Object.fromEntries([...source.matchAll(/^ {2}(\w+): \[(?:"[^"]*", )?(\/\^.*?\$\/), /gm)].map((m) => [m[1], m[2]]));
  assert.deepEqual(Object.keys(patterns(server)).sort(), Object.keys(GOOD).sort());
  assert.deepEqual(patterns(html), patterns(server));
  for (const name of ["MAX_KEY", "MAX_DOC"]) {
    assert.ok(limit(server, name));
    assert.equal(limit(html, name), limit(server, name), name);
  }
});

test("gleiche Entscheidung für jeden Schlüssel", async () => {
  const x = (n) => "x".repeat(n);
  const keys = [...Object.values(GOOD).map(([key]) => key), "", "/", "x", "scenario/", "scenario/x.json", "scenario/x.txt", "scenario/../x.json", "scenario/a/./x.json", "scenario/a//x.json",
    "scenario/a\\b.json", "scenario/a\tb.json", "scenario/äöü 🥋 'x\".json", `scenario/${x(240)}.json`, `scenario/${x(241)}.json`, `scenario/${x(100)}/y.json`, `scenario/${x(101)}/y.json`,
    `scenario/${"a/".repeat(6)}x.json`, `scenario/${"a/".repeat(7)}x.json`,
    `scenario/${`${x(99)}/`.repeat(4)}${x(86)}.json`, `scenario/${`${x(99)}/`.repeat(4)}${x(87)}.json`, // genau 500 und 501 Zeichen
    `combo/ryu/${x(64)}`, `combo/ryu/${x(65)}`, "combo/ryu/a b", "combo/ryu", `move/${x(61)}/m`, `timing/ryu/${x(61)}`, "matchup/2020-00|Master", "matchup/2020-12|High Master", "matchup/2020-13|Master", "matchup/2020-01|", "trash/a/b", "__proto__/x", "constructor/x"];
  assert.deepEqual(keys.filter((k) => k.length >= 500).map((k) => k.length), [500, 501]);
  let yes = 0;
  for (const key of keys) {
    const value = GOOD[key.split("/")[0]]?.[1] ?? {};
    const expected = await serverTakes(key, value);
    assert.equal(app.docFits(key, value), expected, JSON.stringify(key));
    yes += expected;
  }
  assert.ok(yes >= 10 && yes < keys.length - 10);
});

test("gleiche Entscheidung für jeden Inhalt", async () => {
  for (const [key, value] of Object.values(GOOD)) {
    assert.ok(app.docFits(key, value) && await serverTakes(key, value), key);
    for (const other of [null, [], 1, "x", {}]) {
      assert.equal(app.docFits(key, other), await serverTakes(key, other), `${key} ${JSON.stringify(other)}`);
      // jedes Feld einmal durch etwas anderes ersetzt
      for (const field of Object.keys(value)) {
        const changed = { ...value, [field]: other };
        assert.equal(app.docFits(key, changed), await serverTakes(key, changed), `${key} ${JSON.stringify(changed)}`);
      }
    }
  }
  assert.equal(app.docFits("trash/d1", { ...GOOD.trash[1], data: [] }), false);
});
