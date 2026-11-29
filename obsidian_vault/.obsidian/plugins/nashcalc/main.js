const { Plugin } = require("obsidian");

function h(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

const pct = (p) => `${Math.round(p * 100)}%`;
const signed = (v) => (v > 0 ? `+${v}` : `${v}`);

function opponentLabel(s) {
  let label = s.opponent + (s.opponent_drive ? "" : " (burnout)");
  if (s.position && s.position !== "Midscreen") label += ` · ${s.position}`;
  return label;
}

function bars(title, pairs, kind, showZero) {
  const col = h("div", "nc-col");
  col.appendChild(h("div", "nc-col-title", title));
  for (const [move, p] of pairs) {
    if (!showZero && p <= 0.005) continue;
    const row = h("div", "nc-bar-row" + (p <= 0.005 ? " is-zero" : ""));
    row.appendChild(h("span", "nc-bar-move", move));
    const track = h("span", "nc-bar-track");
    const fill = h("span", `nc-bar-fill nc-${kind}`);
    fill.style.width = `${Math.max(p * 100, p > 0.005 ? 2 : 0)}%`;
    track.appendChild(fill);
    row.appendChild(track);
    row.appendChild(h("span", "nc-bar-pct", p > 0.005 ? pct(p) : "–"));
    col.appendChild(row);
  }
  return col;
}

function matrix(full, links, onLink) {
  const wrap = h("div", "nc-matrix-wrap");
  const table = h("table", "nc-matrix");
  const max = Math.max(1, ...full.values.flat().map(Math.abs));
  const head = h("tr");
  head.appendChild(h("th", "nc-corner", "You ＼ Opp"));
  full.cols.forEach((c, j) => {
    const th = h("th", full.p_cols[j] > 0.005 ? "is-used" : "");
    th.appendChild(h("div", "", c));
    th.appendChild(h("div", "nc-sub", full.p_cols[j] > 0.005 ? pct(full.p_cols[j]) : "–"));
    head.appendChild(th);
  });
  table.appendChild(head);
  full.rows.forEach((r, i) => {
    const tr = h("tr");
    const th = h("th", "nc-rowhead" + (full.p_rows[i] > 0.005 ? " is-used" : ""));
    th.appendChild(h("span", "", r));
    th.appendChild(h("span", "nc-sub", full.p_rows[i] > 0.005 ? ` ${pct(full.p_rows[i])}` : ""));
    tr.appendChild(th);
    full.values[i].forEach((v, j) => {
      const td = h("td", "", String(v));
      const t = Math.abs(v) / max;
      const color = v >= 0 ? "var(--color-green)" : "var(--color-red)";
      td.style.background = `color-mix(in srgb, ${color} ${Math.round(t * 45)}%, transparent)`;
      if (full.p_rows[i] > 0.005 && full.p_cols[j] > 0.005) td.classList.add("is-used");
      const link = links.find((l) => l.r === i && l.c === j);
      if (link) {
        td.classList.add("is-link");
        td.title = "Open follow-up";
        td.appendChild(h("span", "nc-arrow", " ↗"));
        td.addEventListener("click", () => onLink(link.to));
      }
      tr.appendChild(td);
    });
    table.appendChild(tr);
  });
  wrap.appendChild(table);
  return wrap;
}

function render(root, items, character) {
  const key = `nashcalc:${character}`;
  let st = {};
  try { st = JSON.parse(localStorage.getItem(key)) || {}; } catch (e) { st = {}; }
  const save = () => { try { localStorage.setItem(key, JSON.stringify(st)); } catch (e) { /* ignore */ } };

  const sitKey = (s) => `${s.side}|${s.situation}`;
  const sits = [...new Set(items.map(sitKey))].sort((a, b) => a.localeCompare(b));

  function goTo(id) {
    const s = items.find((x) => x.id === id);
    if (!s) return;
    Object.assign(st, { side: s.side, sit: sitKey(s), drive: s.my_drive, opp: opponentLabel(s), dl: s.drink,
                        flags: [...(s.flags || [])] });
    draw();
  }

  function draw() {
    root.empty ? root.empty() : (root.innerHTML = "");
    if (!["Offense", "Defense"].includes(st.side)) st.side = "Offense";
    if (typeof st.drive !== "boolean") st.drive = false;

    const tabs = h("div", "nc-tabs");
    for (const side of ["Offense", "Defense"]) {
      const tab = h("div", "nc-tab" + (st.side === side ? " is-active" : ""), side);
      tab.addEventListener("click", () => { st.side = side; draw(); });
      tabs.appendChild(tab);
    }
    root.appendChild(tabs);

    const sideSits = sits.filter((k) => k.startsWith(`${st.side}|`));
    if (!sideSits.length) {
      root.appendChild(h("div", "nc-empty", `No ${st.side.toLowerCase()} scenarios yet.`));
      save();
      return;
    }
    if (!sideSits.includes(st.sit)) st.sit = sideSits[0];

    const controls = h("div", "nc-controls");
    const select = h("select", "dropdown nc-select");
    for (const k of sideSits) {
      const opt = h("option", "", k.split("|")[1]);
      opt.value = k;
      select.appendChild(opt);
    }
    select.value = st.sit;
    select.addEventListener("change", () => { st.sit = select.value; draw(); });
    controls.appendChild(select);

    const driveLabel = h("label", "nc-check");
    const drive = h("input");
    drive.type = "checkbox";
    drive.checked = st.drive;
    drive.addEventListener("change", () => { st.drive = drive.checked; draw(); });
    driveLabel.appendChild(drive);
    driveLabel.appendChild(h("span", "", "Drive"));
    controls.appendChild(driveLabel);
    root.appendChild(controls);

    const pool = items.filter((s) => sitKey(s) === st.sit && s.my_drive === st.drive);
    if (!pool.length) {
      root.appendChild(h("div", "nc-empty", `Not solved ${st.drive ? "with" : "without"} Drive yet.`));
      save();
      return;
    }
    const opponents = [...new Set(pool.map(opponentLabel))]
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (!opponents.includes(st.opp)) st.opp = opponents[0];

    if (opponents.length > 1) {
      const pills = h("div", "nc-pills");
      for (const o of opponents) {
        const pill = h("div", "nc-pill" + (o === st.opp ? " is-active" : ""), o);
        pill.addEventListener("click", () => { st.opp = o; draw(); });
        pills.appendChild(pill);
      }
      root.appendChild(pills);
    }

    const forOpp = pool.filter((x) => opponentLabel(x) === st.opp);
    const allFlags = [...new Set(forOpp.flatMap((x) => x.flags || []))].sort();
    if (!Array.isArray(st.flags)) st.flags = [];
    if (allFlags.length) {
      const row = h("div", "nc-flags");
      for (const f of allFlags) {
        const label = h("label", "nc-check nc-flag");
        const box = h("input");
        box.type = "checkbox";
        box.checked = st.flags.includes(f);
        box.addEventListener("change", () => {
          st.flags = box.checked ? [...st.flags, f] : st.flags.filter((x) => x !== f);
          draw();
        });
        label.appendChild(box);
        label.appendChild(h("span", "", f));
        row.appendChild(label);
      }
      root.appendChild(row);
    }
    const wanted = allFlags.filter((f) => st.flags.includes(f)).join("|");
    const variants = forOpp.filter((x) => (x.flags || []).join("|") === wanted)
      .sort((a, b) => (a.drink ?? -1) - (b.drink ?? -1));
    if (!variants.length) {
      root.appendChild(h("div", "nc-empty", "Not solved for this combination yet."));
      save();
      return;
    }
    if (!variants.some((x) => x.drink === st.dl)) st.dl = variants[0].drink;
    const s = variants.find((x) => x.drink === st.dl);

    const card = h("div", "nc-card");
    const top = h("div", "nc-top");
    const view = st.full ? s.full : s.simple;
    const ev = h("div", "nc-ev " + (view.ev >= 0 ? "is-pos" : "is-neg"));
    ev.appendChild(h("span", "nc-ev-label", "EV"));
    ev.appendChild(h("span", "nc-ev-value", signed(view.ev)));
    top.appendChild(ev);
    const info = [s.position, s.opponent_drive ? "" : "opponent burnout"].filter(Boolean).join(" · ");
    top.appendChild(h("div", "nc-info", info));

    const seg = h("div", "nc-seg");
    for (const [label, full] of [["Simplified", false], ["Full", true]]) {
      const b = h("div", !!st.full === full ? "is-active" : "", label);
      b.addEventListener("click", () => { st.full = full; draw(); });
      seg.appendChild(b);
    }
    top.appendChild(seg);
    card.appendChild(top);

    if (variants.some((x) => x.drink !== null && x.drink !== undefined)) {
      const drinkRow = h("div", "nc-drink");
      drinkRow.appendChild(h("span", "nc-drink-label", "Drink"));
      const levels = h("div", "nc-seg");
      for (const v of variants) {
        const chip = h("div", v.drink === st.dl ? "is-active" : "", String(v.drink ?? "–"));
        chip.addEventListener("click", () => { st.dl = v.drink; draw(); });
        levels.appendChild(chip);
      }
      drinkRow.appendChild(levels);
      card.appendChild(drinkRow);
    }

    const cols = h("div", "nc-cols");
    cols.appendChild(bars("You", view.you, "you", st.full));
    cols.appendChild(bars("Opponent", view.opp, "opp", st.full));
    card.appendChild(cols);

    if (st.full) {
      if (s.full.multiple) card.appendChild(h("div", "nc-note", "Several equally good mixes exist — this is one of them."));
      card.appendChild(matrix(s.full, s.links || [], goTo));
    }
    root.appendChild(card);
    save();
  }

  draw();
}

module.exports = class NashCalcPlugin extends Plugin {
  async onload() {
    this.registerMarkdownCodeBlockProcessor("nashcalc", async (source, el) => {
      el.classList.add("nc-app");
      const character = ((source.match(/character:\s*(.+)/) || [])[1] || "").trim();
      let data;
      try {
        data = JSON.parse(await this.app.vault.adapter.read(`${this.manifest.dir}/scenarios.json`));
      } catch (e) {
        el.appendChild(h("div", "nc-empty", "No scenarios exported yet."));
        return;
      }
      const items = data.filter((s) => s.character === character);
      el.appendChild(h("h1", "nc-title", character));
      const body = h("div");
      el.appendChild(body);
      if (!items.length) body.appendChild(h("div", "nc-empty", "No scenarios exported yet."));
      else render(body, items, character);
    });
  }
};
