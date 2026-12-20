# Agent Control Center

[Featureliste](docs/features.de.md)

## Browser und DevTools für Agenten

Nach `npm ci` nutzen die vier Rollen Chrome DevTools MCP. Installiere Chrome für die automatische Erkennung. Der Browser startet unsichtbar mit einem frischen, isolierten Profil. Planung und Prüfung untersuchen Seiten, Konsole und Netzwerk. Die Umsetzung kann zusätzlich Seiten bedienen und Performance messen. Persönliche Browserprofile bleiben ungenutzt. Mit `node tools/browser-mcp-smoke.mjs` prüfst du eine lokale Testseite.


ChatGPT, Codex, Claude, Claude Code und manuell konfigurierte API- oder lokale Modelle können die vier Rollen übernehmen. Ein Paar plant und prüft den Plan. Das zweite Paar setzt ihn um und prüft den Code. Die Rollen können beim nächsten Schritt wechseln.

## Video der Desktop-App

In einer Minute siehst du die Übergabe zwischen Claude und Codex, die Modellwahl pro Rolle und die Einstellungen für lokale Server. Das Video ist ohne Ton.

[![Agent Control Center – Video](docs/media/agent-control-center-demo.jpg)](https://mariokowalski78.github.io/agent-control-center/demo/)

[Interaktive Demo](https://mariokowalski78.github.io/agent-control-center/demo/) · [Video](https://mariokowalski78.github.io/agent-control-center/demo/agent-control-center-original.mp4)

![Zwei simulierte Aufgaben im Leitstand](docs/preview.png)

## Sofort ausprobieren

Auf GitHub **Code → Download ZIP** wählen, die Datei entpacken und **Demo.html** doppelklicken. Ein Klick auf einen Planeten zeigt seine Rolle. Unter **Quota pause** siehst du, wie der Autor weitere Nachweise sammeln kann, während die unabhängige Prüfung offenbleibt.

Die deutsche Demo simuliert den Ablauf offline. Sie benötigt weder Abos noch Zugangsdaten, Modellaufrufe oder einen Projektordner. Die Animation braucht einen aktuellen Browser mit WebGL 2.

## Desktop-App und Quellcode

Unter **Actions → Desktop packages** kannst du die Pakete eines erfolgreichen Laufs herunterladen. Windows verwendet den NSIS-Installer, Linux das AppImage und macOS das DMG. Die Pakete sind derzeit nicht signiert.

Für den Start aus dem Quellcode brauchst du Node.js ab 22 und npm.

```sh
npm ci
npm test
npm run desktop
```

Mit `npm run pack` baust du das Paket für dein aktuelles Betriebssystem. Für echte Modellarbeit installierst und anmeldest du Codex CLI und Claude Code separat. In Setup lassen sich auch kompatible Modell-Endpunkte einrichten. Für deren Schlüssel verwende eine eigene Umgebungsvariable mit dem Präfix `ACC_PROVIDER_` und trage nur ihren Namen ein.

Wähle für den Einstieg unter **Aufgabe vorbereiten** eine entbehrliche Git-Arbeitskopie. Die Desktop-App beendet ihre überwachten Dienste beim Schließen.

## Was du vor dem ersten echten Auftrag wissen solltest

- Verwende den Leitstand auf einem vertrauenswürdigen Einzelplatzrechner. Die lokalen Ports 4417 und 4418 gehören nicht ins öffentliche Netz.
- Modellaufrufe können Projektinhalte an die jeweiligen Anbieter übertragen und Kontingent verbrauchen. Schreibende Rollen können Dateien ändern und Befehle starten. Verwende Projekte ohne Geheimnisse und prüfe den Diff.
- Die Desktop-App speichert Aufgaben, Einstellungen, Warteschlange und Protokolle im Benutzerverzeichnis der App. Beim Start aus dem Quellcode liegen sie unter `data/`. Im gewählten Projekt kann der Agent Vermerke unter `Agenten-Vermerke/` anlegen. Prüfe Protokolle vor der Weitergabe.
- Das Paket enthält keine privaten Projektfreigaben, Konten oder Auftragsverläufe. Die Planetenoberflächen werden im Code erzeugt. Die Modellverfügbarkeit hängt vom eigenen Konto und der installierten CLI ab.

Das Projekt ist experimentell. [Der Vergleichsplan](docs/comparison.md) beschreibt, wie sich der Nutzen gegenüber zwei Rollen prüfen lässt. [Technik und Tests](README.md) · [Lizenz AGPL-3.0-or-later](LICENSE) · [Three.js-Lizenz](public/vendor/three-LICENSE)

## Windows, Linux und Desktop

Die Electron-Oberfläche verwendet dieselbe WebGL-Engine, Shader und Animation.
Für einen Entwicklungsstart auf allen Plattformen dienen `npm ci` und `npm run desktop`.
Pakete werden auf dem jeweiligen Zielsystem mit `npm run pack` gebaut.
Der GitHub-Workflow „Desktop packages“ baut NSIS, AppImage und DMG.
Signierung und Notarisierung benötigen eigene Herausgeber-Zertifikate.
Windows verwendet bei CLI-Werkzeugen ausführbare Programme. Falls sie nicht
automatisch gefunden werden, CODEX_BIN und CLAUDE_BIN auf die ausführbaren
Dateien setzen. Shell-Wrapper können eine separate Einrichtung erfordern.

## Eigene Modelle verbinden

Im Leitstand **Modelle einrichten** öffnen. Für jede Rolle kannst du
eine OpenAI-kompatible Basisadresse (beispielsweise
`http://localhost:11434/v1`), eine Modell-ID und optional den Namen einer
Umgebungsvariable mit deinem API-Schlüssel eintragen. „Modelle abfragen“
liest /models. Der Schlüssel selbst wird nicht in der Oberfläche gespeichert.
HTTPS ist für entfernte Server erforderlich. Verwende nur vertrauenswürdige
Server, da Projektinhalte an den gewählten Anbieter übertragen werden.

Die API-Anbindung unterstützt Chat Completions mit Function Calling.
Lesende Rollen erhalten Lesezugriff auf Projektdateien, die Umsetzung
zusätzlich Schreibzugriff auf Dateien im Projekt. Shell-Befehle stehen dieser
Anbindung nicht zur Verfügung. Modelle ohne Function Calling können keine
verlässliche Codeprüfung durchführen. Die CLI-Anbindung bleibt über „CLI
verwenden“ auswählbar. OpenAI- und Anthropic-CLI-Abos benötigen jeweils die
eigene Anmeldung. Die direkte API kann separate Kosten verursachen.

Die plattformspezifischen Builds und echte Anbieteraufrufe müssen auf den
jeweiligen Systemen geprüft werden. Der Workflow ist dafür vorbereitet.

## Lizenz

Copyright © 2026 Agent Control Center contributors.

Ab Version 0.2.0 steht Agent Control Center unter der [GNU Affero General Public License v3.0 oder später](LICENSE) (SPDX: `AGPL-3.0-or-later`). Das Programm wird ohne jede Gewährleistung bereitgestellt; Einzelheiten stehen im Lizenztext.

Vor 0.2.0 veröffentlichte Fassungen, einschließlich des Releases v0.1.0, wurden unter der MIT-Lizenz veröffentlicht und bleiben unter MIT verfügbar. Der Wechsel gilt nur für 0.2.0 und spätere Versionen.

Fremdkomponenten behalten ihre eigenen Lizenzen: die gebündelten Three.js-Module ihre [Originallizenz](public/vendor/three-LICENSE), npm-Abhängigkeiten und Electron die jeweils mitgelieferten Lizenzen. Unabhängiges Community-Projekt, keine Verbindung zu OpenAI oder Anthropic.
