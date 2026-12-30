# Verbrauch: Entwurf

**Zweck:** Wasser, Gas, Strom und das Anker-Balkonkraftwerk erfassen, mit dem Vorjahr vergleichen
und früh sehen, ob eine Nachzahlung droht. Nutzung auf Handy und Laptop.

**Weg:** wie Haushaltsbuch und Baukasse: statische Web-App (GitHub Pages), Daten als JSON-Datei
`Verbrauch-Daten.json` im eigenen Drive-Ordner `Verbrauch` (Scope `drive.file`), offline nutzbar,
Zusammenführen je Eintrag (jüngere Änderung gewinnt).
Verworfen: Google Apps Script und eine Seite bei claude.ai.

**Rechenregeln**
- Verbrauch zwischen zwei Ablesungen wird gleichmäßig auf die Tage verteilt.
- Tarife gelten ab Datum, tagesgenau; Grundpreis anteilig (1/365 je Tag).
- Gas: m³ × Zustandszahl × Brennwert = kWh. Wasser: Frisch- plus Abwasser je m³.
- Abschläge: je Abrechnungsmonat einer zum Monatsersten.
- Prognose: fehlende Tage nach dem Vorjahresverlauf, sonst nach dem bisherigen Tagesschnitt.
- Solar-Ersparnis (Schätzung): (Ertrag − Einspeisung) × Arbeitspreis Strom.

**Offen:** Der Aufbau der Anker-CSV ist nicht anhand einer echten Datei geprüft. Der Import erkennt
Spalten an der Überschrift und lässt sie in der Vorschau ändern.
