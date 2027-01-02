# Regeln für KI-Agenten

## Was nashcalc ist
Rechner für Nash-Gleichgewichte in Street Fighter 6: Aus einer Auszahlungsmatrix (eigene Moves gegen gegnerische) berechnet er die optimalen Häufigkeiten und den Erwartungswert (EV). Dazu kommen Combos, Matchups und Timing.

- **Produkt ist `public/index.html`**: eine einzige Datei mit CSS, HTML und JavaScript, ohne Build und ohne JS-Bibliotheken. Daneben liegen nur `sw.js` (Service Worker), `manifest.webmanifest`, `icons/` und `fonts/` (IBM Plex Sans mit Lizenz `OFL.txt`). Von fremden Servern wird nichts geladen.
- **`worker/` ist der Server davor**: ein Cloudflare Worker ohne Abhängigkeiten. `index.js` ist der Login, `sync.js` die Sync-API mit D1.
- **Tests**: `node --test` (Ordner `test/`, ohne Abhängigkeiten), `npm run e2e` (Browser gegen `wrangler dev` mit lokaler D1, braucht Playwright: `e2e/sync.js` prüft den Sync ohne Service Worker, `e2e/pwa.js` Offline-Start, Versionen, Anmeldung und Aussparungen), `npm run cpu` (CPU-Zeit des Workers pro Anfrage). Nur erfundene Testdaten, das Repo ist öffentlich.
- **`src/` ist die alte Python-Version und bleibt unverändert.** Die `README.md` beschreibt bis auf den Abschnitt zur Web-Version noch diese alte Version.

## Aufbau von public/index.html
Das HTML ist nur ein Gerüst (`#side`, `#app`, `#toast`), alles andere erzeugt das Skript. Die Abschnitte sind mit `// ── name ──` markiert, danach suchen:

- `helpers`: DOM-Helfer `h()`, `lsGet`/`lsSet`, `toast`
- `SF6 data & scenario naming`: Charakterliste `ROSTER`, Namen, Pfade
- `LP solver`: Simplex-Löser `lpMin`, `solveGame`, `simplify`, `analyze`
- `library`: Zustand `lib`, den alle Ansichten lesen
- `local store`: IndexedDB. Daten werden nur über `putDocs` geändert, `loadLibrary` baut `lib` daraus neu auf
- `sync`: Push, Pull, Anzeige, `applyRemote` (fremde Änderungen zeigen), `signInDialog`, `logout`
- `app shell`: Service Worker anmelden, App speichern lassen (`storeApp`), Hinweis auf neue Version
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
- Auch Manifest, Icons, Schrift und `sw.js` gibt es nur angemeldet. Der Link zum Manifest braucht deshalb `crossorigin="use-credentials"`.
- «Sign in to sync» meldet in einem Dialog in der App an (`fetch` an `/login`). Kein neuer Tab und kein Verlassen der Seite: Auf dem iPhone kann ein Tab andere Cookies haben, und Ungespeichertes ginge verloren.

## App-Hülle und Start ohne Netz
`public/sw.js` speichert im Cache Storage nur die App-Seite `/` und die Schriften, die sie nennt. Nutzerdaten bleiben in IndexedDB.

- `/api/`, `/login`, `/logout` und alles übrige gehen unberührt am Service Worker vorbei. Das muss so bleiben.
- Gespeichert wird nur eine vollständige Antwort mit Status 200, nicht umgeleitet und mit richtigem Inhaltstyp.
- Seitenaufruf: zuerst Netz, nach 3 Sekunden, ohne Netz oder bei Serverfehlern (5xx, 429) die gespeicherte Fassung. Eine Umleitung zum Login geht durch, gespeicherte App und Daten bleiben dabei erhalten.
- Beim ersten Besuch und nach einem Login sieht der Service Worker den Seitenaufruf nicht sicher. Deshalb verlangt die Seite nach jedem Start selbst das Speichern (`storeApp`).
- Neue Version: Die Seite vergleicht Skript und CSS mit der gespeicherten Fassung und bietet «Reload» an, nie automatisch. Geprüft wird beim Start und beim Zurückkehren, höchstens einmal pro Stunde.
- Schriften kommen zuerst aus dem Speicher. Eine geänderte Datei braucht deshalb einen neuen Namen.
- «Log out» löscht auch die gespeicherte App. Der Service Worker bekommt dafür die Nachricht `clear`, sonst könnte ein laufender Download sie wieder anlegen.
- Was fest am Rand steht, berücksichtigt `--safe-t/r/b/l` (Aussparung und unterer Balken), im Skript `safe("t")`.

