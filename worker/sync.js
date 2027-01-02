// Sync-API: /api/sync/push und /api/sync/pull. Login und Origin prüft index.js, bevor etwas hier ankommt.
//
// Format in beide Richtungen: erste Zeile JSON mit den Kopfdaten, danach je nicht gelöschtem Datensatz eine Zeile
// mit seinem Inhalt (JSON ohne Zeilenumbruch). So reicht der Worker Inhalte als Text durch, ohne sie zu parsen:
// im Gratis-Plan gibt es nur 10 ms CPU-Zeit pro Anfrage. Ob ein Inhalt gültig ist, prüft die Datenbank.

const LIMIT = 256 * 1024; // Bytes pro Anfrage. Ein einzelner grösserer Datensatz geht allein.
const MIN_LIMIT = 16 * 1024;
const MAX_DOC = 1024 * 1024; // Bytes pro Datensatz, D1 erlaubt 2 MB pro Zeile
const MAX_KEY = 500; // Zeichen
const MAX_CHANGES = 90; // ein Parameter je Inhalt, D1 erlaubt 100 pro Abfrage
const KEEP_MS = 30 * 24 * 60 * 60 * 1000; // überschriebene Fassungen

// ── Tabellen ──

// Schritt n bringt die Datenbank auf Schema-Version n. Bestehende Schritte nie ändern, nur neue anhängen.
const MIGRATIONS = [
  [
    // Aktueller Stand. Gelöschtes bleibt als Marke ohne Inhalt stehen. seq steigt mit jeder Änderung.
    `CREATE TABLE docs (key TEXT PRIMARY KEY, data TEXT, size INTEGER NOT NULL, deleted INTEGER NOT NULL,
      at INTEGER NOT NULL, rev TEXT NOT NULL, seq INTEGER NOT NULL)`,
    "CREATE INDEX docs_seq ON docs (seq)",
    // Überschriebene und im Konflikt unterlegene Fassungen, 30 Tage lang
    `CREATE TABLE versions (rev TEXT PRIMARY KEY, key TEXT NOT NULL, data TEXT NOT NULL,
      at INTEGER NOT NULL, saved_at INTEGER NOT NULL)`,
    "CREATE INDEX versions_saved_at ON versions (saved_at)",
    // Zwischenablage für genau einen Push, ausserhalb davon immer leer
    `CREATE TABLE incoming (n INTEGER PRIMARY KEY, key TEXT NOT NULL, data TEXT, deleted INTEGER NOT NULL,
      at INTEGER NOT NULL, rev TEXT NOT NULL, state TEXT NOT NULL)`,
  ],
];

async function schemaVersion(db) {
  const row = await db.prepare("SELECT value FROM meta WHERE name = 'schema_version'").first();
  return row ? Number(row.value) : 0;
}

async function migrate(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL)").run();
  let version = await schemaVersion(db);
  while (version < MIGRATIONS.length) {
    const next = version + 1;
    try {
      await db.batch([
        // Scheitert, falls eine andere Instanz denselben Schritt schon gemacht hat; dann gilt der ganze batch nicht.
        db.prepare("INSERT INTO meta (name, value) VALUES (?1, ?2)").bind(`migration_${next}`, new Date().toISOString()),
        ...MIGRATIONS[version].map((sql) => db.prepare(sql)),
        db.prepare("INSERT INTO meta (name, value) VALUES ('schema_version', ?1) ON CONFLICT (name) DO UPDATE SET value = excluded.value").bind(String(next)),
      ]);
      version = next;
    } catch (e) {
      const now = await schemaVersion(db);
      if (now <= version) throw e;
      version = now;
    }
  }
  if (version > MIGRATIONS.length) throw new Error("Die Datenbank ist neuer als dieser Worker.");
}

const ready = new WeakMap(); // pro Datenbank einmal je Instanz
function ensureTables(db) {
  if (!ready.has(db)) ready.set(db, migrate(db).catch((e) => { ready.delete(db); throw e; }));
  return ready.get(db);
}

