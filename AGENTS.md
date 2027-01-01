# Regeln für KI-Agenten

## Was nashcalc ist
Rechner für Nash-Gleichgewichte in Street Fighter 6: Aus einer Auszahlungsmatrix (eigene Moves gegen gegnerische) berechnet er die optimalen Häufigkeiten und den Erwartungswert (EV). Dazu kommen Combos, Matchups und Timing.

- **Produkt ist `public/index.html`**: eine einzige Datei mit CSS, HTML und JavaScript, ohne Build und ohne JS-Bibliotheken. Extern geladen wird nur eine Google-Schrift.
- **`src/` ist die alte Python-Version und bleibt unverändert.** Die `README.md` beschreibt bis auf den Abschnitt zur Web-Version noch diese alte Version.

## Aufbau von public/index.html
Das HTML ist nur ein Gerüst (`#side`, `#app`, `#toast`), alles andere erzeugt das Skript. Die Abschnitte sind mit `// ── name ──` markiert, danach suchen:

- `helpers`: DOM-Helfer `h()`, `lsGet`/`lsSet`, `toast`
- `SF6 data & scenario naming`: Charakterliste `ROSTER`, Namen, Pfade
- `LP solver`: Simplex-Löser `lpMin`, `solveGame`, `simplify`, `analyze`
- `library (scenarios folder)`: Zustand `lib`, Laden und Speichern der Dateien
- `combo library`, `matchups`, `move library`, `move editor`: Daten je Bereich
- `timed options inside a scenario`: verzögerte Moves, `fullMatrix`
- `editor / solver`: Zustand `ed`, `scenarioData` (Dateiformat), `editorView`, Undo/Redo
- `sidebar`, `pages`, `frame data`, `timing lab`: Navigation und Seiten
- `routing`: `route()` (Adressen wie `#/s/…`, `#/combos`), `render()`, Start in `init()`

Einige ältere Ansichten (`homeView`, `hubView`, `labView`) werden nicht mehr aufgerufen. Vor einer Änderung prüfen, ob der Code wirklich benutzt wird.

## Wo Daten gespeichert werden
Es gibt keinen Server und noch keinen Sync.

- **JSON-Dateien in einem lokalen Ordner**, den der Nutzer auswählt (File System Access API). Ein Unterordner `scenarios` wird bevorzugt.
  - `<charakter>/offense|defense/*.json`: Szenarien
  - `<charakter>/combos.json`, `<charakter>/moves.json`, `<charakter>/timing.json`
  - `matchups.json` direkt im Hauptordner
- **Lesemodus** über die Dateiauswahl (`loadFallback`): lädt Szenarien, Combos und Matchups, aber nicht `moves.json` und `timing.json`. Szenarien und Combos werden beim Speichern heruntergeladen.
- **IndexedDB** `nashcalc`, Store `kv`, Schlüssel `root`: nur der Verweis auf den Ordner.
- **localStorage** `nashcalc:*`: Einstellungen, Ansichtszustand und gelöschte Szenarien (`nashcalc:trash`, 30 Tage).

## Ziel
Private Web-App für Handy und PC mit Sync, später auf Cloudflare Workers mit D1, hinter Cloudflare Access. Vorbereitet ist nur die Auslieferung als statische Seite (`wrangler.jsonc`, nur der Ordner `public/`); Sync, D1 und Access sind noch nicht gebaut.

## Arbeitsweise
- Ein Auftrag pro Branch. Branchnamen beginnen mit `claude/` oder `google/`.
- Nie direkt auf `main` arbeiten oder pushen, immer als Pull Request.
- Kleine Änderungen, keine Umbauten ohne Auftrag.
- Aussagen und Annahmen am Code prüfen, nicht raten.
- Keine Schlüssel, Passwörter oder persönlichen Daten ins Repo.
- Pull Requests auf Deutsch: was geändert wurde, wie getestet wurde, was offen ist.
