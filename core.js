'use strict';
/* Rechen- und Abgleichlogik ohne Oberfläche. Wird im Browser und in den Tests (Node) benutzt.
 * Sammlungen: readings (Zählerstände), tariffs (Tarif und Abschlag, gültig ab),
 * solar (ein Eintrag je Tag, id = Datum), years (nachgetragene Jahresverbräuche), prefs.
 * Zeiträume sind immer [von, bis): der Endtag zählt nicht mit. */
const Core = (() => {
  const COLLS = ['readings', 'tariffs', 'solar', 'years', 'prefs'];
  const DAY = 86400000;
  const toDay = iso => Math.round(Date.parse(iso + 'T00:00:00Z') / DAY);
  const toIso = d => new Date(d * DAY).toISOString().slice(0, 10);
  const addYears = (iso, n) => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y + n, m - 1, d)).toISOString().slice(0, 10); };
  const live = l => l.filter(x => !x.deleted);

  function num(str) {
    if (typeof str === 'number') return str;
    let s = String(str ?? '').replace(/[€\s"]/g, '');
    if (!s) return NaN;
    if (s.includes(',')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }

  // Aus den Ablesungen eines Zählers werden Abschnitte mit gleichmäßigem Tagesverbrauch.
  function segments(readings) {
    const l = live(readings).sort((a, b) => a.date.localeCompare(b.date)), out = [];
    for (let i = 1; i < l.length; i++) {
      const a = l[i - 1], b = l[i], from = toDay(a.date), to = toDay(b.date);
      if (to > from) out.push({ from, to, perDay: (b.value - (a.neu ?? a.value)) / (to - from) });
    }
    return out;
  }
  function usage(segs, from, to) {
    const a = toDay(from), b = toDay(to); let amount = 0, days = 0;
    for (const s of segs) {
      const d = Math.min(b, s.to) - Math.max(a, s.from);
      if (d > 0) { amount += d * s.perDay; days += d; }
    }
    return { amount, days };
  }

  const sorted = tariffs => live(tariffs).sort((a, b) => a.from.localeCompare(b.from));
  // Vor dem ersten Tarif gilt der erste, damit ältere Ablesungen nicht kostenlos sind.
  const tariffAt = (list, iso) => list.filter(t => t.from <= iso).pop() || list[0] || null;
  const unitPrice = (med, t) => med === 'strom' ? t.arbeit / 100 : med === 'gas' ? (t.zahl || 1) * (t.brennwert || 1) * t.arbeit / 100 : t.arbeit + (t.abwasser || 0);
  function cost(med, tariffs, from, to, amount) {
    const list = sorted(tariffs), a = toDay(from), b = toDay(to);
    if (!list.length || b <= a) return 0;
    let sum = 0;
    for (let d = a; d < b; d++) {
      const t = tariffAt(list, toIso(d));
      sum += amount / (b - a) * unitPrice(med, t) + (t.grund || 0) / 365;
    }
    return sum;
  }

  function period(startMonth, iso) {
    const [y, m] = iso.split('-').map(Number), sy = m >= startMonth ? y : y - 1;
    const from = `${sy}-${String(startMonth).padStart(2, '0')}-01`;
    return { from, to: addYears(from, 1) };
  }
  // Fällig ist je Abrechnungsmonat ein Abschlag zum Monatsersten.
  function paid(tariffs, start, until, count) {
    const list = sorted(tariffs); let sum = 0;
    const [y, m] = start.split('-').map(Number);
    for (let i = 0; i < count; i++) {
      const due = new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 10);
      if (due > until) break;
      sum += tariffAt(list, due)?.abschlag || 0;
    }
    return sum;
  }

  // Gibt es im laufenden Abrechnungsjahr noch keine Ablesung, bleibt das vorige sichtbar (closed).
  function status(med, readings, tariffs, contract, today) {
    const cur = periodStatus(med, readings, tariffs, contract, today);
    if (cur.asOf) return cur;
    const before = periodStatus(med, readings, tariffs, contract, toIso(toDay(cur.period.from) - 1));
    return before.asOf ? { ...before, closed: true } : cur;
  }
  function periodStatus(med, readings, tariffs, contract, today) {
    const segs = segments(readings), dates = live(readings).map(r => r.date).sort();
    const p = period(contract.startMonth, today), last = dates[dates.length - 1];
    const from = segs.length && toIso(segs[0].from) > p.from ? toIso(segs[0].from) : p.from;
    const asOf = last && last > from && segs.length ? (last < p.to ? last : p.to) : null;
    const yearPaid = paid(tariffs, p.from, p.to, contract.count);
    const res = { period: p, from, asOf, amount: 0, costs: 0, paid: paid(tariffs, p.from, today, contract.count), yearPaid, forecastAmount: null, forecastCosts: null, basis: null, avg: null };
    if (!asOf) return res;
    const u = usage(segs, from, asOf);
    if (!u.days) return res;
    res.amount = u.amount; res.costs = cost(med, tariffs, from, asOf, u.amount); res.avg = u.amount / u.days;
    res.paid = paid(tariffs, p.from, asOf, contract.count);

    // Fehlende Tage (vor der ersten und nach der letzten Ablesung) schätzen: Vorjahresverlauf, sonst Schnitt.
    let total = u.amount, basis = null;
    for (const [a, b] of [[p.from, from], [asOf, p.to]]) {
      const need = toDay(b) - toDay(a); if (need <= 0) continue;
      const prev = usage(segs, addYears(a, -1), addYears(b, -1));
      if (prev.days >= need * 0.9) { total += prev.amount / prev.days * need; basis = basis || 'lastYear'; }
      else { total += res.avg * need; basis = 'avg'; }
    }
    res.basis = basis || 'measured'; res.forecastAmount = total;
    res.forecastCosts = cost(med, tariffs, p.from, p.to, total);
    return res;
  }

  function monthly(segs, year) {
    const iso = m => new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 10);
    return Array.from({ length: 12 }, (_, m) => {
      const u = usage(segs, iso(m), iso(m + 1));
      return u.days ? { amount: u.amount, days: u.days, partial: u.days < toDay(iso(m + 1)) - toDay(iso(m)) } : null;
    });
  }
  // Vom 1. Januar bis zum Stichtag, gegen denselben Zeitraum im Vorjahr.
  function compare(segs, asOf) {
    const from = toIso(toDay(asOf) - 1).slice(0, 4) + '-01-01';
    const now = usage(segs, from, asOf), prev = usage(segs, addYears(from, -1), addYears(asOf, -1));
    const need = toDay(asOf) - toDay(from);
    return need > 0 && now.days >= need && prev.days >= need - 1 ? { now: now.amount, prev: prev.amount, from, asOf } : null;
  }

  // Prüft eine Ablesung gegen die vorhandenen. ignore: ID des Eintrags, der gerade geändert wird.
  function checkReading(readings, date, value, neu = null, ignore = null) {
    if (!date) return { type: 'date' };
    if (!(value >= 0) || (neu !== null && !(neu >= 0))) return { type: 'value' };
    const others = live(readings).filter(x => x.id !== ignore).sort((a, b) => a.date.localeCompare(b.date));
    if (others.some(x => x.date === date)) return { type: 'exists' };
    const before = others.filter(x => x.date < date).pop(), after = others.find(x => x.date > date);
    if (before && value < (before.neu ?? before.value)) return { type: 'lower', date: before.date, value: before.neu ?? before.value };
    if (after && (neu ?? value) > after.value) return { type: 'higher', date: after.date, value: after.value };
    return null;
  }

  // Ein Kalenderjahr für die Kurve „Kosten gegen Abschläge“: Werte jeweils zum Monatsende, aufsummiert.
  function yearSeries(med, readings, tariffs, contract, year) {
    const first = m => new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 10);
    const segs = segments(readings), list = sorted(tariffs), start = first(0), end = first(12);
    const covered = segs.filter(s => s.to > toDay(start) && s.from < toDay(end));
    const from = covered.length ? toIso(Math.max(toDay(start), covered[0].from)) : start;
    const asOf = covered.length ? toIso(Math.min(toDay(end), covered[covered.length - 1].to)) : null;
    let paidSum = 0, months = 0;
    const costs = [], paidCum = [];
    for (let m = 0; m < 12; m++) {
      const idx = (m + 1 - contract.startMonth + 12) % 12;
      if (idx < contract.count) paidSum += tariffAt(list, first(m))?.abschlag || 0;
      paidCum.push(paidSum);
      if (asOf && first(m) < asOf) {
        const to = first(m + 1) < asOf ? first(m + 1) : asOf;
        costs.push(to > from ? cost(med, list, from, to, usage(segs, from, to).amount) : 0);
        months = m + 1;
      } else costs.push(null);
    }
    const s = asOf ? status(med, readings, tariffs, { startMonth: 1, count: 12 }, toIso(toDay(end) - 1)) : null;
    return { costs, paid: paidCum, months, asOf, forecast: s && !s.closed && s.asOf ? s.forecastCosts : null };
  }

  // Energiefluss eines Jahres. share: angenommener Eigenverbrauch für Tage ohne Einspeisewert.
  function energy(days, stromSegs, year, share) {
    let pv = 0, self = 0, estimated = false;
    for (const d of live(days).filter(d => d.date.startsWith(year + '-'))) {
      pv += d.pv;
      if (d.feed == null) { self += d.pv * share; estimated = true; } else self += Math.max(0, d.pv - d.feed);
    }
    const u = usage(stromSegs, `${year}-01-01`, `${+year + 1}-01-01`), grid = u.days ? u.amount : null;
    return { pv, self, feed: pv - self, grid, autarky: grid !== null && self + grid > 0 ? self / (self + grid) : null, estimated };
  }

  // ───── CSV aus der Anker-App ─────
  // monthFirst: nur für Schrägstrich-Daten im amerikanischen Format (Monat/Tag/Jahr).
  function isoDate(s, monthFirst = false) {
    s = String(s).trim();
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/), y, mo, d;
    if (m) [, y, mo, d] = m;
    else if ((m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})/))) [, d, mo, y] = m;
    else if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) { [, d, mo, y] = m; if (monthFirst || +mo > 12) [mo, d] = [d, mo]; }
    else return null;
    if (+y < 100) y = 2000 + +y;
    const out = `${y}-${String(+mo).padStart(2, '0')}-${String(+d).padStart(2, '0')}`;
    return Number.isFinite(toDay(out)) && toIso(toDay(out)) === out ? out : null;
  }
  function splitLine(line, sep) {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
      else if (c === sep && !q) { out.push(cur.trim()); cur = ''; }
      else cur += c;
    }
    out.push(cur.trim()); return out;
  }
  // Eine Datei ist nur dann „Monat zuerst“, wenn an zweiter Stelle etwas über 12 steht.
  const isMonthFirst = (rows, col) => rows.some(r => +(String(r[col] ?? '').match(/^\d{1,2}\/(\d{1,2})\//)?.[1]) > 12);

  function parseCsv(text) {
    const lines = String(text).replace(/^\ufeff/, '').split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 2) return { header: [], rows: [], dateCol: -1, pvCols: [], feedCol: -1 };
    // Die Überschriften stehen direkt über der ersten Zeile mit Datum; davor kann eine Erklärung stehen (Anker).
    const first = lines.findIndex((l, i) => i > 0 && [';', '\t', ','].some(s => splitLine(l, s).some(c => isoDate(c))));
    const head = first > 0 ? first - 1 : 0;
    const sep = [';', '\t', ','].map(s => [s, splitLine(lines[head], s).length]).sort((a, b) => b[1] - a[1])[0][0];
    const header = splitLine(lines[head], sep), rows = lines.slice(head + 1).map(l => splitLine(l, sep));
    const dateCol = header.findIndex((_, i) => rows.some(r => isoDate(r[i] ?? '')));
    const find = re => header.map((h, i) => i !== dateCol && re.test(h) ? i : -1).filter(i => i >= 0);
    const feedCol = find(/einspeis|netzeinsp|to.?grid|grid.?export|feed.?in|export/i)[0] ?? -1;
    const rest = l => l.filter(i => i !== feedCol && !/batter|akku|speicher|charg|lad|bezug|import/i.test(header[i]));
    let pvCols = rest(find(/solar.*(prod|erzeug|yield|ertrag|gener)|(solar|pv).*(gesamt|total|summe)|(gesamt|total).*(solar|pv)|erzeugung|production|ertrag|yield/i)).slice(0, 1);
    if (!pvCols.length) pvCols = rest(find(/pv ?\d|string ?\d/i));
    if (!pvCols.length) pvCols = rest(find(/solar|pv/i)).slice(0, 1);
    return { header, rows, dateCol, pvCols, feedCol };
  }
  // Mehrere Exporte mit denselben Spalten als eine Tabelle; sonst null.
  const joinCsv = list => list.every(c => c.header.join('|') === list[0].header.join('|')) ? { ...list[0], rows: list.flatMap(c => c.rows) } : null;

  // cols: { dateCol, pvCols, feedCol }. Ergebnis in kWh je Tag.
  function solarRows(csv, cols) {
    const factor = i => /[[(]\s*wh\s*[\])]|\bwh\b/i.test(csv.header[i]) && !/kwh/i.test(csv.header[i]) ? 0.001 : 1;
    const monthFirst = isMonthFirst(csv.rows, cols.dateCol);
    const days = new Map(), round = v => Math.round(v * 1000) / 1000;
    for (const r of csv.rows) {
      const date = isoDate(r[cols.dateCol] ?? '', monthFirst); if (!date) continue;
      const pv = cols.pvCols.map(i => num(r[i]) * factor(i)).filter(Number.isFinite);
      if (!pv.length) continue;
      const feed = cols.feedCol >= 0 ? num(r[cols.feedCol]) * factor(cols.feedCol) : NaN;
      const d = days.get(date) || { date, pv: 0, feed: null };
      d.pv = round(d.pv + pv.reduce((a, b) => a + b, 0));
      if (Number.isFinite(feed)) d.feed = round((d.feed || 0) + feed);
      days.set(date, d);
    }
    return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  }
  // share: angenommener Eigenverbrauchsanteil für Tage ohne gemessene Einspeisung.
  function savings(days, stromTariffs, share) {
    const list = sorted(stromTariffs); if (!list.length) return 0;
    return live(days).reduce((s, d) => s + (d.feed == null ? d.pv * share : Math.max(0, d.pv - d.feed)) * tariffAt(list, d.date).arbeit / 100, 0);
  }

  // ───── Daten ─────
  const empty = () => Object.fromEntries(COLLS.map(c => [c, []]));
  function put(db, coll, obj) {
    const i = db[coll].findIndex(x => x.id === obj.id);
    // Immer neuer als der bisherige Stand, auch wenn die Uhr eines anderen Geräts vorgeht.
    const o = { ...obj, updatedAt: Math.max(Date.now(), ((db[coll][i] || {}).updatedAt || 0) + 1) };
    if (i >= 0) db[coll][i] = o; else db[coll].push(o);
    return o;
  }
  function mergeDb(a, b) {
    const out = {}; let localChanged = false, remoteChanged = false;
    for (const c of COLLS) {
      const m = new Map((a[c] || []).map(x => [x.id, x])), bm = new Map((b[c] || []).map(x => [x.id, x]));
      for (const [id, x] of bm) {
        const l = m.get(id);
        if (!l || (x.updatedAt || 0) > (l.updatedAt || 0)) { m.set(id, x); localChanged = true; }
        else if ((x.updatedAt || 0) < (l.updatedAt || 0)) remoteChanged = true;
      }
      for (const id of m.keys()) if (!bm.has(id)) remoteChanged = true;
      out[c] = [...m.values()];
    }
    return { db: out, localChanged, remoteChanged };
  }

  return { COLLS, checkReading, yearSeries, energy, num, segments, usage, cost, period, paid, status, monthly, compare, isoDate, parseCsv, joinCsv, solarRows, savings, empty, put, mergeDb, tariffAt, sorted, addYears, toDay, toIso };
})();
if (typeof module !== 'undefined') module.exports = Core;
