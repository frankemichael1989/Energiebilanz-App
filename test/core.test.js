const test = require('node:test');
const assert = require('node:assert');
const C = require('../core.js');

const r = (med, date, value, extra = {}) => ({ id: med + date, med, date, value, updatedAt: 1, ...extra });
const tarif = (med, from, o) => ({ id: med + from, med, from, grund: 0, arbeit: 0, abwasser: 0, abschlag: 0, brennwert: 10, zahl: 1, updatedAt: 1, ...o });
const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('Zahlen in deutscher und englischer Schreibweise', () => {
  assert.strictEqual(C.num('1.234,5'), 1234.5);
  assert.strictEqual(C.num('12.5'), 12.5);
  assert.strictEqual(C.num('0,42'), 0.42);
  assert.ok(Number.isNaN(C.num('')));
  assert.ok(Number.isNaN(C.num('abc')));
});

test('Verbrauch wird gleichmäßig auf die Tage zwischen zwei Ablesungen verteilt', () => {
  const s = C.segments([r('strom', '2026-01-11', 1100), r('strom', '2026-01-01', 1000)]);
  near(C.usage(s, '2026-01-01', '2026-01-11').amount, 100);
  near(C.usage(s, '2026-01-06', '2026-02-01').amount, 50);
  assert.strictEqual(C.usage(s, '2026-01-06', '2026-02-01').days, 5);
  assert.strictEqual(C.usage(s, '2025-01-01', '2025-02-01').days, 0);
});

test('Zählerwechsel: neuer Startstand gilt ab der Wechselablesung', () => {
  const s = C.segments([r('gas', '2026-01-01', 500), r('gas', '2026-01-11', 520, { neu: 0 }), r('gas', '2026-01-21', 30)]);
  near(C.usage(s, '2026-01-01', '2026-01-21').amount, 50);
});

test('gelöschte Ablesungen zählen nicht', () => {
  const s = C.segments([r('gas', '2026-01-01', 0), r('gas', '2026-01-02', 999, { deleted: true }), r('gas', '2026-01-03', 4)]);
  near(C.usage(s, '2026-01-01', '2026-01-03').amount, 4);
});

test('Stromkosten: Arbeitspreis in ct plus anteiliger Grundpreis', () => {
  const t = [tarif('strom', '2026-01-01', { arbeit: 30, grund: 365 })];
  near(C.cost('strom', t, '2026-01-01', '2026-01-11', 100), 30 + 10);
});

test('Preisänderung mitten im Zeitraum wird tagesgenau verrechnet', () => {
  const t = [tarif('strom', '2026-01-01', { arbeit: 30 }), tarif('strom', '2026-01-06', { arbeit: 40 })];
  near(C.cost('strom', t, '2026-01-01', '2026-01-11', 100), 15 + 20);
});

test('Gas wird mit Zustandszahl und Brennwert in kWh umgerechnet', () => {
  const t = [tarif('gas', '2026-01-01', { arbeit: 10, brennwert: 11, zahl: 0.95 })];
  near(C.cost('gas', t, '2026-01-01', '2026-01-11', 100), 100 * 11 * 0.95 * 0.10);
});

test('Wasser: Frischwasser und Abwasser je Kubikmeter', () => {
  const t = [tarif('wasser', '2026-01-01', { arbeit: 2, abwasser: 3 })];
  near(C.cost('wasser', t, '2026-01-01', '2026-01-11', 10), 50);
});

test('Abschläge: je begonnenem Monat einer, höchstens die vereinbarte Anzahl', () => {
  const t = [tarif('strom', '2026-01-01', { abschlag: 50 })];
  assert.strictEqual(C.paid(t, '2026-01-01', '2026-01-01', 12), 50);
  assert.strictEqual(C.paid(t, '2026-01-01', '2026-03-15', 12), 150);
  assert.strictEqual(C.paid(t, '2026-01-01', '2027-06-01', 11), 550);
  assert.strictEqual(C.paid(t, '2026-01-01', '2025-12-31', 12), 0);
});

test('Abrechnungsjahr läuft ab dem Startmonat', () => {
  assert.deepStrictEqual(C.period(4, '2026-02-10'), { from: '2025-04-01', to: '2026-04-01' });
  assert.deepStrictEqual(C.period(1, '2026-01-01'), { from: '2026-01-01', to: '2027-01-01' });
});

