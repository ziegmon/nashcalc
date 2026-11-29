import os
import re
import json
import shutil
import hashlib
import numpy as np
from data_handler import load_from_file
from game_logic import calculate_mixed_nash, enumerate_optimal_strategies, simplify_strategy, resolve_scenario_ev, _raw_payoff
from sf6_data import SF6_CHARACTERS

_ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
VAULT_DIR = os.path.join(_ROOT, "obsidian_vault")
SCENARIOS_DIR = os.path.join(_ROOT, "scenarios")
PLUGIN_SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "obsidian_plugin")
PLUGIN_ID = "nashcalc"
HOME = "Home"
DEFAULT_THRESHOLD = 10


# ── scenario metadata ────────────────────────────────────────────────────────

def _clean(text):
    """Strip characters Obsidian or Windows do not allow in note names."""
    return re.sub(r'[\[\]#^|\\/:*"<>?]', "", str(text)).strip().rstrip(". ")


def _subdirs(source_path):
    """Folder parts of a scenario file relative to scenarios/, or [] if it lives elsewhere."""
    if not source_path:
        return []
    try:
        rel = os.path.relpath(os.path.dirname(os.path.abspath(source_path)), SCENARIOS_DIR)
    except ValueError:
        return []
    if rel == "." or rel.startswith(".."):
        return []
    return [p for p in rel.split(os.sep) if p]


def _character_name(folder):
    norm = lambda s: s.lower().replace(" ", "").replace(".", "")
    for name in SF6_CHARACTERS:
        if norm(name) == norm(folder):
            return name
    return folder.title()


def scenario_meta(stem, context, source_path):
    """Who/what/where of a scenario, derived from its folder (scenarios/<char>/<side>/)
    and its name ('<situation> vs <opponent>')."""
    parts = _subdirs(source_path)
    character = _character_name(parts[0]) if parts else "Unsorted"
    side = "Defense" if len(parts) > 1 and parts[1].lower().startswith("def") else "Offense"
    name = (context.get("name") or stem).strip()
    drink = None
    m = re.search(r"\bDL\s*([0-9])\b", name, flags=re.IGNORECASE)
    if m:
        drink = int(m.group(1))
        name = re.sub(r"\s+", " ", name[:m.start()] + name[m.end():]).strip()
    flags = sorted({f.strip() for f in re.findall(r"\[([^\]]+)\]", name) if f.strip()})
    name = re.sub(r"\s+", " ", re.sub(r"\[[^\]]*\]", " ", name)).strip()
    split = re.split(r"\s+vs\.?\s+", name, maxsplit=1, flags=re.IGNORECASE)
    a_drive = bool(context.get("attacker_drive", 1))
    d_drive = bool(context.get("defender_drive", 1))
    my_drive, opp_drive = (d_drive, a_drive) if side == "Defense" else (a_drive, d_drive)
    return {"character": character, "side": side,
            "situation": split[0].strip() or name,
            "opponent": split[1].strip() if len(split) > 1 else "Any",
            "position": context.get("position", ""), "my_drive": my_drive, "opponent_drive": opp_drive,
            "drink": drink, "flags": flags}


def _scenario_id(source_path, stem):
    if not source_path:
        return "unsaved:" + stem
    try:
        return os.path.relpath(os.path.abspath(source_path), _ROOT).replace(os.sep, "/")
    except ValueError:
        return os.path.abspath(source_path).replace(os.sep, "/")


def _source_exists(scenario_id):
    if scenario_id.startswith("unsaved:"):
        return True
    return os.path.exists(scenario_id if os.path.isabs(scenario_id) else os.path.join(_ROOT, scenario_id))