## Wo Daten gespeichert werden
Jedes Gerät hat eine vollständige Kopie in IndexedDB, D1 ist der gemeinsame Stand. Gespeichert wird zuerst lokal, dann übertragen.

- **Datensätze** (Schlüssel → JSON): `scenario/<pfad>`, `combo/<charakter>/<id>`, `move/<charakter>/<id>`, `timing/<charakter>/<gegner>`, `matchup/<monat>|<liga>`, `trash/<id>`. Höchstens 1 MB pro Datensatz. Die Regeln für Schlüssel und Inhalt stehen doppelt und müssen gleich bleiben: `KINDS` (`worker/sync.js`) und `DOC_KINDS` (`public/index.html`), `test/rules.test.js` vergleicht sie.
- **IndexedDB** `nashcalc`: Store `docs` (Datensätze, `dirty: 1` = noch nicht übertragen), Store `kv` (`cursor` = Stand des letzten Pulls, `draft:*` = Entwürfe).
- **localStorage** `nashcalc:*`: nur Einstellungen und Ansichtszustand dieses Geräts, wird nicht übertragen.
- **D1**, Binding `DB`: Production `nashcalc-db`, Vorschauen `nashcalc-preview-db` im Block `previews`. Nie vertauschen, `test/config.test.js` prüft es.
  - `docs`: aktueller Stand und Löschmarken, `versions`: überschriebene Fassungen für 30 Tage, `incoming`: nur während eines Pushs, `meta`: Schema-Version

## Sync
- Abgleich beim Öffnen, kurz nach Änderungen, beim Zurückkehren und alle 20 Sekunden, solange die App sichtbar und online ist (`pollDue`): zuerst Push, dann Pull ab `cursor`.
- **Mehrere Fenster auf einem Gerät** teilen sich IndexedDB und die Sync-Sperre, unter Android auch installierte App und Browser-Tab. Das System kann ein Fenster im Hintergrund jederzeit bremsen oder anhalten. Im Hintergrund deshalb nicht auf Meldungen anderer Fenster hin aus IndexedDB lesen (`missed`, `catchUp`), und ein sichtbares Fenster übernimmt die Sperre nach 4 Sekunden (`withSyncLock`).
- Die neuere Änderung gewinnt, der Server entscheidet. Geräteuhren werden über die Serverzeit ausgeglichen. Die unterlegene Fassung kommt in `versions`.
- Gelöschtes bleibt dauerhaft als Marke in `docs`. Löschmarken nie entfernen, sonst holen alte Kopien Gelöschtes zurück.
- Ein ungültiger Datensatz ergibt `invalid` nur für sich, die übrigen im Paket werden gespeichert. 400 gibt es nur für kaputte Kopfdaten.
- Bei Fehlern bleibt die Änderung `dirty`, der Abstand zwischen den Versuchen wächst von 5 Sekunden auf 10 Minuten, die Pakete werden kleiner.
- **Tabellen ändern:** in `MIGRATIONS` einen neuen Schritt anhängen, bestehende nie ändern. Der Worker führt ihn beim ersten Zugriff selbst aus. Es gibt keine Cloudflare-Zugangsdaten ausserhalb von Cloudflare.
- **CPU-Zeit ist die engste Grenze** (Gratis-Plan: 10 ms pro Anfrage). Inhalte laufen als Text durch den Worker, geprüft werden sie in SQL. Höchstens 256 KB pro Anfrage, nur ein einzelner grösserer Datensatz geht allein. Nach Änderungen an der API mit `npm run cpu` messen.
- SQL nur mit Parametern.

## Ziel
Private Web-App für Handy und PC mit Sync, auf Cloudflare Workers hinter dem eigenen Login. Gebaut sind Auslieferung, Login, Sync mit D1, Installation und Start ohne Netz.

## Arbeitsweise
- Ein Auftrag pro Branch. Branchnamen beginnen mit `claude/` oder `google/`.
- Nie direkt auf `main` arbeiten oder pushen, immer als Pull Request.
- Kleine Änderungen, keine Umbauten ohne Auftrag.
- Aussagen und Annahmen am Code prüfen, nicht raten.
- Keine Schlüssel, Passwörter oder persönlichen Daten ins Repo.
- Pull Requests auf Deutsch: was geändert wurde, wie getestet wurde, was offen ist.
