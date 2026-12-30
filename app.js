'use strict';
/* Verbrauch – Wasser, Gas, Strom und Balkonkraftwerk (PWA, Abgleich über Google Drive).
 * Rechen- und Abgleichlogik: core.js */

// ───────────────────────── Hilfsfunktionen ─────────────────────────
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const fmtDate = iso => iso ? iso.split('-').reverse().join('.') : '';
const EUR = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const money = v => EUR.format(v);
const n1 = (v, d = 1) => v.toLocaleString('de-DE', { maximumFractionDigits: d });
const inNum = v => v == null || v === '' ? '' : String(v).replace('.', ',');
const download = (name, text, type) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 4200);
}

const MED = {
  strom: { name: 'Strom', unit: 'kWh', price: 'Arbeitspreis (ct je kWh)' },
  gas: { name: 'Gas', unit: 'm³', price: 'Arbeitspreis (ct je kWh)' },
  wasser: { name: 'Wasser', unit: 'm³', price: 'Frischwasser (€ je m³)' }
};
const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

// ───────────────────────── Daten ─────────────────────────
const LS = { data: 'verbrauch.data.v1', cid: 'verbrauch.clientId', fileId: 'verbrauch.fileId', connected: 'verbrauch.connected', dirty: 'verbrauch.dirty', lastSync: 'verbrauch.lastSync', theme: 'verbrauch.theme' };
function applyTheme() {
  const t = localStorage.getItem(LS.theme);
  if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
}
const FILE_NAME = 'Verbrauch-Daten.json';
const FOLDER_NAME = 'Verbrauch';

// Alle Apps liegen unter derselben Adresse: Eine schon eingetragene Client-ID gilt gleich mit.
if (localStorage.getItem(LS.cid) === null) {
  const other = localStorage.getItem('fin.clientId') || localStorage.getItem('haus.clientId');
  if (other) localStorage.setItem(LS.cid, other);
}

let db = loadLocal(), rev = 0;
function loadLocal() {
  try { const d = JSON.parse(localStorage.getItem(LS.data)); if (d) return fill(d); } catch { /* ignorieren */ }
  return Core.empty();
}
function fill(d) { for (const c of Core.COLLS) d[c] = Array.isArray(d[c]) ? d[c] : []; return d; }
function saveLocal() { localStorage.setItem(LS.data, JSON.stringify(db)); }
function touch() { rev++; localStorage.setItem(LS.dirty, '1'); saveLocal(); setStatus(); syncSoon(); }
function upsert(coll, obj) { Core.put(db, coll, obj); touch(); }
const act = c => db[c].filter(x => !x.deleted);
const readingsOf = med => act('readings').filter(r => r.med === med).sort((a, b) => b.date.localeCompare(a.date));
const tariffsOf = med => Core.sorted(act('tariffs').filter(t => t.med === med));
const pref = (id, def) => ({ ...def, ...act('prefs').find(p => p.id === id) });
const contract = med => pref('contract-' + med, { startMonth: 1, count: 12 });
const solarShare = () => pref('solar', { share: 100 }).share / 100;

// ───────────────────────── Dialoge ─────────────────────────
const dlg = $('#dlg'), dlg2 = $('#dlg2');
function confirmDlg(msg, okLabel = 'Löschen') {
  return new Promise(res => {
    dlg2.innerHTML = `<form><h2>Bitte bestätigen</h2><p>${esc(msg)}</p>
      <div class="actions"><button type="button" class="btn" data-x>Abbrechen</button><button class="btn danger">${esc(okLabel)}</button></div></form>`;
    let ok = false;
    dlg2.onclose = () => res(ok);
    $('[data-x]', dlg2).onclick = () => dlg2.close();
    $('form', dlg2).onsubmit = e => { e.preventDefault(); ok = true; dlg2.close(); };
    dlg2.showModal();
  });
}
// Formulardialog. save(Werte) liefert eine Fehlermeldung oder nichts.
function formDlg(title, body, save, remove) {
  dlg.innerHTML = `<form><h2>${esc(title)}</h2>${body}<div class="err"></div>
    <div class="actions">${remove ? '<button type="button" class="btn danger left" data-del>Löschen</button>' : ''}<button type="button" class="btn" data-x>Abbrechen</button><button class="btn primary">Speichern</button></div></form>`;
  const form = $('form', dlg);
  $('[data-x]', dlg).onclick = () => dlg.close();
  if (remove) $('[data-del]', dlg).onclick = async () => { if (await confirmDlg('Diesen Eintrag wirklich löschen?')) { remove(); dlg.close(); render(); } };
  form.onsubmit = e => {
    e.preventDefault();
    const error = save(Object.fromEntries(new FormData(form)));
    if (error) { $('.err', dlg).textContent = error; return; }
    dlg.close(); render();
  };
  dlg.showModal();
}
const field = (label, name, value, extra = 'inputmode="decimal"') => `<label>${label}<input name="${name}" value="${esc(value)}" ${extra}></label>`;
const dateField = (label, name, value) => field(label, name, value, 'type="date" required');

function editReading(med, r) {
  const u = MED[med].unit;
  formDlg(r ? 'Zählerstand ändern' : `Zählerstand ${MED[med].name}`,
    dateField('Abgelesen am', 'date', r?.date || today()) +
    field(`Zählerstand (${u})`, 'value', inNum(r?.value)) +
    `<details ${r?.neu != null ? 'open' : ''}><summary>Zähler wurde gewechselt</summary><div class="small muted">Oben den letzten Stand des alten Zählers eintragen, hier den Startstand des neuen.</div>${field(`Startstand neuer Zähler (${u})`, 'neu', inNum(r?.neu))}</details>`,
    v => {
      const value = Core.num(v.value), neu = v.neu.trim() ? Core.num(v.neu) : null;
      const bad = Core.checkReading(readingsOf(med), v.date, value, neu, r?.id);
      if (bad) return readingError(bad);
      upsert('readings', { id: r?.id || uid(), med, date: v.date, value, neu });
    },
    r && (() => upsert('readings', { ...r, deleted: true })));
}

const readingError = e => ({
  date: 'Bitte ein Datum wählen.',
  value: 'Bitte eine Zahl eingeben.',
  exists: 'Für diesen Tag gibt es schon eine Ablesung.',
  lower: `Kleiner als am ${fmtDate(e.date)} (${n1(e.value || 0, 3)}). Bei einem Zählerwechsel den Stand dort anpassen.`,
  higher: `Größer als am ${fmtDate(e.date)} (${n1(e.value || 0, 3)}).`
})[e.type];

