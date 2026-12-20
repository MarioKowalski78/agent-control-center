# Funktionen

## Planung und Umsetzung

- **Vier Rollen** – Planung, Planprüfung, Umsetzung und Codeprüfung mit getrennten Modellaufrufen. Innerhalb der Paare können Autor und Prüfer beim nächsten Schritt wechseln.
- **Unabhängige Prüfung** – Prüfer geben belegte Hinweise an den Autor zurück. Der bestätigte Plan kann die Umsetzung automatisch starten.
- **Beratung und Entscheidungen** – Chat mit ausgewählten Rollen, gespeicherte Klarstellungen und Freigaben für offene Entscheidungen.
- **Wiederaufnahme** – Stoppen und Fortsetzen gespeicherter Schritte. Bei Anbieterlimits kann der Vierer-Ablauf die verfügbare Gegenrolle einsetzen und die ausstehende Prüfung festhalten.
- **Fehlerbehebung** – Bei unterstützten technischen Fehlern bietet der klassische Ablauf „Beheben und fortsetzen“ an. Nach Freigabe prüft Codex die Ursache, repariert und testet. Erst nach bestätigter Reparatur wird der ursprüngliche Schritt erneut gestartet. Der Vierer-Pilot unterstützt diesen Reparaturknopf noch nicht.

## Modelle und Werkzeuge

- **Modellauswahl pro Rolle** – ChatGPT, Claude, Codex und Claude Code mit getrennten Einstellungen für Modell und Denkaufwand.
- **Eigene Modelle** – Kompatible API-Endpunkte und lokale Modellserver lassen sich mit eigener Modell-ID manuell einrichten. Die Modellabfrage kann verfügbare IDs vom Server lesen. Die direkte API unterstützt Function Calling für Projektdateien und bietet keinen Shell-Zugriff.
- **CLI und Abos** – Codex CLI und Claude Code nutzen die separat eingerichteten Anmeldungen. Modellverfügbarkeit hängt vom Konto ab.
- **Browser und DevTools** – Chrome DevTools MCP mit isoliertem Browserprofil für Seiten, Konsole und Netzwerk. Schreibende Rollen können zusätzlich interagieren und Performance messen.
- **Tests** – Docker-Testanforderungen und Ergebnisse können im Vorgang an folgende Rollen übergeben werden. Ein passender Quellstand ermöglicht die Wiederverwendung vorhandener Nachweise.

## Leitstand und Betrieb

- **Orbitansicht** – Planeten und Aktivitätsringe zeigen Rollen und Arbeitsphasen. Chat und Live-Arbeit sind getrennt sichtbar.
- **Vorgangsspeicher** – Aufgaben, Berichte, Entscheidungen, Einstellungen und Protokolle bleiben lokal erhalten. Vermerke können im gewählten Projekt abgelegt werden.
- **Desktop und Demo** – Desktop-App für macOS, Windows und Linux. Die [Offline-Demo](../Demo.html) zeigt den Ablauf simuliert und benötigt keine Anmeldung.

Die tatsächlichen Rechte hängen von Rolle und Anbindung ab. Live-Aufrufe können Projektinhalte an Modellanbieter übertragen und Kontingent oder API-Budget verbrauchen. Schreibende Rollen können Dateien ändern. Siehe [README](../README.de.md) für Einrichtung und Sicherheit.
