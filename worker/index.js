// Login vor der ganzen App. Jede Anfrage läuft zuerst hier durch (run_worker_first in wrangler.jsonc),
// erst nach gültiger Anmeldung wird etwas aus public/ ausgeliefert. Ohne brauchbares Secret bleibt alles gesperrt.

import { syncApi } from "./sync.js";

const COOKIE = "__Host-nashcalc";
const MAX_AGE = 90 * 24 * 60 * 60; // Sekunden
const RENEW_AFTER = 24 * 60 * 60; // Sekunden, danach gibt es bei der nächsten Anfrage ein neues Cookie
const MIN_PASSWORD = 32;
const MAX_BODY = 4096; // Bytes, das Login-Formular braucht viel weniger

const enc = new TextEncoder();

// ── Antworten ──

const BASE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  // Nicht "no-referrer": damit schicken Browser bei Formularen "Origin: null", Login und Logout gingen nicht mehr.
  "Referrer-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=31536000",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "X-Robots-Tag": "noindex, nofollow",
};
const CSP_COMMON = "base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOGIN_CSP = `default-src 'none'; style-src 'unsafe-inline'; ${CSP_COMMON}`;
// Die App ist eine Datei mit Inline-Skript und Inline-Styles. Schrift, Icons, Manifest und Service Worker liegen daneben.
const APP_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src 'self'; "
  + `img-src 'self' data: blob:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; ${CSP_COMMON}`;

function reply(body, status, headers = {}) {
  return new Response(body, {
    status,
    headers: { ...BASE_HEADERS, "Cache-Control": "no-store", "Content-Security-Policy": LOGIN_CSP, ...headers },
  });
}
const text = (msg, status, headers) => reply(msg, status, { "Content-Type": "text/plain; charset=utf-8", ...headers });
const redirect = (location, headers) => reply(null, 303, { Location: location, ...headers });
const cookie = (value, maxAge) => `${COOKIE}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Lax`;

// ── Passwort und Cookie ──

async function samePassword(a, b) {
  // Erst hashen: gleich lange Werte, und der Vergleich verrät weder Länge noch Inhalt.
  const [x, y] = (await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))))).map((d) => new Uint8Array(d));
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// Die Ableitung kostet CPU-Zeit, deshalb bleibt der Schlüssel im Speicher, solange das Passwort gleich ist.
let cached = { password: null, key: null };
async function signingKey(password) {
  if (cached.password !== password) cached = { password, key: deriveSigningKey(password) };
  return cached.key;
}
async function deriveSigningKey(password) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode("nashcalc session v1") },
    base, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign", "verify"]);
}

const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (s) => Uint8Array.from(s.match(/../g), (b) => parseInt(b, 16));

// Export nur für die Tests. Konstanten nicht exportieren: die Workers-Runtime startet dann nicht.
// Cookie-Wert: "<Ablauf in Unix-Sekunden>.<HMAC als Hex>"
export async function createToken(password, expires) {
  return `${expires}.${toHex(await crypto.subtle.sign("HMAC", await signingKey(password), enc.encode(String(expires))))}`;
}

// Liefert den Ablauf in Unix-Sekunden, oder 0 wenn das Cookie nicht gilt.
async function validToken(password, token) {
  const m = /^(\d{1,12})\.([0-9a-f]{64})$/.exec(token);
  if (!m) return 0;
  // subtle.verify vergleicht in konstanter Zeit
  const ok = await crypto.subtle.verify("HMAC", await signingKey(password), fromHex(m[2]), enc.encode(m[1]));
  return ok && Number(m[1]) > Date.now() / 1000 ? Number(m[1]) : 0;
}

async function loggedIn(request, password) {
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === COOKIE) return validToken(password, part.slice(at + 1).trim());
  }
  return 0;
}
async function newCookie(password) {
  return cookie(await createToken(password, Math.floor(Date.now() / 1000) + MAX_AGE), MAX_AGE);
}

// Liest höchstens MAX_BODY Bytes, sonst null.
async function readBody(request) {
  if (!request.body) return "";
  const decoder = new TextDecoder();
  let size = 0, out = "";
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > MAX_BODY) return null;
    out += decoder.decode(chunk, { stream: true });
  }
  return out + decoder.decode();
}

// ── Login-Seite ──