// Alle Zähler in einem Fenster. Leere Felder werden nicht gespeichert.
function enterAll(focus = 'strom') {
  dlg.innerHTML = `<form><h2>Zählerstände erfassen</h2>
    <label>Abgelesen am<input type="date" name="date" value="${today()}" required></label>
    <div style="margin-top:12px">${Object.entries(MED).map(([med, M]) => `<label class="meter">${icon(med)}<span class="m"><b>${M.name}</b><span data-last="${med}"></span><span data-info="${med}"></span></span><span class="field"><input name="${med}" inputmode="decimal" placeholder="Stand" autocomplete="off"><em>${M.unit}</em></span></label>`).join('')}</div>
    <div class="err"></div><div class="actions"><button type="button" class="btn" data-x>Abbrechen</button><button class="btn primary" data-save></button></div></form>`;
  const form = $('form', dlg);
  const entries = () => Object.keys(MED).map(med => ({ med, raw: form.elements[med].value.trim() })).filter(e => e.raw).map(e => ({ ...e, value: Core.num(e.raw) }));
  const update = () => {
    const date = form.elements.date.value;
    for (const med of Object.keys(MED)) {
      const u = MED[med].unit, rs = readingsOf(med), last = rs.find(r => r.date < date), raw = form.elements[med].value.trim();
      $(`[data-last="${med}"]`, dlg).textContent = last ? `zuletzt ${n1(last.neu ?? last.value, 3)} ${u} am ${fmtDate(last.date)}` : 'noch keine frühere Ablesung';
      const info = $(`[data-info="${med}"]`, dlg), bad = raw && Core.checkReading(rs, date, Core.num(raw));
      info.className = bad ? 'bad' : raw ? 'good' : '';
      if (bad) info.textContent = readingError(bad);
      else if (!raw) info.textContent = 'darf leer bleiben';
      else if (!last) info.textContent = 'erste Ablesung';
      else { const days = Core.toDay(date) - Core.toDay(last.date); info.textContent = `+${n1(Core.num(raw) - (last.neu ?? last.value), 3)} ${u} seit ${days} ${days === 1 ? 'Tag' : 'Tagen'}`; }
    }
    const n = entries().length, btn = $('[data-save]', dlg);
    btn.textContent = n === 1 ? '1 Stand speichern' : n ? `${n} Stände speichern` : 'Speichern';
    btn.disabled = !n;
  };
  form.oninput = update;
  form.onsubmit = e => {
    e.preventDefault();
    const date = form.elements.date.value, list = entries();
    // Erst alles prüfen, dann speichern: kein halb übernommener Ablesetag.
    const wrong = list.filter(x => Core.checkReading(readingsOf(x.med), date, x.value));
    if (!list.length || wrong.length) { $('.err', dlg).textContent = wrong.length ? `Bitte ${wrong.map(x => MED[x.med].name).join(' und ')} prüfen. Es wurde noch nichts gespeichert.` : ''; return; }
    for (const x of list) Core.put(db, 'readings', { id: uid(), med: x.med, date, value: x.value, neu: null });
    touch(); dlg.close(); render(); toast(list.length === 1 ? '1 Zählerstand gespeichert.' : `${list.length} Zählerstände gespeichert.`);
  };
  $('[data-x]', dlg).onclick = () => dlg.close();
  update(); dlg.showModal(); form.elements[focus].focus();
}

function editTariff(med, t) {
  const list = tariffsOf(med), last = t || list[list.length - 1] || {};
  const p = Core.period(contract(med).startMonth, today());
  formDlg(t ? 'Tarif ändern' : `Neuer Tarif ${MED[med].name}`,
    dateField('Gültig ab', 'from', t?.from || (list.length ? today() : p.from)) +
    field(MED[med].price, 'arbeit', inNum(last.arbeit)) +
    (med === 'wasser' ? field('Abwasser (€ je m³)', 'abwasser', inNum(last.abwasser)) : '') +
    field(med === 'wasser' ? 'Feste Gebühren pro Jahr (€), z. B. Grund- und Niederschlagsgebühr' : 'Grundpreis pro Jahr (€)', 'grund', inNum(last.grund)) +
    field('Abschlag pro Fälligkeit (€ im Monat)', 'abschlag', inNum(last.abschlag)) +
    (med === 'gas' ? field('Brennwert (kWh je m³, steht auf der Rechnung)', 'brennwert', inNum(last.brennwert ?? 11.2)) + field('Zustandszahl (steht auf der Rechnung)', 'zahl', inNum(last.zahl ?? 0.95)) : ''),
    v => {
      const o = { id: t?.id || uid(), med, from: v.from };
      for (const k of ['arbeit', 'abwasser', 'grund', 'abschlag', 'brennwert', 'zahl']) {
        if (v[k] === undefined) continue;
        o[k] = v[k].trim() ? Core.num(v[k]) : 0;
        if (!(o[k] >= 0)) return 'Bitte nur Zahlen eingeben.';
      }
      if (med === 'gas' && !(o.brennwert > 0 && o.zahl > 0)) return 'Brennwert und Zustandszahl müssen größer als 0 sein.';
      if (list.some(x => x.id !== t?.id && x.from === v.from)) return 'Ab diesem Tag gibt es schon einen Tarif.';
      upsert('tariffs', o);
    },
    t && (() => upsert('tariffs', { ...t, deleted: true })));
}