def _load_resolved(path):
    """Load a scenario file the way the GUI does: linked cells become dmg + linked EV."""
    scenario = load_from_file(path)
    base_dir = os.path.dirname(path)
    values, links = [], {}
    for idx, p in enumerate(scenario.get("payoffs", [])):
        if isinstance(p, dict) and "link" in p:
            dmg = float(p.get("dmg", 0))
            link_path = p["link"]
            if not os.path.isabs(link_path):
                link_path = os.path.normpath(os.path.join(base_dir, link_path))
            try:
                values.append(dmg + resolve_scenario_ev(link_path))
                links[idx] = link_path
            except Exception:
                values.append(dmg)
        else:
            values.append(_raw_payoff(p))
    atk = scenario.get("attacker_moves", [])
    dfn = scenario.get("defender_moves", [])
    matrix = np.array(values).reshape(len(atk), len(dfn))
    return atk, dfn, matrix, links, scenario.get("context") or {}


# ── solving ──────────────────────────────────────────────────────────────────

def _pairs(moves, probs, keep_zero=False):
    pairs = [[m, round(float(p), 4)] for m, p in zip(moves, probs) if keep_zero or p > 0.005]
    return sorted(pairs, key=lambda x: x[1], reverse=True)


def _record(stem, atk, dfn, matrix, links, context, source_path, threshold):
    """Everything the Obsidian hub needs for one scenario, from the player's own perspective."""
    meta = scenario_meta(stem, context, source_path)
    offense = meta["side"] == "Offense"
    me, them = ("attacker", "defender") if offense else ("defender", "attacker")
    sign = 1 if offense else -1

    full = calculate_mixed_nash(atk, dfn, matrix)
    if isinstance(full, str):
        raise ValueError(full)
    _, _, p_atk, p_dfn, ev = full
    multiple = any(len(r[1]) > 1 for r in (enumerate_optimal_strategies(atk, dfn, matrix, "attacker"),
                                          enumerate_optimal_strategies(atk, dfn, matrix, "defender")) if r)

    def simplified(player):
        r = simplify_strategy(atk, dfn, matrix, player, threshold)
        if r is None:
            raise ValueError("solver failed")
        return (r[0], r[2], r[4]) if player == "attacker" else (r[1], r[3], r[4])

    my_moves, my_probs, my_ev = simplified(me)
    their_moves, their_probs, _ = simplified(them)

    if offense:
        rows, cols, values, p_you, p_opp = atk, dfn, matrix, p_atk, p_dfn
    else:
        rows, cols, values, p_you, p_opp = dfn, atk, -matrix.T, p_dfn, p_atk
    n_dfn = len(dfn)
    cell_links = []
    for idx, child in links.items():
        i, j = divmod(idx, n_dfn)
        r, c = (i, j) if offense else (j, i)
        cell_links.append({"r": r, "c": c, "to": _scenario_id(child, "")})

    return {**meta, "id": _scenario_id(source_path, stem),
            "simple": {"ev": round(sign * my_ev), "you": _pairs(my_moves, my_probs),
                       "opp": _pairs(their_moves, their_probs)},
            "full": {"ev": round(sign * ev), "you": _pairs(rows, p_you, True), "opp": _pairs(cols, p_opp, True),
                     "rows": list(rows), "cols": list(cols),
                     "values": [[round(float(v)) for v in row] for row in values],
                     "p_rows": [round(float(p), 4) for p in p_you], "p_cols": [round(float(p), 4) for p in p_opp],
                     "multiple": multiple},
            "links": cell_links}


def _collect(stem, atk, dfn, matrix, links, context, source_path, threshold, out, visited):
    """Solve a scenario and, recursively, every scenario linked from its cells."""
    if source_path:
        visited.add(os.path.normcase(os.path.abspath(source_path)))
    for child in links.values():
        if os.path.exists(child) and os.path.normcase(os.path.abspath(child)) not in visited:
            c_atk, c_dfn, c_matrix, c_links, c_ctx = _load_resolved(child)
            _collect(os.path.splitext(os.path.basename(child))[0], c_atk, c_dfn, c_matrix, c_links,
                     c_ctx, child, threshold, out, visited)
    out.append(_record(stem, atk, dfn, matrix, links, context, source_path, threshold))


# ── vault ────────────────────────────────────────────────────────────────────