const loginPage = (error) => `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Anmelden · NashCalc</title>
<style>
:root { --bg: #ffffff; --text: #1d1d1b; --muted: #75736d; --border: #c9c7c1; --neg: #a3261b; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --bg: #221f1d; --text: #e6e3df; --muted: #a19b93; --border: #5a554f; --neg: #e3877c; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; padding: 24px; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
form { width: 100%; max-width: 340px; display: grid; gap: 12px; }
h1 { margin: 0 0 8px; font-size: 24px; }
input, button { width: 100%; min-height: 48px; font: inherit; border-radius: 8px; }
input { padding: 0 14px; border: 1px solid var(--border); background: transparent; color: inherit; }
button { border: 0; background: var(--text); color: var(--bg); font-weight: 600; cursor: pointer; }
:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }
.user { position: absolute; width: 1px; height: 1px; min-height: 0; padding: 0; border: 0; overflow: hidden; clip-path: inset(50%); }
.error { margin: 0; color: var(--neg); }
</style>
</head>
<body>
<form method="post" action="/login">
<h1>NashCalc</h1>
<input class="user" type="text" name="username" value="nashcalc" autocomplete="username" readonly tabindex="-1" aria-hidden="true">
<label for="password">Passwort</label>
<input id="password" type="password" name="password" autocomplete="current-password" required autofocus${error ? ' aria-invalid="true" aria-describedby="error"' : ""}>
${error ? `<p class="error" id="error" role="alert">${error}</p>\n` : ""}<button type="submit">Anmelden</button>
</form>
</body>
</html>
`;
const showLogin = (status, error) => reply(loginPage(error), status, { "Content-Type": "text/html; charset=utf-8" });

async function login(request, password) {
  const body = await readBody(request);
  if (body === null) return text("Anfrage zu gross.", 413);
  if (!await samePassword(new URLSearchParams(body).get("password") || "", password)) return showLogin(401, "Das Passwort ist falsch.");
  return redirect("/", { "Set-Cookie": await newCookie(password) });
}

// ── Einstieg ──

export default {
  async fetch(request, env) {
    const password = env.LOGIN_PASSWORD;
    if (typeof password !== "string" || password.length < MIN_PASSWORD) {
      return text("Gesperrt: Das Secret LOGIN_PASSWORD fehlt oder ist kürzer als 32 Zeichen.", 503);
    }

    const url = new URL(request.url);
    const reading = request.method === "GET" || request.method === "HEAD";

    // Das Passwort nie unverschlüsselt übertragen. Ausgenommen ist nur der lokale Test.
    if (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      if (!reading) return text("Nur über HTTPS erreichbar.", 403);
      url.protocol = "https:";
      return reply(null, 308, { Location: url.href });
    }

    const publicPath = url.pathname === "/login" || url.pathname === "/logout";
    const expires = await loggedIn(request, password);
    const ok = expires > 0;

    if (!ok && !publicPath) {
      const html = reading && !/^\/api(\/|$)/.test(url.pathname) && (request.headers.get("Accept") || "").includes("text/html");
      return html ? redirect("/login") : text("Nicht angemeldet.", 401);
    }
    // Alles, was etwas ändern kann, nur von der eigenen Seite aus
    if (!reading && request.headers.get("Origin") !== url.origin) return text("Falscher Origin.", 403);

    if (publicPath) {
      if (url.pathname === "/login" && reading) return ok ? redirect("/") : showLogin(200);
      if (request.method !== "POST") return text("Methode nicht erlaubt.", 405, { Allow: url.pathname === "/login" ? "GET, HEAD, POST" : "POST" });
      return url.pathname === "/login" ? login(request, password) : redirect("/login", { "Set-Cookie": cookie("", 0) });
    }

    const old = expires - Date.now() / 1000 < MAX_AGE - RENEW_AFTER;
    const renewed = old ? { "Set-Cookie": await newCookie(password) } : {};

    if (/^\/api(\/|$)/.test(url.pathname)) {
      const { status, body, allow } = await syncApi(request, env, url);
      return text(body, status, { ...renewed, ...(allow ? { Allow: allow } : {}) });
    }

    const asset = await env.ASSETS.fetch(request);
    const res = new Response(asset.body, asset);
    for (const [k, v] of Object.entries({ ...BASE_HEADERS, ...renewed })) res.headers.set(k, v);
    res.headers.set("Content-Security-Policy", APP_CSP);
    // Nur der eigene Browser darf speichern und muss jedes Mal nachfragen (und damit angemeldet sein)
    res.headers.set("Cache-Control", "private, no-cache");
    return res;
  },
};