// ── Prüfen ──

// Art → erlaubter Schlüssel und Bedingung an den Inhalt (feste SQL-Texte).
// Dieselben Regeln stehen in DOC_KINDS in public/index.html, test/rules.test.js vergleicht sie.
const has = (path, type) => `json_type(c.data, '$.${path}') = '${type}'`;
const KINDS = {
  scenario: [/^(?:(?!\.\.?\/)[^\/\\\x00-\x1f]{1,100}\/){0,6}[^\/\\\x00-\x1f]{1,240}\.json$/, `${has("attacker_moves", "array")} AND ${has("defender_moves", "array")}`],
  combo: [/^[^\/\\\x00-\x1f]{1,60}\/[A-Za-z0-9_-]{1,64}$/, `${has("id", "text")} AND ${has("route", "text")}`],
  move: [/^[^\/\\\x00-\x1f]{1,60}\/[A-Za-z0-9_-]{1,64}$/, `${has("id", "text")} AND ${has("name", "text")}`],
  timing: [/^[^\/\\\x00-\x1f]{1,60}\/[^\/\\\x00-\x1f]{1,60}$/, `${has("atk", "array")} AND ${has("dfn", "array")}`],
  matchup: [/^\d{4}-(?:0[1-9]|1[0-2])\|[A-Za-z ]{1,40}$/, `${has("month", "text")} AND ${has("league", "text")} AND ${has("chars", "object")}`],
  trash: [/^[A-Za-z0-9_-]{1,64}$/, `${has("dirs", "array")} AND ${has("file", "text")} AND ${has("data", "object")} AND json_type(c.data, '$.at') IN ('integer', 'real')`],
};
function kindOf(key) {
  if (key.length > MAX_KEY) return null;
  const at = key.indexOf("/");
  const kind = key.slice(0, at);
  return at > 0 && Object.hasOwn(KINDS, kind) && KINDS[kind][0].test(key.slice(at + 1)) ? kind : null;
}
const isTime = (v) => Number.isSafeInteger(v) && v > 0;
const isRev = (v) => typeof v === "string" && /^[A-Za-z0-9-]{8,64}$/.test(v);

class Bad extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Liest höchstens max Bytes.
async function readText(request, max) {
  if (Number(request.headers.get("Content-Length")) > max) throw new Bad("Anfrage zu gross.", 413);
  if (!request.body) return { body: "", size: 0 };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, body = "";
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > max) throw new Bad("Anfrage zu gross.", 413);
    try { body += decoder.decode(chunk, { stream: true }); } catch { throw new Bad("Kein gültiges UTF-8."); }
  }
  try { return { body: body + decoder.decode(), size }; } catch { throw new Bad("Kein gültiges UTF-8."); }
}

function parsePush(body, size) {
  const lines = body.split("\n");
  let head;
  try { head = JSON.parse(lines[0]); } catch { throw new Bad("Kopfzeile ist kein JSON."); }
  if (!head || !isTime(head.now) || !Array.isArray(head.changes) || !head.changes.length) throw new Bad("Kopfzeile ist ungültig.");
  if (head.changes.length > MAX_CHANGES || (size > LIMIT && head.changes.length > 1)) throw new Bad("Zu viele Änderungen in einer Anfrage.", 413);
  const seen = new Set();
  let line = 1;
  const changes = head.changes.map((c) => {
    if (!c || typeof c.key !== "string" || !isTime(c.at) || !isRev(c.rev) || !(c.base === null || isRev(c.base)) || typeof c.deleted !== "boolean") throw new Bad("Änderung ist ungültig.");
    if (seen.has(c.key)) throw new Bad("Schlüssel kommt doppelt vor.");
    seen.add(c.key);
    const data = c.deleted ? null : lines[line++];
    if (data === undefined || data === "") throw new Bad("Inhalt fehlt.");
    // Ein unerlaubter Schlüssel (kind null) trifft nur diesen Datensatz, sonst würde er das ganze Paket blockieren
    return { kind: kindOf(c.key), key: c.key, at: c.at, rev: c.rev, base: c.base, deleted: c.deleted, data };
  });
  if (line !== lines.length) throw new Bad("Anzahl der Inhalte passt nicht.");
  return { now: head.now, changes };
}