HOME_CSS = """/* Generated by NashCalc — overwritten on every export. */
.nc-home .inline-title, .nc-home .metadata-container,
.nc-hub .inline-title, .nc-hub .metadata-container { display: none; }
.nc-home h1 {
  text-align: center; font-size: 0.85em; font-weight: 600; letter-spacing: 0.35em;
  text-transform: uppercase; color: var(--text-faint); border: none; margin: 3em 0 2em;
}
.nc-home ul {
  list-style: none; padding: 0; margin: 0 auto; max-width: 760px;
  display: grid; grid-template-columns: repeat(auto-fit, 160px); justify-content: center; gap: 18px;
}
.nc-home li { margin: 0 !important; padding: 0; }
.nc-home li::marker, .nc-home .list-bullet, .nc-home .list-collapse-indicator { display: none; content: none; }
.nc-home li > a.internal-link {
  --nc-accent: var(--interactive-accent);
  position: relative; overflow: hidden;
  display: flex; flex-direction: column; align-items: center; justify-content: flex-end;
  aspect-ratio: 3 / 4; padding-bottom: 14px; border-radius: 16px;
  background:
    radial-gradient(circle at 50% 38%, color-mix(in srgb, var(--nc-accent) 45%, transparent), transparent 62%),
    linear-gradient(180deg, color-mix(in srgb, var(--nc-accent) 16%, var(--background-secondary)), var(--background-secondary));
  border: 1px solid color-mix(in srgb, var(--nc-accent) 35%, var(--background-modifier-border));
  color: var(--text-normal); text-decoration: none; font-weight: 600; letter-spacing: 0.08em;
  text-transform: uppercase; font-size: 0.8em;
  transition: transform 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease;
}
.nc-home li > a.internal-link::before {
  position: absolute; top: 42%; left: 50%; transform: translate(-50%, -50%);
  font-size: 4.2em; font-weight: 800; letter-spacing: 0; line-height: 1;
  color: var(--nc-accent); text-shadow: 0 4px 24px color-mix(in srgb, var(--nc-accent) 60%, transparent);
}
.nc-home li > a.internal-link:hover {
  transform: translateY(-4px); text-decoration: none;
  border-color: var(--nc-accent);
  box-shadow: 0 10px 30px color-mix(in srgb, var(--nc-accent) 35%, transparent);
}
"""


def _accent(name):
    hue = int(hashlib.md5(name.encode("utf-8")).hexdigest(), 16) % 360
    return f"hsl({hue}, 70%, 58%)"


def _update_json(path, updates):
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        data = {}
    new = {k: (v(data.get(k)) if callable(v) else v) for k, v in updates.items()}
    if any(data.get(k) != v for k, v in new.items()):
        data.update(new)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)


def _write_note(vault_dir, name, cssclass, body):
    path = os.path.join(vault_dir, name + ".md")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(["---", "nashcalc_hub: true", "cssclasses:", f"  - {cssclass}", "---", "", body, ""]))
    return os.path.normcase(path)


def _is_generated(path):
    """Notes written by any version of this exporter (hubs and the old per-scenario notes)."""
    try:
        with open(path, encoding="utf-8") as f:
            head = f.read(2000)
    except OSError:
        return False
    if not head.startswith("---"):
        return False
    fm = head[:head.find("\n---", 3)]
    return "nashcalc_hub: true" in fm or "\n  - nashcalc" in fm


