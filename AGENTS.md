# Regeln für KI-Agenten

## Was nashcalc ist
Rechner für Nash-Gleichgewichte in Street Fighter 6: Aus einer Auszahlungsmatrix (eigene Moves gegen gegnerische) berechnet er die optimalen Häufigkeiten und den Erwartungswert (EV). Dazu kommen Combos, Matchups und Timing.

- **Produkt ist `public/index.html`**: eine einzige Datei mit CSS, HTML und JavaScript, ohne Build und ohne JS-Bibliotheken. Extern geladen wird nur eine Google-Schrift.
- **`worker/` ist der Server davor**: ein Cloudflare Worker ohne Abhängigkeiten. `index.js` ist der Login, `sync.js` die Sync-API mit D1.
- **Tests**: `node --test` (Ordner `test/`, ohne Abhängigkeiten), `npm run e2e` (zwei Browser gegen `wrangler dev` mit lokaler D1, braucht Playwright), `npm run cpu` (CPU-Zeit des Workers pro Anfrage). Nur erfundene Testdaten, das Repo ist öffentlich.
- **`src/` ist die alte Python-Version und bleibt unverändert.** Die `README.md` beschreibt bis auf den Abschnitt zur Web-Version noch diese alte Version.

## Aufbau von public/index.html
Das HTML ist nur ein Gerüst (`#side`, `#app`, `#toast`), alles andere erzeugt das Skript. Die Abschnitte sind mit `// ── name ──` markiert, danach suchen:

- `helpers`: DOM-Helfer `h()`, `lsGet`/`lsSet`, `toast`
- `SF6 data & scenario naming`: Charakterliste `ROSTER`, Namen, Pfade
- `LP solver`: Simplex-Löser `lpMin`, `solveGame`, `simplify`, `analyze`
- `library`: Zustand `lib`, den alle Ansichten lesen
- `local store`: IndexedDB. Daten werden nur über `putDocs` geändert, `loadLibrary` baut `lib` daraus neu auf
- `sync`: Push, Pull, Anzeige, `applyRemote` (fremde Änderungen zeigen), `logout`
- `unsaved scenario`: Entwurf eines ungespeicherten Szenarios
- `backup & files`: Backup und Einlesen einer `matchups.json`
- `combo library`, `matchups`, `move library`, `move editor`: Daten je Bereich
- `timed options inside a scenario`: verzögerte Moves, `fullMatrix`
- `editor / solver`: Zustand `ed`, `scenarioData` (Dateiformat), `editorView`, Undo/Redo
- `sidebar`, `pages`, `frame data`, `timing lab`: Navigation und Seiten
- `routing`: `route()` (Adressen wie `#/s/…`, `#/combos`), `render()`, Start in `init()`

Einige ältere Ansichten (`homeView`, `hubView`, `labView`) werden nicht mehr aufgerufen. Vor einer Änderung prüfen, ob der Code wirklich benutzt wird.

## Login
Eigener Login im Worker, für genau einen Nutzer. Cloudflare Access wird nicht verwendet.

- Jede Anfrage geht zuerst an den Worker (`run_worker_first: true`, muss so bleiben). Ohne gültige Anmeldung gibt es nur `/login`; auch `/api/*` ist gesperrt.
- Das Passwort steht nur im Secret `LOGIN_PASSWORD` (mindestens 32 Zeichen). Fehlt es oder ist es zu kurz, antwortet alles mit 503. Nie ein Standardpasswort einbauen, nie ins Log schreiben.
- **Secrets trägt nur der Nutzer bei Cloudflare ein**, für Production und für Vorschauen getrennt. Agenten setzen, lesen oder erfragen sie nicht. Lokal steht ein reines Testpasswort in `.dev.vars` (nicht im Repo).
- Das Anmelde-Cookie ist mit einem aus dem Passwort abgeleiteten Schlüssel signiert und gilt 90 Tage. Ist es älter als ein Tag, setzt die nächste Anfrage ein neues. Ein neues Passwort meldet alle Geräte ab.
- Die Content-Security-Policy im Worker erlaubt nur, was die App heute lädt. Neue externe Quellen dort eintragen.