function editContract(med) {
  const c = contract(med);
  formDlg(`Abrechnung ${MED[med].name}`,
    `<label>Das Abrechnungsjahr beginnt im<select name="startMonth">${MONTHS.map((m, i) => `<option value="${i + 1}" ${c.startMonth === i + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
    <label>Abschläge pro Jahr<select name="count">${[12, 11, 10, 6, 4].map(n => `<option ${c.count === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <div class="small muted" style="margin-top:8px">Fällig wird je ein Abschlag zum Monatsersten, ab dem ersten Monat des Abrechnungsjahres. Bei 4 oder 6 den Monatsbetrag entsprechend höher eintragen.</div>`,
    v => upsert('prefs', { id: 'contract-' + med, startMonth: +v.startMonth, count: +v.count }));
}

function editYear(med, y) {
  formDlg(y ? 'Jahresverbrauch ändern' : 'Jahresverbrauch nachtragen',
    field('Jahr', 'year', y?.year || new Date().getFullYear() - 1, 'inputmode="numeric"') + field(`Verbrauch (${MED[med].unit})`, 'value', inNum(y?.value)),
    v => {
      const year = +v.year, value = Core.num(v.value);
      if (!(year >= 1990 && year <= 2100)) return 'Bitte ein gültiges Jahr eingeben.';
      if (!(value >= 0)) return 'Bitte den Verbrauch eingeben.';
      if (y && y.year !== year) upsert('years', { ...y, deleted: true });
      upsert('years', { id: `${med}-${year}`, med, year, value, deleted: false });
    },
    y && (() => upsert('years', { ...y, deleted: true })));
}

// ───────────────────────── Diagramm ─────────────────────────
// Monatsbalken: gewähltes Jahr (blau) gegen Vorjahr (grau).
function chartHtml(cur, prev, year, unit, W) {
  const max = Math.max(0, ...[...cur, ...prev].map(x => x?.amount || 0));
  if (!max) return '<div class="empty">Noch keine Monatswerte für diese beiden Jahre.</div>';
  const step = [1, 2, 5, 10].map(f => f * 10 ** Math.floor(Math.log10(max / 3))).find(s => s * 3 >= max) || max;
  const top = Math.ceil(max / step) * step, H = 240, L = 40, B = 20, slot = (W - L) / 12, bw = Math.max(3, Math.min(14, slot / 2 - 2));
  const y = v => (H - B) - v / top * (H - B - 8);
  const bar = (x, v, cls) => { if (!v) return ''; const h = Math.max(1, H - B - y(v)), r = Math.min(4, h, bw / 2);
    return `<path class="${cls}" d="M${x},${H - B}v${-(h - r)}q0,${-r} ${r},${-r}h${bw - 2 * r}q${r},0 ${r},${r}v${h - r}z"/>`; };
  const val = x => x ? `${n1(x.amount)} ${unit}${x.partial ? ' (Teilmonat)' : ''}` : 'keine Daten';
  let s = '';
  for (let v = 0; v <= top + step / 2; v += step) s += `<line class="grid" x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${n1(v)}</text>`;
  MONTHS.forEach((m, i) => {
    const x = L + i * slot, mid = x + slot / 2;
    s += `<g tabindex="0" data-tip="${esc(`${m}|${year}: ${val(cur[i])}|${year - 1}: ${val(prev[i])}`)}" data-x="${mid / W * 100}"><rect class="hit" x="${x}" y="0" width="${slot}" height="${H - B}" rx="6"/>${bar(mid - bw - 1, prev[i]?.amount, 'prv')}${bar(mid + 1, cur[i]?.amount, 'cur')}<text x="${mid}" y="${H - 5}" text-anchor="middle">${W < 500 ? m[0] : m}</text></g>`;
  });
  return `<div class="legend"><span><i style="background:var(--prev)"></i>${year - 1}</span><span><i style="background:var(--strom)"></i>${year}</span></div>
    <div class="chart"><svg width="${W}" height="${H}" role="img" aria-label="Monatswerte ${year} und ${year - 1} in ${unit}">${s}</svg><div class="tip" hidden></div></div>
    <details><summary>Als Tabelle</summary><table><tr><th>Monat</th><th>${year - 1}</th><th>${year}</th></tr>${MONTHS.map((m, i) => `<tr><td>${m}</td><td>${prev[i] ? n1(prev[i].amount) : '–'}</td><td>${cur[i] ? n1(cur[i].amount) : '–'}</td></tr>`).join('')}</table></details>`;
}
function bindChart(el) {
  $$('.chart', el).forEach(c => {
    const tip = $('.tip', c);
    $$('g[data-tip]', c).forEach(g => {
      g.onpointerenter = g.onfocus = g.onclick = () => {
        tip.innerHTML = g.dataset.tip.split('|').map(esc).join('<br>'); tip.hidden = false;
        tip.style.left = Math.min(80, Math.max(20, +g.dataset.x)) + '%';
      };
      g.onpointerleave = g.onblur = () => { tip.hidden = true; };
    });
  });
}

// ───────────────────────── Ansichten ─────────────────────────
let view = 'home';
const yearSel = {};
const ICON = {};
$$('#nav button').forEach(b => { ICON[b.dataset.view] = $('svg', b).innerHTML; });
const icon = k => `<svg class="ic ${k}" viewBox="0 0 24 24">${ICON[k]}</svg>`;
// Diagramme werden erst gezeichnet, wenn ihre Breite feststeht.
const charts = [];
const slot = draw => `<div class="chartslot" data-chart="${charts.push(draw) - 1}"></div>`;
function drawCharts() {
  $$('.chartslot').forEach(el => { el.innerHTML = charts[el.dataset.chart](Math.max(260, el.clientWidth)); });
  bindChart($('#main'));
}
const titleBar = (t, right = '', k = '') => `<div class="title"><h2>${k ? icon(k) : ''}${esc(t)}</h2><div class="row">${right}</div></div>`;
const stat = (label, value, note = '') => `<div class="card stat"><span>${label}</span><b class="big">${value}</b><span>${note}</span></div>`;
const tile = (label, value) => `<div class="stat"><span>${label}</span><b class="big">${value}</b></div>`;
const change = (now, prev, moreIsGood = false) => {
  if (!prev) return '';
  const p = (now - prev) / prev * 100;
  return `<span class="${Math.abs(p) <= 0.5 ? 'flat' : (p > 0) === moreIsGood ? 'good' : 'bad'}">${p > 0 ? '▲ +' : p < 0 ? '▼ −' : ''}${n1(Math.abs(p))} %</span>`;
};
const balance = (diff, forecast) => Math.abs(diff) < 0.5 ? '<span class="flat">Kosten und Abschläge gleichen sich aus.</span>'
  : diff > 0 ? `<span class="bad">▲ ${forecast ? 'Voraussichtliche Nachzahlung' : 'Abschläge liegen zurück um'}: ${money(diff)}</span>`
    : `<span class="good">▼ ${forecast ? 'Voraussichtliches Guthaben' : 'Abschläge liegen voraus um'}: ${money(-diff)}</span>`;
const BASIS = { avg: 'Restliche Tage mit dem bisherigen Tagesschnitt geschätzt. Bei Gas schwankt das stark mit der Jahreszeit.', lastYear: 'Restliche Tage nach dem Verlauf des Vorjahres geschätzt.', measured: 'Das ganze Abrechnungsjahr ist abgelesen.' };
const statusOf = med => Core.status(med, readingsOf(med), tariffsOf(med), contract(med), today());

function summary(med, s) {
  const u = MED[med].unit, has = tariffsOf(med).length;
  if (!s.asOf) return `<div class="card empty">Für eine Auswertung braucht es zwei Zählerstände, davon einen im laufenden Abrechnungsjahr.</div>`;
  const c = Core.compare(Core.segments(readingsOf(med)), s.asOf);
  const diff = s.forecastCosts - s.yearPaid;
  return `<div class="g3">${stat('Verbrauch', `${n1(s.amount, 0)} ${u}`, c ? `${change(c.now, c.prev)} zum Vorjahr` : `bis ${fmtDate(s.asOf)}`)}
    ${stat('Kosten bisher', has ? money(s.costs) : '–', has ? `Abschläge ${money(s.paid)}` : 'Tarif fehlt')}
    ${stat('Prognose', has ? money(s.forecastCosts) : '–', !has ? '' : Math.abs(diff) < 0.5 ? 'ausgeglichen' : diff > 0 ? `<span class="bad">${money(diff)} Nachzahlung</span>` : `<span class="good">${money(-diff)} Guthaben</span>`)}</div>
    <div class="small muted">${s.closed ? 'Für das neue Abrechnungsjahr fehlt noch eine Ablesung. Hier steht das vorige. ' : ''}Ablesungen vom ${fmtDate(s.from)} bis ${fmtDate(s.asOf)}, im Schnitt ${n1(s.avg, 2)} ${u} je Tag. Prognose bis ${fmtDate(Core.toIso(Core.toDay(s.period.to) - 1))}: ${n1(s.forecastAmount, 0)} ${u}. ${BASIS[s.basis]}</div>`;
}

function compareHtml(med, s) {
  const u = MED[med].unit, segs = Core.segments(readingsOf(med));
  const c = s.asOf && Core.compare(segs, s.asOf);
  if (c) return `<div class="g3">${tile(`${fmtDate(c.from)} bis ${fmtDate(c.asOf)}`, `${n1(c.now)} ${u}`)}${tile('Vorjahr, gleiche Zeit', `${n1(c.prev)} ${u}`)}${tile('Veränderung', change(c.now, c.prev))}</div>`;
  const last = +(s.asOf || today()).slice(0, 4) - 1, y = act('years').find(x => x.med === med && x.year === last);
  if (y && s.forecastAmount != null) return `<div class="g3">${tile('Prognose Abrechnungsjahr', `${n1(s.forecastAmount, 0)} ${u}`)}${tile(`Jahr ${last}`, `${n1(y.value)} ${u}`)}${tile('Veränderung', change(s.forecastAmount, y.value))}</div>`;
  return `<div class="small muted">Für einen Vergleich fehlen Werte aus ${last}. Trage alte Zählerstände ein oder unten den Jahresverbrauch aus der Rechnung nach.</div>`;
}

function renderMedium(el, med) {
  const M = MED[med], s = statusOf(med), rs = readingsOf(med), ts = tariffsOf(med), c = contract(med);
  const segs = Core.segments(rs), year = yearSel[med] || new Date().getFullYear();
  const years = act('years').filter(y => y.med === med).sort((a, b) => b.year - a.year);
  const firstDiff = rs.map((r, i) => { const p = rs[i + 1]; return p ? r.value - (p.neu ?? p.value) : null; });
  el.innerHTML = titleBar(M.name, '<button class="btn primary" id="addr">+ Zählerstand erfassen</button>', med) + summary(med, s) +
    `<div class="cols"><div class="stack">
    <div class="card"><div class="head"><h2>Monatsverbrauch in ${M.unit}</h2><div class="seg"><button data-y="-1" aria-label="Jahr zurück">‹</button><button class="on">${year}</button><button data-y="1" aria-label="Jahr vor">›</button></div></div>${slot(W => chartHtml(Core.monthly(segs, year), Core.monthly(segs, year - 1), year, M.unit, W))}</div>
    <div class="card"><h2>Vergleich mit dem Vorjahr</h2>${compareHtml(med, s)}</div></div><div class="stack">
    <div class="card"><div class="head"><h2>Zählerstände</h2><button class="link" id="swap">Zählerwechsel</button></div>${rs.length ? `<ul class="list">${rs.slice(0, yearSel[med + 'all'] ? 1e9 : 6).map((r, i) => `<li class="item" data-r="${esc(r.id)}" tabindex="0" role="button"><div class="grow"><div class="t">${n1(r.value, 3)} ${M.unit}</div><div class="s">${fmtDate(r.date)}${r.neu != null ? ` · neuer Zähler ab ${n1(r.neu, 3)}` : ''}</div></div><span class="a muted">${firstDiff[i] == null ? '' : '+' + n1(firstDiff[i], 3)}</span></li>`).join('')}</ul>${rs.length > 6 && !yearSel[med + 'all'] ? '<button class="link" id="allr">Alle anzeigen</button>' : ''}` : '<div class="empty">Noch keine Ablesung. Am besten beginnst du mit dem Stand vom Start des Abrechnungsjahres (steht auf der letzten Rechnung).</div>'}</div>
    <div class="card"><div class="row spread"><h2>Tarif und Abschlag</h2><button class="btn sm" id="addt">+ Tarif</button></div>
      ${ts.length ? `<ul class="list">${[...ts].reverse().map(t => `<li class="item" data-t="${esc(t.id)}" tabindex="0" role="button"><div class="grow"><div class="t">ab ${fmtDate(t.from)}</div><div class="s">${med === 'wasser' ? `${money(t.arbeit)} + ${money(t.abwasser || 0)} Abwasser je m³` : `${n1(t.arbeit, 3)} ct je kWh`} · ${money(t.grund || 0)} fest im Jahr</div></div><span class="a">${money(t.abschlag || 0)}</span></li>`).join('')}</ul>` : '<div class="empty">Noch kein Tarif hinterlegt.</div>'}
      <div class="row spread" style="margin-top:8px"><span class="small muted">Abrechnung ab ${MONTHS[c.startMonth - 1]}, ${c.count} Abschläge</span><button class="link" id="contract">Ändern</button></div></div>
    <div class="card"><div class="row spread"><h2>Frühere Jahresverbräuche</h2><button class="btn sm" id="addy">Nachtragen</button></div>
      ${years.length ? `<ul class="list">${years.map(y => `<li class="item" data-yr="${esc(y.id)}" tabindex="0" role="button"><div class="grow t">${y.year}</div><span class="a">${n1(y.value)} ${M.unit}</span></li>`).join('')}</ul>` : '<div class="small muted">Nur nötig, wenn du keine alten Zählerstände hast.</div>'}</div></div></div>`;
  $('#addr', el).onclick = () => enterAll(med);
  $('#addt', el).onclick = () => editTariff(med);
  $('#swap', el).onclick = () => editReading(med);
  $('#addy', el).onclick = () => editYear(med);
  $('#contract', el).onclick = () => editContract(med);
  const all = $('#allr', el); if (all) all.onclick = () => { yearSel[med + 'all'] = true; render(); };
  $$('[data-y]', el).forEach(b => b.onclick = () => { yearSel[med] = year + +b.dataset.y; render(); });
  onItems(el, 'r', id => editReading(med, rs.find(r => r.id === id)));
  onItems(el, 't', id => editTariff(med, ts.find(t => t.id === id)));
  onItems(el, 'yr', id => editYear(med, years.find(y => y.id === id)));
  bindChart(el);
}
function onItems(el, key, fn) {
  $$(`[data-${key}]`, el).forEach(li => { li.onclick = () => fn(li.getAttribute('data-' + key)); li.onkeydown = e => { if (e.key === 'Enter') li.click(); }; });
}

// ───── Solar ─────
const solarDays = () => act('solar').sort((a, b) => b.date.localeCompare(a.date));
function solarMonthly(days, year) {
  return MONTHS.map((_, m) => {
    const p = `${year}-${pad(m + 1)}-`, d = days.filter(x => x.date.startsWith(p));
    return d.length ? { amount: d.reduce((s, x) => s + x.pv, 0), partial: d.length < new Date(year, m + 1, 0).getDate() } : null;
  });
}
function solarTotals(days) {
  const latest = days[0]?.date || today(), year = latest.slice(0, 4), cur = days.filter(d => d.date.startsWith(year)), pv = cur.reduce((s, d) => s + d.pv, 0);
  // Vorjahr nur bis zum gleichen Kalendertag.
  const until = Core.addYears(latest, -1), prv = days.filter(d => d.date.startsWith(String(year - 1)) && d.date <= until).reduce((s, d) => s + d.pv, 0);
  return { year, cur, pv, prv, save: Core.savings(cur, tariffsOf('strom'), solarShare()) };
}
function solarSummary(t) {
  return `<div class="g3">${tile(`Ertrag ${t.year}`, `${n1(t.pv)} kWh`)}${tile('Geschätzte Ersparnis', tariffsOf('strom').length ? money(t.save) : 'Stromtarif fehlt')}${tile('Zum Vorjahr, gleiche Zeit', t.prv ? change(t.pv, t.prv, true) : '–')}</div>`;
}
function renderSolar(el) {
  const days = solarDays(), t = solarTotals(days), year = yearSel.solar || +t.year;
  const feed = t.cur.reduce((s, d) => s + (d.feed || 0), 0), measured = t.cur.filter(d => d.feed != null).length;
  el.innerHTML = titleBar('Solar', '<label class="btn primary filebtn">CSV importieren<input type="file" id="csvin" multiple accept=".csv,text/csv,text/comma-separated-values,text/plain" hidden></label>', 'solar') +
    `<div class="card"><h2>Balkonkraftwerk</h2>${days.length ? solarSummary(t) + `<div class="small muted" style="margin-top:8px">Letzter Tag: ${fmtDate(days[0].date)}. ${measured ? `Ins Netz eingespeist ${t.year}: ${n1(feed)} kWh.` : ''} Die Ersparnis ist der selbst genutzte Ertrag mal Arbeitspreis Strom${measured < t.cur.length ? `, ohne Einspeisewert mit ${n1(solarShare() * 100, 0)} % Eigenverbrauch` : ''}.</div>` : '<div class="empty">Tippe in der Anker-App auf der Startseite auf „Daten exportieren“, speichere die CSV-Datei und wähle sie hier mit „CSV importieren“ aus.</div>'}
      <div class="row spread" style="margin-top:10px"><button class="link" id="share">Eigenverbrauch: ${n1(solarShare() * 100, 0)} %</button><button class="link" id="adds">Tag von Hand eintragen</button></div></div>
    <div class="card"><div class="row spread"><h2>Ertrag je Monat in kWh</h2><div class="seg"><button data-y="-1" aria-label="Jahr zurück">‹</button><button class="on">${year}</button><button data-y="1" aria-label="Jahr vor">›</button></div></div>${slot(W => chartHtml(solarMonthly(days, year), solarMonthly(days, year - 1), year, 'kWh', W))}</div>
    ${days.length ? `<div class="card"><h2>Letzte Tage</h2><ul class="list">${days.slice(0, 14).map(d => `<li class="item" data-s="${esc(d.id)}" tabindex="0" role="button"><div class="grow"><div class="t">${fmtDate(d.date)}</div>${d.feed != null ? `<div class="s">davon eingespeist ${n1(d.feed, 2)} kWh</div>` : ''}</div><span class="a">${n1(d.pv, 2)} kWh</span></li>`).join('')}</ul></div>` : ''}`;
  $('#csvin', el).onchange = async e => { const files = [...e.target.files]; if (files.length) importCsv(await Promise.all(files.map(f => f.text()))); e.target.value = ''; };
  $('#adds', el).onclick = () => editSolar();
  $('#share', el).onclick = () => formDlg('Eigenverbrauch', '<div class="small muted">Anteil des Ertrags, den du selbst nutzt. Gilt nur für Tage ohne gemessene Einspeisung.</div>' + field('Anteil in Prozent', 'share', inNum(solarShare() * 100)),
    v => { const n = Core.num(v.share); if (!(n >= 0 && n <= 100)) return 'Bitte 0 bis 100 eingeben.'; upsert('prefs', { id: 'solar', share: n }); });
  $$('[data-y]', el).forEach(b => b.onclick = () => { yearSel.solar = year + +b.dataset.y; render(); });
  onItems(el, 's', id => editSolar(days.find(d => d.id === id)));
  bindChart(el);
}
function editSolar(d) {
  formDlg(d ? 'Tag ändern' : 'Solarertrag eintragen',
    dateField('Tag', 'date', d?.date || today()) + field('Ertrag (kWh)', 'pv', inNum(d?.pv)) + field('Davon ins Netz eingespeist (kWh, optional)', 'feed', inNum(d?.feed)),
    v => {
      const pv = Core.num(v.pv), f = v.feed.trim() ? Core.num(v.feed) : null;
      if (!(pv >= 0)) return 'Bitte den Ertrag eingeben.';
      if (f !== null && !(f >= 0 && f <= pv)) return 'Die Einspeisung muss zwischen 0 und dem Ertrag liegen.';
      if (d && d.date !== v.date) upsert('solar', { ...d, deleted: true });
      upsert('solar', { id: v.date, date: v.date, pv, feed: f, deleted: false });
    },
    d && (() => upsert('solar', { ...d, deleted: true })));
}
// Vorschau mit Spaltenwahl, weil die Anker-App je nach Modell andere Spalten liefert.
function importCsv(texts) {
  const csv = Core.joinCsv(texts.map(Core.parseCsv));
  if (!csv) return toast('Die Dateien haben unterschiedliche Spalten. Wähle sie einzeln aus.');
  const found = csv.pvCols.length > 0;
  if (csv.dateCol < 0) return toast('In der Datei wurde keine Spalte mit Datum gefunden.');
  const opts = (sel, none) => (none ? `<option value="-1">${none}</option>` : '') + csv.header.map((h, i) => `<option value="${i}" ${sel === i ? 'selected' : ''}>${esc(h || 'Spalte ' + (i + 1))}</option>`).join('');
  dlg.innerHTML = `<form><h2>Daten importieren</h2>
    <div id="prev" class="scroll"></div>
    <details ${found ? '' : 'open'}><summary>Spalten ändern</summary>
    <label>Datum<select name="date">${opts(csv.dateCol)}</select></label>
    <label>Solarertrag (mehrere Haken werden addiert)</label><div class="checks">${csv.header.map((h, i) => `<label><input type="checkbox" name="pv" value="${i}" ${csv.pvCols.includes(i) ? 'checked' : ''}>${esc(h || 'Spalte ' + (i + 1))}</label>`).join('')}</div>
    <label>Einspeisung ins Netz<select name="feed">${opts(csv.feedCol, 'Nicht vorhanden')}</select></label></details>
    <div class="small muted" style="margin-top:8px">Prüfe die Vorschau: Die Werte müssen Tageswerte in kWh sein. Tage, die schon da sind, werden ersetzt.</div>
    <div class="actions"><button type="button" class="btn" data-x>Abbrechen</button><button class="btn primary" id="doimport">Importieren</button></div></form>`;
  const form = $('form', dlg);
  const rows = () => { const f = new FormData(form); return Core.solarRows(csv, { dateCol: +f.get('date'), pvCols: f.getAll('pv').map(Number), feedCol: +f.get('feed') }); };
  const preview = () => {
    const r = rows();
    $('#prev', dlg).innerHTML = r.length ? `<div class="small"><b>${r.length} ${r.length === 1 ? 'Tag' : 'Tage'}</b> von ${fmtDate(r[0].date)} bis ${fmtDate(r[r.length - 1].date)}, zusammen ${n1(r.reduce((s, d) => s + d.pv, 0))} kWh</div><table><tr><th>Tag</th><th>Ertrag</th><th>Einspeisung</th></tr>${r.slice(0, 4).map(d => `<tr><td>${fmtDate(d.date)}</td><td>${n1(d.pv, 3)}</td><td>${d.feed == null ? '–' : n1(d.feed, 3)}</td></tr>`).join('')}</table>` : '<div class="err">Keine Werte erkannt. Wähle die passenden Spalten.</div>';
    $('#doimport', dlg).disabled = !r.length;
  };
  form.onchange = preview;
  form.onsubmit = e => {
    e.preventDefault();
    const r = rows(); for (const d of r) Core.put(db, 'solar', { id: d.date, ...d, deleted: false });
    touch(); dlg.close(); render(); toast(r.length === 1 ? '1 Tag importiert.' : `${r.length} Tage importiert.`);
  };
  $('[data-x]', dlg).onclick = () => dlg.close();
  preview(); dlg.showModal();
}

// ───── Übersicht ─────
// Kosten und Abschläge aller Sparten mit Tarif, aufsummiert über ein Kalenderjahr.
function yearTotals(meds, year) {
  const list = meds.map(med => Core.yearSeries(med, readingsOf(med), tariffsOf(med), contract(med), year)).filter(y => y.asOf);
  if (!list.length) return null;
  const months = Math.max(...list.map(y => y.months));
  // Eine Sparte, die früher endet, bleibt auf ihrem letzten Stand stehen.
  const at = (y, m) => y.costs[Math.min(m, y.months - 1)];
  return {
    costs: Array.from({ length: months }, (_, m) => list.reduce((s, y) => s + at(y, m), 0)),
    paid: Array.from({ length: 12 }, (_, m) => list.reduce((s, y) => s + y.paid[m], 0)),
    forecast: list.every(y => y.forecast != null) ? list.reduce((s, y) => s + y.forecast, 0) : null
  };
}
function costChart(t, year, W) {
  const H = 230, L = 58, R = 6, T = 8, B = 22, max = Math.max(1, ...t.costs, ...t.paid, t.forecast || 0);
  const step = [1, 2, 2.5, 5, 10].map(f => f * 10 ** Math.floor(Math.log10(max / 4))).find(s => s * 4 >= max), top = step * 4;
  const X = i => L + i / 12 * (W - L - R), Y = v => T + (1 - v / top) * (H - T - B);
  const path = a => [0, ...a].map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('');
  const n = t.costs.length, last = t.costs[n - 1];
  let s = '';
  for (let i = 0; i <= 4; i++) s += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(i * step)}" y2="${Y(i * step)}"/><text x="${L - 8}" y="${Y(i * step) + 4}" text-anchor="end">${n1(i * step, 0)} €</text>`;
  s += `<path class="area" d="${path(t.costs)}L${X(n)},${Y(0)}Z"/><path class="paid" d="${path(t.paid)}"/><path class="cost" d="${path(t.costs)}"/>`;
  if (t.forecast != null && n < 12) s += `<path class="fc" d="M${X(n)},${Y(last)}L${X(12)},${Y(t.forecast)}"/>`;
  s += `<circle class="dot" cx="${X(n)}" cy="${Y(last)}" r="4"/>`;
  MONTHS.forEach((m, i) => {
    const tip = `${m} ${year}|Kosten: ${i < n ? money(t.costs[i]) : 'noch offen'}|Abschläge: ${money(t.paid[i])}`;
    s += `<g tabindex="0" data-tip="${esc(tip)}" data-x="${X(i + .5) / W * 100}"><rect class="hit" x="${X(i)}" y="${T}" width="${(W - L - R) / 12}" height="${H - T - B}"/><text x="${X(i + .5)}" y="${H - 5}" text-anchor="middle">${W < 500 ? m[0] : m}</text></g>`;
  });
  return `<div class="legend"><span><i style="background:var(--strom)"></i>Kosten</span><span><i style="background:var(--muted)"></i>Abschläge</span>${t.forecast != null ? `<span><i style="background:var(--gas)"></i>Prognose ${money(t.forecast)}</span>` : ''}</div>
    <div class="chart"><svg width="${W}" height="${H}" role="img" aria-label="Kosten und Abschläge ${year}">${s}</svg><div class="tip" hidden></div></div>`;
}
const signed = v => (v > 0.5 ? '+' : v < -0.5 ? '−' : '') + money(Math.abs(v));

function renderHome(el) {
  const connected = localStorage.getItem(LS.connected) === '1';
  const stats = Object.fromEntries(Object.keys(MED).map(med => [med, statusOf(med)]));
  const full = Object.keys(MED).filter(med => stats[med].asOf && tariffsOf(med).length);
  const sum = k => full.reduce((a, med) => a + stats[med][k], 0);
  let h = connected ? '' : '<div class="card notice"><span>Deine Daten liegen bisher nur auf diesem Gerät. Verbinde Google Drive, damit Handy und Laptop zusammenpassen.</span><button class="btn" data-go="settings">Einrichten</button></div>';

  if (full.length) {
    const balance = sum('paid') - sum('costs'), end = sum('forecastCosts') - sum('yearPaid');
    h += `<div class="card banner"><div><b>Jahresbilanz: ${money(sum('costs'))}</b> verbraucht, <b>${money(sum('paid'))}</b> Abschlag gezahlt<span class="sub">Prognose: ${Math.abs(end) < 0.5 ? 'ausgeglichen' : `${money(Math.abs(end))} ${end > 0 ? 'Nachzahlung' : 'Guthaben'}`}${full.length < 3 ? ` (nur ${full.map(m => MED[m].name).join(' und ')})` : ''}</span></div>
      <span class="pill ${balance < -0.5 ? 'neg' : ''}">${signed(balance)} ${balance < -0.5 ? 'Fehlbetrag' : 'Guthaben'}</span></div>`;
  } else h += '<div class="card banner"><span>Trage Zählerstände ein und hinterlege bei Strom, Gas und Wasser deine Tarife, dann erscheint hier die Bilanz.</span></div>';

  const days = solarDays(), sol = solarTotals(days), e = Core.energy(days, Core.segments(readingsOf('strom')), sol.year, solarShare());
  const kwh = v => v == null ? '–' : `${n1(v, 0)} kWh`;
  const flow = `<div class="card flow"><h3>Energiefluss und Solar<small>${sol.year}</small></h3>${days.length ? `<div class="fl">
      <div class="node">${icon('solar')}<span>Erzeugung</span><b>${kwh(e.pv)}</b></div><em>→</em>
      <div class="node">${icon('home')}<span>Eigenverbrauch</span><b>${kwh(e.self)}</b></div>
      <svg class="fork" viewBox="0 0 40 90"><path d="M2 45h10q8 0 8-8V22q0-8 8-8h8m-5-5l5 5-5 5" stroke="var(--good)"/><path d="M2 45h10q8 0 8 8v15q0 8 8 8h8m-5-5l5 5-5 5" stroke="var(--gas)"/></svg>
      <div class="outs"><div><span>Einspeisung</span><b>${kwh(e.feed)}</b></div><div><span>Netzbezug</span><b>${kwh(e.grid)}</b></div></div></div>
      <div class="foot">Autarkie-Quote: <b>${e.autarky == null ? '– (Stromzähler fehlt)' : n1(e.autarky * 100, 0) + ' %'}</b>${e.estimated ? '<span class="muted"> · Eigenverbrauch teils geschätzt</span>' : ''}</div>`
    : '<div class="empty">Importiere unter „Solar“ die CSV-Datei aus der Anker-App.</div>'}</div>`;

  const tiles = Object.entries(MED).map(([med, M]) => {
    const s = stats[med], ready = s.asOf && tariffsOf(med).length, d = ready ? s.paid - s.costs : 0;
    const line = s.asOf ? `${n1(s.amount, 0)} ${M.unit}${ready ? ' · ' + money(s.costs) : ''}` : 'noch keine Werte';
    const note = !ready ? `<span class="muted">${tariffsOf(med).length ? 'Zählerstand fehlt' : 'Tarif fehlt'}</span>` : d < -0.5 ? `<span class="bad">${money(-d)} Fehlbetrag</span>` : `<span class="good">${signed(d)} Guthaben</span>`;
    return `<div class="card tile" data-go="${med}" tabindex="0" role="button">${icon(med)}<b>${M.name}</b><p>${line}</p><p>${note}</p><button class="btn" data-enter="${med}" aria-label="Zählerstand ${M.name} erfassen">+<span> Zählerstand</span></button></div>`;
  }).join('') + `<div class="card tile" data-go="solar" tabindex="0" role="button">${icon('solar')}<b>Solar</b><p>${days.length ? `${kwh(sol.pv)}${tariffsOf('strom').length ? ' · ' + money(sol.save) + ' gespart' : ''}` : 'noch keine Werte'}</p><p>${sol.prv ? `${change(sol.pv, sol.prv, true)} zum Vorjahr` : ''}</p></div>`;
  h += `<div class="top3">${flow}<div class="tiles">${tiles}</div></div>`;

  // Kurve für das Jahr der jüngsten Ablesung
  const newest = Object.keys(MED).flatMap(med => readingsOf(med).map(r => r.date)).sort().pop();
  const year = +(newest || today()).slice(0, 4), totals = yearTotals(Object.keys(MED).filter(m => tariffsOf(m).length), year);
  const prices = Object.entries(MED).map(([med, M]) => {
    const t = Core.tariffAt(tariffsOf(med), today());
    const price = !t ? 'noch kein Tarif' : `${med === 'wasser' ? money(t.arbeit + (t.abwasser || 0)) + '/m³' : n1(t.arbeit, 2) + ' ct/kWh'}, Abschlag ${money(t.abschlag || 0)}`;
    return `<li class="item" data-go="${med}" tabindex="0" role="button">${icon(med)}<div class="grow"><div class="t">${M.name}</div><div class="s">${price}</div></div></li>`;
  }).join('');
  h += `<div class="cols"><div class="card"><h3>Kosten und Abschläge ${year}</h3>${totals ? slot(W => costChart(totals, year, W)) : '<div class="empty">Die Kurve erscheint mit Zählerständen und Tarif.</div>'}</div>
    <div class="card tariffs"><h3>Tarife und Abschläge</h3><ul class="list">${prices}</ul></div></div>`;
  el.innerHTML = h;
  onItems(el, 'go', go);
  $$('[data-enter]', el).forEach(b => { b.onclick = ev => { ev.stopPropagation(); enterAll(b.dataset.enter); }; b.onkeydown = ev => ev.stopPropagation(); });
}

// ───── Einstellungen ─────
function renderSettings(el) {
  const cid = localStorage.getItem(LS.cid) || '', connected = localStorage.getItem(LS.connected) === '1', last = localStorage.getItem(LS.lastSync);
  el.innerHTML = titleBar('Einstellungen') + `<div class="card"><h2>Abgleich mit Google Drive</h2>
    <div class="small muted">Die Datei „${FILE_NAME}“ liegt im eigenen Drive-Ordner „${FOLDER_NAME}“. Die Client-ID ist dieselbe wie im Haushaltsbuch.</div>
    <label>Client-ID<input id="cid" placeholder="123456-abc.apps.googleusercontent.com" value="${esc(cid)}"></label>
    <div class="actions" style="justify-content:flex-start"><button class="btn primary" id="connect">${connected ? 'Jetzt abgleichen' : 'Mit Google verbinden'}</button>${connected ? '<button class="btn danger" id="disconnect">Trennen</button>' : ''}</div>
    <div class="small muted" style="margin-top:8px">${last ? 'Letzter Abgleich: ' + new Date(+last).toLocaleString('de-DE') : 'Noch nicht abgeglichen.'}</div><div class="small err">${esc(lastError)}</div></div>
    <div class="card"><h2>Darstellung</h2><label style="margin-top:0">Design<select id="theme">${[['', 'Wie Gerät'], ['light', 'Hell'], ['dark', 'Dunkel']].map(([k, v]) => `<option value="${k}" ${(localStorage.getItem(LS.theme) || '') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
    <div class="card"><h2>Sicherung</h2><div class="small muted">Die Sicherung enthält alle Daten. Beim Laden wird sie mit den vorhandenen Daten zusammengeführt.</div>
    <div class="actions" style="justify-content:flex-start"><button class="btn" id="jsonout">Sicherung speichern</button><label class="btn filebtn">Sicherung laden<input type="file" id="jsonin" accept=".json,application/json" hidden></label></div></div>`;
  $('#connect', el).onclick = () => {
    const v = $('#cid', el).value.trim();
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(v)) return toast('Die Client-ID endet auf .apps.googleusercontent.com.');
    if (v !== cid) token = null;
    localStorage.setItem(LS.cid, v); sync(true);
  };
  const dc = $('#disconnect', el); if (dc) dc.onclick = () => { localStorage.removeItem(LS.connected); token = null; setStatus(); render(); toast('Getrennt. Deine Daten bleiben auf diesem Gerät.'); };
  $('#theme', el).onchange = e => { if (e.target.value) localStorage.setItem(LS.theme, e.target.value); else localStorage.removeItem(LS.theme); applyTheme(); };
  $('#jsonout', el).onclick = () => download(`Verbrauch-Sicherung-${today()}.json`, payload(), 'application/json');
  $('#jsonin', el).onchange = async e => {
    let p; try { p = JSON.parse(await e.target.files[0].text()); } catch { return toast('Das ist keine gültige Sicherung.'); }
    if (p?.app !== 'verbrauch') return toast('Das ist keine Sicherung dieser App.');
    db = Core.mergeDb(db, fill(p)).db; touch(); render(); toast('Sicherung geladen.');
  };
}

// ───────────────────────── Rendern und Navigation ─────────────────────────
const VIEWS = { home: renderHome, strom: el => renderMedium(el, 'strom'), gas: el => renderMedium(el, 'gas'), wasser: el => renderMedium(el, 'wasser'), solar: renderSolar, settings: renderSettings };
function render() {
  charts.length = 0;
  VIEWS[view]($('#main'));
  drawCharts();
  $$('#nav button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
}
function go(v) { view = v; render(); window.scrollTo(0, 0); }
$$('#nav button').forEach(b => b.onclick = () => go(b.dataset.view));
$('#gear').onclick = () => go('settings');
$('#fab').onclick = () => enterAll(MED[view] ? view : 'strom');
let lastWidth = innerWidth, resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (innerWidth !== lastWidth) { lastWidth = innerWidth; drawCharts(); } }, 150); });

// ───────────────────────── Google Drive Sync ─────────────────────────
let token = null, tokenExp = 0, tokenClient = null, syncing = false, pendingSync = false, syncTimer = null, status = 'off', lastError = '', lastBeat = 0;
const gisReady = () => !!(window.google && google.accounts && google.accounts.oauth2);
function getToken() {
  return new Promise((resolve, reject) => {
    if (token && Date.now() < tokenExp - 60000) return resolve(token);
    if (!gisReady()) return reject(Object.assign(new Error('Google-Anmeldung nicht erreichbar (offline?).'), { soft: true }));
    const cid = localStorage.getItem(LS.cid);
    if (!cid) return reject(new Error('Keine Client-ID hinterlegt.'));
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: cid, scope: 'https://www.googleapis.com/auth/drive.file',
      callback: r => {
        if (r.error) return reject(Object.assign(new Error(r.error_description || r.error), { needLogin: true }));
        token = r.access_token; tokenExp = Date.now() + (r.expires_in || 3600) * 1000;
        localStorage.setItem(LS.connected, '1'); resolve(token);
      },
      error_callback: er => reject(Object.assign(new Error(er.type === 'popup_closed' ? 'Anmeldung abgebrochen.' : 'Anmeldefenster konnte nicht geöffnet werden.'), { needLogin: true }))
    });
    tokenClient.requestAccessToken({ prompt: '' });
  });
}
async function gfetch(url, opts = {}) {
  const t = await getToken();
  const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + t } });
  if (r.status === 401) token = null;
  if (!r.ok) { const txt = await r.text().catch(() => ''); throw Object.assign(new Error(`Drive-Fehler ${r.status}: ${txt.slice(0, 160)}`), { status: r.status }); }
  return r;
}
const API = 'https://www.googleapis.com/drive/v3/files', UP = 'https://www.googleapis.com/upload/drive/v3/files';
const query = async (q, extra = '') => (await (await gfetch(`${API}?q=${encodeURIComponent(q)}&fields=files(id)${extra}`)).json()).files?.[0]?.id || null;
const findFile = () => query(`name='${FILE_NAME}' and trashed=false`, '&orderBy=modifiedTime%20desc&spaces=drive');
const payload = () => JSON.stringify({ app: 'verbrauch', version: 1, savedAt: new Date().toISOString(), ...db });
async function getFolder() {
  const found = await query(`name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  if (found) return found;
  const r = await gfetch(API + '?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }) });
  return (await r.json()).id;
}
async function createFile() {
  const b = 'verbrauch' + uid(), meta = { name: FILE_NAME, mimeType: 'application/json', parents: [await getFolder()] };
  const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${payload()}\r\n--${b}--`;
  const r = await gfetch(UP + '?uploadType=multipart&fields=id', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body });
  return (await r.json()).id;
}
const uploadFile = id => gfetch(`${UP}/${id}?uploadType=media`, { method: 'PATCH', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: payload() });
const downloadFile = async id => fill(await (await gfetch(`${API}/${id}?alt=media`)).json());

async function sync(interactive = false) {
  if (!localStorage.getItem(LS.cid)) { if (interactive) toast('Bitte zuerst die Client-ID eintragen.'); return setStatus(); }
  if (!interactive && localStorage.getItem(LS.connected) !== '1') return setStatus();
  if (!navigator.onLine) return setStatus('offline');
  if (syncing) { pendingSync = true; return; }
  syncing = true; lastError = ''; setStatus('syncing');
  let changed = false;
  try {
    await getToken();
    let fid = localStorage.getItem(LS.fileId) || await findFile(), remote = null;
    if (fid) {
      try { remote = await downloadFile(fid); }
      catch (e) { if (e.status !== 404) throw e; localStorage.removeItem(LS.fileId); fid = await findFile(); remote = fid ? await downloadFile(fid) : null; }
    }
    const myRev = rev; let upload = !localStorage.getItem(LS.lastSync);
    if (remote) { const m = Core.mergeDb(db, remote); db = m.db; saveLocal(); changed = m.localChanged; upload = upload || m.remoteChanged; }
    if (!remote) fid = await createFile(); else if (upload) await uploadFile(fid);
    localStorage.setItem(LS.fileId, fid);
    if (rev === myRev) localStorage.removeItem(LS.dirty);
    localStorage.setItem(LS.lastSync, String(Date.now())); lastBeat = Date.now();
    syncing = false; setStatus('ok');
  } catch (e) {
    syncing = false;
    if (e.needLogin || e.status === 401) setStatus('need', e.message);
    else if (e.soft || !navigator.onLine || e instanceof TypeError) setStatus('offline', e.soft ? e.message : undefined);
    else setStatus('err', e.message);
  }
  // Nur neu zeichnen, wenn sich etwas geändert hat und niemand gerade tippt.
  if ((changed || view === 'settings') && !dlg.open && document.activeElement?.id !== 'cid') render();
  if (pendingSync) { pendingSync = false; syncSoon(); }
}
function syncSoon(ms = 1500) { clearTimeout(syncTimer); syncTimer = setTimeout(() => sync(false), ms); }
function setStatus(s, msg) {
  if (s) status = s;
  if (msg !== undefined) lastError = msg;
  const connected = localStorage.getItem(LS.connected) === '1', hasCid = !!localStorage.getItem(LS.cid), dirty = !!localStorage.getItem(LS.dirty);
  let txt, cls = '';
  if (!hasCid) txt = 'Nur auf diesem Gerät';
  else if (!connected && status !== 'syncing') { txt = 'Nicht verbunden'; cls = 'warn'; }
  else if (status === 'syncing') txt = 'Gleiche ab …';
  else if (status === 'idle') { txt = dirty ? 'Änderungen warten' : 'Mit Drive verbunden'; if (dirty) cls = 'warn'; }
  else if (status === 'need') { txt = 'Bitte anmelden'; cls = 'warn'; }
  else if (status === 'err') { txt = 'Abgleich fehlgeschlagen'; cls = 'err'; }
  else if (status === 'offline') { txt = dirty ? 'Offline, Änderungen warten' : 'Offline'; cls = 'warn'; }
  else if (dirty) { txt = 'Wird gesendet …'; cls = 'warn'; }
  else { txt = 'Alles abgeglichen'; cls = 'ok'; }
  const chip = $('#syncChip'); chip.innerHTML = `<span class="sd"></span>${esc(txt)}`; chip.className = 'chip ' + cls; chip.title = lastError || '';
}
$('#syncChip').onclick = () => {
  if (!localStorage.getItem(LS.cid)) return go('settings');
  if (status === 'err' && lastError) toast(lastError);
  sync(true);
};
window.gisLoaded = () => sync(false);
window.addEventListener('online', () => sync(false));
window.addEventListener('offline', () => setStatus('offline'));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - lastBeat > 30000) sync(false); });

// ───────────────────────── Start ─────────────────────────
applyTheme();
render();
setStatus(navigator.onLine ? 'idle' : 'offline');
if (gisReady()) sync(false);
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  // Kommt eine neue App-Version, einmal automatisch neu laden.
  const hadController = !!navigator.serviceWorker.controller; let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js').catch(() => { });
}