// ── Push ──

// Ordnet eine Änderung ein, bevor docs verändert wird:
//   won      neu, oder neuer als der Stand auf dem Server, oder direkt darauf aufgebaut
//   lost     auf dem Server ist schon etwas Neueres
//   same     genau diese Änderung ist schon da (Antwort ging verloren, Gerät sendet noch einmal)
//   invalid  Inhalt passt nicht zur Art (unerlaubte Schlüssel kommen gar nicht erst bis hier)
// Alles in einer einzigen Abfrage: Kopfdaten als JSON in ?1, die Inhalte unverändert als ?2, ?3, … Eine Abfrage je
// Datensatz kostet im Worker ein Vielfaches an CPU-Zeit.
const SHAPE = `CASE c.kind ${Object.entries(KINDS).map(([kind, [, rule]]) => `WHEN '${kind}' THEN ${rule}`).join(" ")} ELSE 0 END`;
function stage(db, changes, skew, now) {
  const head = [], contents = [], cases = [];
  changes.forEach((c, i) => {
    head.push([c.kind, c.key, c.deleted ? 1 : 0, Math.max(1, Math.min(now, c.at + skew)), c.rev, c.base]);
    if (!c.deleted) cases.push(`WHEN ${i} THEN ?${contents.push(c.data) + 1}`);
  });
  return db.prepare(`INSERT INTO incoming (n, key, data, deleted, at, rev, state)
    SELECT c.n, c.key, c.data, c.deleted, CASE WHEN d.rev = c.base THEN max(c.at, d.at + 1) ELSE c.at END, c.rev,
      CASE
        WHEN c.deleted = 0 AND NOT coalesce(CASE WHEN json_valid(c.data) THEN ${SHAPE} ELSE 0 END, 0) THEN 'invalid'
        WHEN d.key IS NULL THEN 'won'
        WHEN d.rev = c.rev THEN 'same'
        WHEN d.rev = c.base THEN 'won'
        WHEN c.at > d.at OR (c.at = d.at AND c.rev > d.rev) THEN 'won'
        ELSE 'lost'
      END
    FROM (SELECT j.key + 1 AS n, j.value ->> 0 AS kind, j.value ->> 1 AS key, j.value ->> 2 AS deleted, j.value ->> 3 AS at,
        j.value ->> 4 AS rev, j.value ->> 5 AS base, ${cases.length ? `CASE j.key ${cases.join(" ")} END` : "NULL"} AS data
      FROM json_each(?1) j) c LEFT JOIN docs d ON d.key = c.key`).bind(JSON.stringify(head), ...contents);
}