test('Stand: Kosten, Abschläge und Prognose aus dem bisherigen Schnitt', () => {
  const readings = [r('strom', '2026-01-01', 0), r('strom', '2026-04-11', 1000)]; // 100 Tage, 10 kWh je Tag
  const s = C.status('strom', readings, [tarif('strom', '2026-01-01', { arbeit: 30, abschlag: 80 })], { startMonth: 1, count: 12 }, '2026-04-20');
  assert.strictEqual(s.asOf, '2026-04-11');
  near(s.amount, 1000); near(s.costs, 300); near(s.paid, 320);
  near(s.forecastAmount, 3650); near(s.forecastCosts, 1095); near(s.yearPaid, 960);
  assert.strictEqual(s.basis, 'avg');
});

test('Prognose nutzt für die restliche Zeit den Verlauf des Vorjahres, wenn er vorliegt', () => {
  const readings = [r('gas', '2025-01-01', 0), r('gas', '2025-07-01', 1810), r('gas', '2026-01-01', 1994), r('gas', '2026-07-01', 3804)];
  const s = C.status('gas', readings, [tarif('gas', '2025-01-01', { arbeit: 10, brennwert: 1 })], { startMonth: 1, count: 12 }, '2026-07-01');
  assert.strictEqual(s.basis, 'lastYear');
  near(s.forecastAmount, 1810 + 184, 1);
});

test('ohne Ablesungen im Abrechnungsjahr gibt es keine Prognose', () => {
  const s = C.status('strom', [], [], { startMonth: 1, count: 12 }, '2026-04-20');
  assert.strictEqual(s.asOf, null); assert.strictEqual(s.forecastCosts, null);
});

test('Monatswerte nur für Monate mit Daten', () => {
  const m = C.monthly(C.segments([r('strom', '2026-01-01', 0), r('strom', '2026-02-15', 450)]), 2026);
  near(m[0].amount, 310); near(m[1].amount, 140);
  assert.strictEqual(m[1].partial, true); assert.strictEqual(m[2], null);
});

test('Vorjahresvergleich über denselben Zeitraum', () => {
  const s = C.segments([r('strom', '2025-01-01', 0), r('strom', '2026-01-01', 3650), r('strom', '2026-03-01', 4181)]);
  const v = C.compare(s, '2026-03-01');
  near(v.now, 531); near(v.prev, 590);
});

test('Vorjahresvergleich fehlt, wenn das Vorjahr nicht abgedeckt ist', () => {
  const s = C.segments([r('strom', '2026-01-01', 0), r('strom', '2026-03-01', 100)]);
  assert.strictEqual(C.compare(s, '2026-03-01'), null);
});

test('CSV mit Semikolon und deutschen Zahlen: Spalten werden erkannt', () => {
  const p = C.parseCsv('\ufeffDatum;Solarproduktion (kWh);Netzeinspeisung (kWh)\r\n01.05.2026;3,2;0,4\r\n02.05.2026;2,8;0,1\r\n');
  assert.strictEqual(p.dateCol, 0); assert.deepStrictEqual(p.pvCols, [1]); assert.strictEqual(p.feedCol, 2);
  assert.deepStrictEqual(C.solarRows(p, p), [{ date: '2026-05-01', pv: 3.2, feed: 0.4 }, { date: '2026-05-02', pv: 2.8, feed: 0.1 }]);
});

test('CSV mit Komma, ISO-Datum und Wh: mehrere PV-Eingänge werden addiert', () => {
  const p = C.parseCsv('Time,PV1 (Wh),PV2 (Wh),Battery Charge (Wh)\n2026-05-01,1500,500,300\n');
  assert.deepStrictEqual(p.pvCols, [1, 2]); assert.strictEqual(p.feedCol, -1);
  assert.deepStrictEqual(C.solarRows(p, p), [{ date: '2026-05-01', pv: 2, feed: null }]);
});

test('eine Gesamtspalte hat Vorrang vor den einzelnen Eingängen', () => {
  const p = C.parseCsv('Date,Solar Production,PV1,PV2\n2026-05-01,2,1.5,0.5\n');
  assert.deepStrictEqual(p.pvCols, [1]);
});