def _sync_vault(vault_dir, new_records):
    obsidian = os.path.join(vault_dir, ".obsidian")
    plugin_dir = os.path.join(obsidian, "plugins", PLUGIN_ID)
    os.makedirs(plugin_dir, exist_ok=True)
    for name in os.listdir(PLUGIN_SRC):
        shutil.copy2(os.path.join(PLUGIN_SRC, name), os.path.join(plugin_dir, name))

    data_path = os.path.join(plugin_dir, "scenarios.json")
    try:
        with open(data_path, encoding="utf-8") as f:
            records = {r["id"]: r for r in json.load(f)}
    except (OSError, ValueError, KeyError, TypeError):
        records = {}
    records.update({r["id"]: r for r in new_records})
    records = {k: r for k, r in records.items() if _source_exists(k)}
    with open(data_path, "w", encoding="utf-8") as f:
        json.dump(sorted(records.values(), key=lambda r: r["id"]), f, ensure_ascii=False)

    characters = sorted({r["character"] for r in records.values()})
    written = {_write_note(vault_dir, HOME, "nc-home",
                           "\n".join(["# Select Character", ""] + [f"- [[{_clean(c)}|{c}]]" for c in characters]))}
    for c in characters:
        written.add(_write_note(vault_dir, _clean(c), "nc-hub",
                                f"[[{HOME}]]\n\n```{PLUGIN_ID}\ncharacter: {c}\n```"))

    for root, dirs, files in os.walk(vault_dir, topdown=False):
        rel = os.path.relpath(root, vault_dir)
        if rel != "." and any(p.startswith(".") for p in rel.split(os.sep)):
            continue
        for name in files:
            path = os.path.join(root, name)
            if name.endswith(".md") and os.path.normcase(path) not in written and _is_generated(path):
                os.remove(path)
        if rel != "." and not os.listdir(root):
            os.rmdir(root)

    rules = []
    for c in characters:
        sel = f'.nc-home a.internal-link[data-href="{_clean(c)}"]'
        rules.append(f"{sel} {{ --nc-accent: {_accent(c)}; }}\n"
                     f"{sel}::before {{ content: {json.dumps(_clean(c)[:1].upper() or '?')}; }}")
    os.makedirs(os.path.join(obsidian, "snippets"), exist_ok=True)
    with open(os.path.join(obsidian, "snippets", "nashcalc.css"), "w", encoding="utf-8") as f:
        f.write(HOME_CSS + "\n".join(rules) + "\n")
    _update_json(os.path.join(obsidian, "appearance.json"),
                 {"enabledCssSnippets": lambda cur: sorted(set(cur or []) | {"nashcalc"})})
    _update_json(os.path.join(obsidian, "app.json"),
                 {"defaultViewMode": "preview", "showInlineTitle": False, "propertiesInDocument": "hidden"})
    _update_json(os.path.join(obsidian, "core-plugins.json"), {"page-preview": False})
    plugins_path = os.path.join(obsidian, "community-plugins.json")
    try:
        with open(plugins_path, encoding="utf-8") as f:
            enabled = json.load(f)
    except (OSError, ValueError):
        enabled = []
    if PLUGIN_ID not in enabled:
        with open(plugins_path, "w", encoding="utf-8") as f:
            json.dump(enabled + [PLUGIN_ID], f, indent=2)


# ── public entry points ──────────────────────────────────────────────────────

def export_scenario(stem, atk, dfn, matrix, links, context, source_path=None, vault_dir=VAULT_DIR,
                    threshold=DEFAULT_THRESHOLD):
    """Solve the scenario (and every linked scenario) and refresh the vault. Returns the count."""
    records = []
    _collect(stem, atk, dfn, matrix, links, context, source_path, threshold, records, set())
    _sync_vault(vault_dir, records)
    return len(records)


def export_folder(folder, vault_dir=VAULT_DIR, threshold=DEFAULT_THRESHOLD):
    """Export every scenario JSON under a folder. Returns (written, failed_paths)."""
    visited, records, failed = set(), [], []
    for root, _, files in os.walk(folder):
        for name in sorted(files):
            if not name.lower().endswith(".json"):
                continue
            path = os.path.join(root, name)
            if os.path.normcase(os.path.abspath(path)) in visited:
                continue
            try:
                atk, dfn, matrix, links, ctx = _load_resolved(path)
                _collect(os.path.splitext(name)[0], atk, dfn, matrix, links, ctx, path, threshold, records, visited)
            except Exception:
                failed.append(path)
    _sync_vault(vault_dir, records)
    return len(records), failed