async function push(request, db) {
  const { body, size } = await readText(request, MAX_DOC + 4096);
  const { now: deviceNow, changes: all } = parsePush(body, size);
  const changes = all.filter((c) => c.kind);
  const refused = all.filter((c) => !c.kind).map(({ key, rev }) => ({ key, rev, state: "invalid" }));
  if (!changes.length) return JSON.stringify({ results: refused });
  const now = Date.now();
  const skew = now - deviceNow; // gleicht falsch gehende Uhren aus
  const results = await db.batch([
    db.prepare("DELETE FROM incoming"),
    stage(db, changes, skew, now),
    // Was gleich überschrieben wird, und was gar nicht erst gewinnt, bleibt 30 Tage erhalten
    db.prepare(`INSERT OR IGNORE INTO versions (rev, key, data, at, saved_at)
      SELECT d.rev, d.key, d.data, d.at, ?1 FROM incoming i JOIN docs d ON d.key = i.key
      WHERE i.state = 'won' AND d.data IS NOT NULL AND d.data IS NOT i.data`).bind(now),
    db.prepare(`INSERT OR IGNORE INTO versions (rev, key, data, at, saved_at)
      SELECT i.rev, i.key, i.data, i.at, ?1 FROM incoming i JOIN docs d ON d.key = i.key
      WHERE i.state = 'lost' AND i.data IS NOT NULL AND d.data IS NOT i.data`).bind(now),
    // Die stärkere Fassung bekommt eine neue seq, damit das unterlegene Gerät sie beim nächsten Pull sicher erhält
    db.prepare(`UPDATE docs SET seq = (SELECT max(seq) FROM docs) + i.n FROM incoming i WHERE i.key = docs.key AND i.state = 'lost'`),
    db.prepare(`INSERT INTO docs (key, data, size, deleted, at, rev, seq)
      SELECT key, data, coalesce(length(CAST(data AS BLOB)), 0), deleted, at, rev, (SELECT coalesce(max(seq), 0) FROM docs) + n
      FROM incoming WHERE state = 'won'
      ON CONFLICT (key) DO UPDATE SET data = excluded.data, size = excluded.size, deleted = excluded.deleted,
        at = excluded.at, rev = excluded.rev, seq = excluded.seq`),
    db.prepare("DELETE FROM versions WHERE saved_at < ?1").bind(now - KEEP_MS),
    db.prepare("SELECT key, rev, state FROM incoming ORDER BY n"),
    db.prepare("DELETE FROM incoming"),
  ]);
  return JSON.stringify({ results: [...results.at(-2).results, ...refused] });
}

// ── Pull ──

async function pull(url, db) {
  const since = url.searchParams.get("since") ?? "0";
  const limit = url.searchParams.get("limit") ?? String(LIMIT);
  if (!/^\d{1,15}$/.test(since) || !/^\d{1,9}$/.test(limit)) throw new Bad("since oder limit ist ungültig.");
  const bytes = Math.max(MIN_LIMIT, Math.min(LIMIT, Number(limit)));
  const [page, top] = await db.batch([
    // 200 Bytes je Datensatz für die Kopfdaten. Der erste kommt immer mit, auch wenn er allein zu gross ist.
    db.prepare(`SELECT d.key, d.data, d.deleted, d.at, d.rev, d.seq FROM docs d JOIN (
        SELECT seq, sum(size + 200) OVER (ORDER BY seq) AS total, row_number() OVER (ORDER BY seq) AS nr
        FROM (SELECT seq, size FROM docs WHERE seq > ?1 ORDER BY seq LIMIT 200)
      ) p ON p.seq = d.seq WHERE p.total <= ?2 OR p.nr = 1 ORDER BY d.seq`).bind(Number(since), bytes),
    db.prepare("SELECT coalesce(max(seq), 0) AS seq FROM docs"),
  ]);
  const rows = page.results;
  const next = rows.length ? rows.at(-1).seq : Number(since);
  const docs = rows.map(({ key, deleted, at, rev }) => ({ key, rev, at, deleted: !!deleted }));
  return [JSON.stringify({ docs, next, more: next < top.results[0].seq }), ...rows.filter((r) => !r.deleted).map((r) => r.data)].join("\n");
}

// Liefert { status, body, allow? }
export async function syncApi(request, env, url) {
  const route = { "/api/sync/push": ["POST", push], "/api/sync/pull": ["GET", pull] }[url.pathname];
  if (!route) return { status: 404, body: "Nicht gefunden." };
  if (request.method !== route[0]) return { status: 405, body: "Methode nicht erlaubt.", allow: route[0] };
  if (!env.DB) return { status: 503, body: "Die Datenbank fehlt (Binding DB)." };
  try {
    await ensureTables(env.DB);
    return { status: 200, body: route[0] === "POST" ? await push(request, env.DB) : await pull(url, env.DB) };
  } catch (e) {
    if (e instanceof Bad) return { status: e.status, body: e.message };
    console.error("Sync fehlgeschlagen:", e.message); // nur die Meldung, nie Inhalte
    return { status: 500, body: "Die Datenbank hat nicht geantwortet." };
  }
}
