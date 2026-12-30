# Verbrauch: Einrichtung

Die App nutzt dieselbe Google-Anbindung wie das Haushaltsbuch. Bei Google ist nichts Neues nötig.

1. **Hosting einschalten:** im Repository **Settings → Pages**, Branch **main** und **/ (root)**, **Save**.
   Nach ein bis zwei Minuten steht dort die Adresse.
2. **Laptop:** Adresse im selben Browser wie das Haushaltsbuch öffnen. Die Client-ID wird übernommen.
   **Einstellungen → Mit Google verbinden**.
3. **Handy:** Adresse öffnen, **Einstellungen → Mit Google verbinden**. Fehlt die Client-ID,
   aus dem Haushaltsbuch kopieren.
4. **Installieren:** Laptop über das Symbol in der Adresszeile, Android über Menü ⋮ → *App installieren*.

## Erste Schritte

- Je Zähler zuerst den **Stand zu Beginn des Abrechnungsjahres** eintragen (steht auf der letzten Rechnung),
  dann den heutigen.
- Unter **Tarif und Abschlag** die Preise hinterlegen. Läuft die Abrechnung nicht ab Januar, unten **Ändern**.
- **Vorjahr:** alte Zählerstände eintragen oder den Jahresverbrauch nachtragen.
- **Ablesen:** „Zählerstand erfassen“ nimmt Strom, Gas und Wasser in einem Fenster auf. Leere Felder bleiben unberührt.
- **Solar:** in der Anker-App „Daten exportieren“, dann hier **CSV importieren** und die Vorschau prüfen.

## Für Änderungen am Code

`core.js` rechnet, `app.js` ist die Oberfläche. Tests: `node --test test/core.test.js`.
Nach jeder Änderung die Zahl bei `verbrauch-v3` in `sw.js` erhöhen.
