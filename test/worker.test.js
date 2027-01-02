import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import worker, { createToken } from "../worker/index.js";

const COOKIE = "__Host-nashcalc";
const MAX_AGE = 90 * 86400;
const ORIGIN = "https://nashcalc.test";
const PASSWORD = randomBytes(24).toString("hex"); // bei jedem Lauf neu, 48 Zeichen
const HTML = { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" };
const now = () => Math.floor(Date.now() / 1000);

// Ersetzt das Binding ASSETS und zählt mit, ob überhaupt etwas ausgeliefert wurde.
function setup(password = PASSWORD) {
  const env = { served: 0, ASSETS: { fetch: async () => { env.served++; return new Response("GEHEIME APP", { headers: { "Cache-Control": "public, max-age=99", "Content-Type": "text/html" } }); } } };
  if (password !== undefined && password !== null) env.LOGIN_PASSWORD = password;
  return env;
}
const call = (env, path, { base = ORIGIN, ...init } = {}) => worker.fetch(new Request(base + path, init), env);
const withToken = (token, extra) => ({ headers: { ...HTML, Cookie: `andere=1; ${COOKIE}=${token}`, ...extra } });
const post = (password, headers = { Origin: ORIGIN }) => ({ method: "POST", headers, body: new URLSearchParams({ username: "nashcalc", password }) });

async function assertLocked(env, init) {
  const page = await call(env, "/", init);
  assert.equal(page.status, 303);
  assert.equal(page.headers.get("Location"), "/login");
  const api = await call(env, "/api/x", init);
  assert.equal(api.status, 401);
  assert.equal(env.served, 0);
}

test("kein Cookie: HTML leitet um, alles andere gibt 401", async () => {
  const env = setup();
  await assertLocked(env, { headers: HTML });
  assert.equal((await call(env, "/index.html", { headers: HTML })).status, 303);
  for (const path of ["/", "/index.html", "/favicon.ico", "/sw.js", "/manifest.webmanifest", "/icons/icon-192.png", "/fonts/x.woff2", "/api", "/api/x", "/login/", "/LOGIN", "//login"]) {
    const res = await call(env, path);
    assert.equal(res.status, 401, path);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
  }
  assert.equal((await call(env, "/", { method: "POST", headers: { ...HTML, Origin: ORIGIN } })).status, 401);
  assert.equal(env.served, 0);
});

test("Login-Seite ist ohne Anmeldung erreichbar und für Passwortmanager beschriftet", async () => {
  const res = await call(setup(), "/login", { headers: HTML });
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.match(body, /lang="de"/);
  assert.match(body, /autocomplete="username"/);
  assert.match(body, /autocomplete="current-password"/);
});

test("falsches Passwort: 401 ohne Cookie", async () => {
  const env = setup();
  for (const wrong of ["", "falsch", PASSWORD.slice(0, -1), PASSWORD + "x", PASSWORD.toUpperCase() + "!"]) {
    const res = await call(env, "/login", post(wrong));
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("Set-Cookie"), null);
    assert.ok(!(await res.text()).includes(PASSWORD));
  }
  assert.equal((await call(env, "/login", { method: "POST", headers: { Origin: ORIGIN } })).status, 401);
});

test("zu grosse Anfrage wird abgelehnt", async () => {
  assert.equal((await call(setup(), "/login", post("x".repeat(5000)))).status, 413);
});

test("gefälschtes Cookie", async () => {
  for (const token of ["", "1", "x.y", `${now() + 999}.`, `${now() + 999}.${"0".repeat(64)}`, await createToken("x".repeat(40), now() + 999)]) {
    await assertLocked(setup(), withToken(token));
  }
});

test("verändertes Cookie", async () => {
  const exp = now() + 999;
  const [, sig] = (await createToken(PASSWORD, exp)).split(".");
  await assertLocked(setup(), withToken(`${exp + 1}.${sig}`));
  await assertLocked(setup(), withToken(`${exp}.${sig.slice(0, -1)}${sig.endsWith("0") ? "1" : "0"}`));
  await assertLocked(setup(), withToken(`0${exp}.${sig}`));
  await assertLocked(setup(), withToken(`${exp}.${sig}00`));
});

