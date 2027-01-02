// Misst die CPU-Zeit des Workers pro Anfrage mit dem CPU-Profiler von workerd. Start: npm run cpu
// Gezählt wird nur JavaScript im Worker, ohne Warten und ohne die Arbeit der Datenbank. Erfundene Daten.
import { randomUUID } from "node:crypto";
import { startServer } from "./server.js";

const ROUNDS = 200;
const server = await startServer();
try {
  const login = await fetch(`${server.base}/login`, { method: "POST", redirect: "manual", headers: { Origin: server.base }, body: new URLSearchParams({ password: server.password }) });
  const headers = { Origin: server.base, Cookie: login.headers.get("Set-Cookie").split(";")[0] };
  const request = async (path, body) => {
    const res = await fetch(server.base + path, { headers, ...(body ? { method: "POST", body } : {}) });
    const text = await res.text();
    if (!res.ok || /invalid|lost/.test(text.slice(0, 300))) throw new Error(`${res.status} ${text.slice(0, 200)}`);
    return text;
  };

  // Voller Monat: alle 32 Figuren gegen alle, Zahlen so lang wie im echten Import (v * 10)
  const chars = Array.from({ length: 32 }, (_, i) => `Figur ${i} xxx`);
  const month = JSON.stringify({ month: "2020-01", league: "Ultimate Master", chars: Object.fromEntries(chars.map((c, i) => [c, { total: 52.300000000000004,
    vs: Object.fromEntries(chars.map((o, j) => [o, { v: 40.300000000000004 + (i * j) % 20, low: false }])) }])) });
  const big = (kb) => JSON.stringify({ month: "2020-01", league: "Master", chars: {}, pad: "x".repeat(kb * 1024) });
  const push = (docs) => [JSON.stringify({ now: Date.now(), changes: docs.map(([key]) => ({ key, at: Date.now(), rev: randomUUID(), base: null, deleted: false })) }), ...docs.map(([, data]) => data)].join("\n");
  const scenario = JSON.stringify({ attacker_moves: [], defender_moves: [], pad: "x".repeat(2500) });
  const many = Array.from({ length: 90 }, (_, i) => [`scenario/ryu/offense/t${i}.json`, scenario]);

  const [target] = await (await fetch(`http://127.0.0.1:${server.inspector}/json`)).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl, { headers: { Origin: "http://localhost" } });
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("Inspector nicht erreichbar")); });
  let id = 0;
  const open = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (open.has(m.id)) { open.get(m.id)(m); open.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => { open.set(++id, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result))); ws.send(JSON.stringify({ id, method, params })); });
  await send("Profiler.enable");
  await send("Profiler.setSamplingInterval", { interval: 1000 });

  async function measure(name, bytes, fn) {
    for (let i = 0; i < 20; i++) await fn();
    await send("Profiler.start");
    for (let i = 0; i < ROUNDS; i++) await fn();
    const { profile } = await send("Profiler.stop");
    const idle = new Set(profile.nodes.filter((n) => ["(idle)", "(program)", "(root)"].includes(n.callFrame.functionName)).map((n) => n.id));
    let busy = 0;
    profile.samples.forEach((s, i) => { if (!idle.has(s)) busy += profile.timeDeltas[i]; });
    console.log(`${name.padEnd(46)} ${String(Math.round(bytes / 1024)).padStart(5)} KB   ${(busy / 1000 / ROUNDS).toFixed(2)} ms`);
  }
  await request("/api/sync/pull");
  let cursor = 0;
  // Grundlast von wrangler dev selbst: der Worker lehnt hier sofort ab
  await measure("Vergleich: Anfrage ohne Anmeldung (401)", 0, async () => { await (await fetch(`${server.base}/api/x`)).text(); });
  await measure("Pull ohne Neues", 0, () => request("/api/sync/pull?since=999999"));
  const scenarios = async (name, docs) => {
    const bytes = docs.reduce((a, [, d]) => a + d.length, 0);
    await measure(`Push ${name}`, bytes, () => request("/api/sync/push", push(docs)));
    const top = JSON.parse((await request(`/api/sync/pull?since=${cursor}`)).split("\n")[0]);
    if (top.docs.length !== docs.length) throw new Error("Pull ist unvollständig");
    await measure(`Pull ${name}`, bytes, () => request(`/api/sync/pull?since=${cursor}`));
    cursor = top.next;
  };
  await scenarios("grösster Matchup-Monat (32 × 32)", [["matchup/2020-01|Master", month]]);
  await scenarios("90 Szenarien", many);
  await scenarios("ein Datensatz, 250 KB", [["matchup/2020-02|Master", big(250)]]);
  await scenarios("ein Datensatz, 1000 KB", [["matchup/2020-03|Master", big(1000)]]);
  ws.close();
} finally { server.stop(); }
process.exit(0);