test('mehrere Zeilen pro Tag werden addiert, Zeilen ohne gültiges Datum übersprungen', () => {
  const p = C.parseCsv('Datum;Ertrag (kWh)\n2026-05-01 10:00;1\n2026-05-01 11:00;2\nSumme;3\n');
  assert.deepStrictEqual(C.solarRows(p, p), [{ date: '2026-05-01', pv: 3, feed: null }]);
});

test('Ersparnis: Eigenverbrauch mal Arbeitspreis', () => {
  const t = [tarif('strom', '2026-01-01', { arbeit: 30 })];
  near(C.savings([{ date: '2026-05-01', pv: 3, feed: 1 }, { date: '2026-05-02', pv: 2, feed: null }], t, 0.5), 2 * 0.3 + 1 * 0.3);
});

test('Abgleich: jüngere Änderung gewinnt, neue Einträge beider Seiten bleiben', () => {
  const a = { ...C.empty(), readings: [r('gas', '2026-01-01', 1, { updatedAt: 5 }), r('gas', '2026-01-02', 2)] };
  const b = { ...C.empty(), readings: [r('gas', '2026-01-01', 9, { updatedAt: 3 }), r('gas', '2026-01-03', 3)] };
  const m = C.mergeDb(a, b);
  assert.strictEqual(m.db.readings.length, 3);
  assert.strictEqual(m.db.readings.find(x => x.id === 'gas2026-01-01').value, 1);
  assert.ok(m.localChanged && m.remoteChanged);
});

test('Nach dem Jahreswechsel bleibt das letzte Abrechnungsjahr sichtbar, bis neu abgelesen ist', () => {
  const rd = [r('strom', '2026-01-01', 0), r('strom', '2026-12-28', 3610)];
  const s = C.status('strom', rd, [tarif('strom', '2026-01-01', { arbeit: 30, abschlag: 90 })], { startMonth: 1, count: 12 }, '2027-01-02');
  assert.strictEqual(s.period.from, '2026-01-01'); assert.strictEqual(s.asOf, '2026-12-28');
  assert.strictEqual(s.closed, true); near(s.paid, 1080);
});

test('Ablesung genau am 1. Januar: Vergleich gilt für das abgelaufene Jahr', () => {
  const s = C.segments([r('strom', '2025-01-01', 0), r('strom', '2026-01-01', 3650), r('strom', '2027-01-01', 6570)]);
  const v = C.compare(s, '2027-01-01');
  near(v.now, 2920); near(v.prev, 3650); assert.strictEqual(v.from, '2026-01-01');
});

test('Energiefluss: Eigenverbrauch, Netzbezug und Autarkie im Jahr', () => {
  const days = [{ date: '2026-05-01', pv: 30, feed: 10 }, { date: '2026-05-02', pv: 20, feed: 5 }, { date: '2025-05-01', pv: 99, feed: 0 }];
  const segs = C.segments([r('strom', '2026-01-01', 0), r('strom', '2026-02-01', 65)]);
  const e = C.energy(days, segs, 2026, 1);
  near(e.pv, 50); near(e.feed, 15); near(e.self, 35); near(e.grid, 65); near(e.autarky, 0.35); assert.strictEqual(e.estimated, false);
});

test('Energiefluss ohne Einspeisewerte wird geschätzt, ohne Stromzähler fehlt die Autarkie', () => {
  const e = C.energy([{ date: '2026-05-01', pv: 10, feed: null }], [], 2026, 0.8);
  near(e.self, 8); near(e.feed, 2); assert.strictEqual(e.estimated, true);
  assert.strictEqual(e.grid, null); assert.strictEqual(e.autarky, null);
});

test('Jahreskurve: Kosten und Abschläge aufsummiert, Prognose bis Jahresende', () => {
  const rd = [r('strom', '2026-01-01', 0), r('strom', '2026-03-01', 590)]; // 10 kWh je Tag
  const y = C.yearSeries('strom', rd, [tarif('strom', '2026-01-01', { arbeit: 100, abschlag: 50 })], { startMonth: 1, count: 12 }, 2026);
  near(y.costs[0], 310); near(y.costs[1], 590); assert.strictEqual(y.costs[2], null);
  near(y.paid[0], 50); near(y.paid[11], 600);
  assert.strictEqual(y.months, 2); near(y.forecast, 3650);
});