test("abgelaufenes Cookie mit echter Signatur", async () => {
  await assertLocked(setup(), withToken(await createToken(PASSWORD, now() - 1)));
});

test("neues Passwort macht alte Cookies ungültig", async () => {
  await assertLocked(setup("n".repeat(32)), withToken(await createToken(PASSWORD, now() + 999)));
});

test("fehlendes oder zu kurzes Secret: alles 503", async () => {
  for (const secret of [null, "", "x".repeat(31)]) {
    const env = setup(secret);
    for (const path of ["/", "/index.html", "/login", "/logout", "/api/x"]) assert.equal((await call(env, path, { headers: HTML })).status, 503);
    assert.equal((await call(env, "/login", post(secret || ""))).status, 503);
    if (secret) assert.equal((await call(env, "/", withToken(await createToken(secret, now() + 999)))).status, 503);
    assert.equal(env.served, 0);
  }
  assert.equal((await call(setup("x".repeat(32)), "/login")).status, 200);
});

test("falscher oder fehlender Origin: 403", async () => {
  const env = setup();
  const Cookie = `${COOKIE}=${await createToken(PASSWORD, now() + 999)}`;
  for (const origin of [{}, { Origin: "null" }, { Origin: "https://evil.test" }, { Origin: "http://nashcalc.test" }, { Origin: ORIGIN + ".evil.test" }]) {
    const res = await call(env, "/login", post(PASSWORD, origin));
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("Set-Cookie"), null);
    for (const path of ["/logout", "/api/x"]) assert.equal((await call(env, path, { method: "POST", headers: { ...origin, Cookie } })).status, 403);
  }
  assert.equal(env.served, 0);
});

test("Erfolg: Cookie mit allen Attributen, danach kommt die App", async () => {
  const env = setup();
  const res = await call(env, "/login", post(PASSWORD));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("Location"), "/");
  const [pair, ...attrs] = res.headers.get("Set-Cookie").split("; ");
  assert.ok(pair.startsWith("__Host-"));
  assert.deepEqual(attrs.sort(), ["HttpOnly", `Max-Age=${MAX_AGE}`, "Path=/", "SameSite=Lax", "Secure"]);
  const expires = Number(pair.split("=")[1].split(".")[0]);
  assert.ok(Math.abs(expires - now() - MAX_AGE) <= 2);

  const app = await call(env, "/", { headers: { ...HTML, Cookie: pair } });
  assert.equal(app.status, 200);
  assert.equal(await app.text(), "GEHEIME APP");
  assert.equal(app.headers.get("Cache-Control"), "private, no-cache");
  assert.equal(app.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(app.headers.get("Content-Security-Policy").split("; ").sort(), ["base-uri 'none'", "connect-src 'self'", "default-src 'none'", "font-src 'self'",
    "form-action 'self'", "frame-ancestors 'none'", "img-src 'self' data: blob:", "manifest-src 'self'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", "worker-src 'self'"]);
  assert.equal((await call(env, "/login", { headers: { ...HTML, Cookie: pair } })).headers.get("Location"), "/");
});

test("Logout nur per POST, löscht das Cookie", async () => {
  const env = setup();
  const headers = { Origin: ORIGIN, Cookie: `${COOKIE}=${await createToken(PASSWORD, now() + 999)}` };
  const get = await call(env, "/logout", { headers });
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("Set-Cookie"), null);
  const res = await call(env, "/logout", { method: "POST", headers });
  assert.equal(res.headers.get("Location"), "/login");
  assert.match(res.headers.get("Set-Cookie"), /^__Host-nashcalc=; Max-Age=0; Path=\/; HttpOnly; Secure/);
});

test("http wird auf https umgeleitet, ausser lokal", async () => {
  const env = setup();
  const res = await call(env, "/login?a=1", { base: "http://nashcalc.test" });
  assert.equal(res.status, 308);
  assert.equal(res.headers.get("Location"), "https://nashcalc.test/login?a=1");
  assert.equal((await call(env, "/login", { base: "http://nashcalc.test", ...post(PASSWORD, { Origin: "http://nashcalc.test" }) })).status, 403);
  assert.equal((await call(env, "/login", { base: "http://localhost:8787" })).status, 200);
});