## Wo Daten gespeichert werden
Jedes Gerät hat eine vollständige Kopie in IndexedDB, D1 ist der gemeinsame Stand. Gespeichert wird zuerst lokal, dann übertragen.

- **Datensätze** (Schlüssel → JSON): `scenario/<pfad>`, `combo/<charakter>/<id>`, `move/<charakter>/<id>`, `timing/<charakter>/<gegner>`, `matchup/<monat>|<liga>`, `trash/<id>`. Höchstens 1 MB pro Datensatz. Die Regeln für Schlüssel und Inhalt stehen doppelt und müssen gleich bleiben: `KINDS` (`worker/sync.js`) und `DOC_KINDS` (`public/index.html`), `test/rules.test.js` vergleicht sie.
- **IndexedDB** `nashcalc`: Store `docs` (Datensätze, `dirty: 1` = noch nicht übertragen), Store `kv` (`cursor` = Stand des letzten Pulls, `draft:*` = Entwürfe).
- **localStorage** `nashcalc:*`: nur Einstellungen und Ansichtszustand dieses Geräts, wird nicht übertragen.
- **D1**, Binding `DB`: Production `nashcalc-db`, Vorschauen `nashcalc-preview-db` im Block `previews`. Nie vertauschen, `test/config.test.js` prüft es.
  - `docs`: aktueller Stand und Löschmarken, `versions`: überschriebene Fassungen für 30 Tage, `incoming`: nur während eines Pushs, `meta`: Schema-Version

## Sync
- Abgleich beim Öffnen, kurz nach Änderungen, beim Zurückkehren und alle 20 Sekunden, solange die App sichtbar und online ist (`pollDue`): zuerst Push, dann Pull ab `cursor`.
- Die neuere Änderung gewinnt, der Server entscheidet. Geräteuhren werden über die Serverzeit ausgeglichen. Die unterlegene Fassung kommt in `versions`.
- Gelöschtes bleibt dauerhaft als Marke in `docs`. Löschmarken nie entfernen, sonst holen alte Kopien Gelöschtes zurück.
- Ein ungültiger Datensatz ergibt `invalid` nur für sich, die übrigen im Paket werden gespeichert. 400 gibt es nur für kaputte Kopfdaten.
- Bei Fehlern bleibt die Änderung `dirty`, der Abstand zwischen den Versuchen wächst von 5 Sekunden auf 10 Minuten, die Pakete werden kleiner.
- **Tabellen ändern:** in `MIGRATIONS` einen neuen Schritt anhängen, bestehende nie ändern. Der Worker führt ihn beim ersten Zugriff selbst aus. Es gibt keine Cloudflare-Zugangsdaten ausserhalb von Cloudflare.
- **CPU-Zeit ist die engste Grenze** (Gratis-Plan: 10 ms pro Anfrage). Inhalte laufen als Text durch den Worker, geprüft werden sie in SQL. Höchstens 256 KB pro Anfrage, nur ein einzelner grösserer Datensatz geht allein. Nach Änderungen an der API mit `npm run cpu` messen.
- SQL nur mit Parametern.

## Ziel
Private Web-App für Handy und PC mit Sync, auf Cloudflare Workers hinter dem eigenen Login. Gebaut sind Auslieferung, Login und Sync mit D1. Noch nicht gebaut: Start ohne Netz und installierbare App (Service Worker, Manifest). Bis dahin braucht das Öffnen der Seite Netz.

## Arbeitsweise
- Ein Auftrag pro Branch. Branchnamen beginnen mit `claude/` oder `google/`.
- Nie direkt auf `main` arbeiten oder pushen, immer als Pull Request.
- Kleine Änderungen, keine Umbauten ohne Auftrag.
- Aussagen und Annahmen am Code prüfen, nicht raten.
- Keine Schlüssel, Passwörter oder persönlichen Daten ins Repo.
- Pull Requests auf Deutsch: was geändert wurde, wie getestet wurde, was offen ist.