test('Jahreskurve: elf Abschläge ab April, angebrochener Monat zählt bis zur Ablesung', () => {
  const rd = [r('gas', '2026-01-01', 0), r('gas', '2026-01-16', 15)];
  const y = C.yearSeries('gas', rd, [tarif('gas', '2026-01-01', { arbeit: 100, brennwert: 1, abschlag: 10 })], { startMonth: 4, count: 11 }, 2026);
  near(y.costs[0], 15); assert.strictEqual(y.months, 1);
  near(y.paid[1], 20); near(y.paid[2], 20); near(y.paid[11], 110);
});

test('Prüfung einer neuen Ablesung', () => {
  const rd = [r('gas', '2026-01-01', 100), r('gas', '2026-03-01', 200)];
  assert.strictEqual(C.checkReading(rd, '2026-04-01', 210), null);
  assert.strictEqual(C.checkReading(rd, '2026-04-01', 190).type, 'lower');
  assert.strictEqual(C.checkReading(rd, '2026-02-01', 250).type, 'higher');
  assert.strictEqual(C.checkReading(rd, '2026-03-01', 205).type, 'exists');
  assert.strictEqual(C.checkReading(rd, '2026-04-01', NaN).type, 'value');
  assert.strictEqual(C.checkReading(rd, '', 210).type, 'date');
  assert.strictEqual(C.checkReading(rd, '2026-03-01', 205, null, 'gas2026-03-01'), null);
});

// Aufbau wie der Export der Anker-App (Werte erfunden): erst eine Erklärzeile, dann die Überschriften.
const ANKER = '"Definition: Netzimport = Netzstrom zu Haushalt + Netzstrom zu Speicher; Eigenverbrauch = a + b, c"\n' +
  'Datum,Eigenverbrauch (kWh),Netzimport (kWh),Gesamte Solarstromerzeugung (kWh),Solarstrom zu Speicher (kWh),Solarstrom-Einspeisung (kWh),Speicher-Einspeisung (kWh),PV1-Erzeugung (kWh),PV2-Erzeugung (kWh),Speicherladung (kWh)\n';

test('Anker-Export: Erklärzeile überspringen, Spalten richtig wählen', () => {
  const p = C.parseCsv('\ufeff' + ANKER + '05/03/2026,1.00,0.00,1.50,0.40,0.10,0.00,0.70,0.80,0.40\n');
  assert.strictEqual(p.header[0], 'Datum'); assert.strictEqual(p.dateCol, 0);
  assert.deepStrictEqual(p.pvCols, [3]); assert.strictEqual(p.feedCol, 5);
  assert.deepStrictEqual(C.solarRows(p, p), [{ date: '2026-03-05', pv: 1.5, feed: 0.1 }]);
});

test('Schrägstrich-Daten: Tag zuerst, außer die Datei zeigt klar Monat zuerst', () => {
  const de = C.parseCsv('Datum,Ertrag (kWh)\n05/03/2026,1\n29/12/2026,2\n');
  assert.deepStrictEqual(C.solarRows(de, de).map(d => d.date), ['2026-03-05', '2026-12-29']);
  const us = C.parseCsv('Date,Yield (kWh)\n05/03/2026,1\n10/25/2026,2\n');
  assert.deepStrictEqual(C.solarRows(us, us).map(d => d.date), ['2026-05-03', '2026-10-25']);
});

test('mehrere Exportdateien werden zusammengelegt, fremde Spalten nicht', () => {
  const a = C.parseCsv(ANKER + '28/12/2026,1,0,1.5,0,0,0,0,0,0\n'), b = C.parseCsv(ANKER + '29/12/2026,1,0,2.5,0,0,0,0,0,0\n');
  const all = C.joinCsv([a, b]);
  assert.deepStrictEqual(C.solarRows(all, all).map(d => d.pv), [1.5, 2.5]);
  assert.strictEqual(C.joinCsv([a, C.parseCsv('Datum;Ertrag\n2026-05-01;1\n')]), null);
});
