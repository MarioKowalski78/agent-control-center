# Agent Control Center

Zwei Anbieter übernehmen vier Rollen. Ein Paar plant und prüft den Plan. Das zweite Paar setzt ihn um und prüft den Code. Die Rollen können beim nächsten Schritt wechseln.

![Zwei simulierte Aufgaben im Leitstand](docs/preview.png)

## Sofort ausprobieren

Auf GitHub **Code → Download ZIP** wählen, die Datei entpacken und **Demo.html** doppelklicken. Ein Klick auf einen Planeten zeigt seine Rolle. Unter **Quota pause** siehst du, wie der Autor weitere Nachweise sammeln kann, während die unabhängige Prüfung offenbleibt.

Die englische Demo simuliert den Ablauf offline. Sie benötigt weder Abos noch Zugangsdaten, Modellaufrufe oder einen Projektordner. Die Animation braucht einen aktuellen Browser mit WebGL 2.

## Echte Aufgaben auf dem Mac

Der vollständige Leitstand ist deutschsprachig. Du brauchst Git, Node.js ab Version 22 mit npm sowie für echte Modellarbeit eigene kompatible Abos und angemeldete Installationen von Codex CLI und Claude Code. Die Programme werden im PATH gesucht. Alternativ kannst du die absoluten Pfade in CODEX_BIN und CLAUDE_BIN angeben.

Im entpackten Ordner ausführen und das Terminal offen lassen.

```sh
npm ci
npm test
npm start
```

Öffne den [lokalen Leitstand](http://127.0.0.1:4418/). Für das zusätzliche Mac-Fenster benötigst du die Xcode Command Line Tools. Öffne ein zweites Terminal im gleichen Ordner und führe diese Befehle aus.

```sh
bash desktop/build.sh
open "desktop/Agent Control Center.app"
```

Wähle für den Einstieg unter **Aufgabe vorbereiten** eine entbehrliche Git-Arbeitskopie. Prüfe die Modellwahl über die Planeten. Nach der Planbestätigung kann die schreibende Rolle automatisch beginnen. Beende laufende Aufgaben über die Oberfläche, bevor du die Dienste mit Ctrl+C stoppst. Das Schließen des Fensters lässt die Dienste weiterlaufen.

## Was du vor dem ersten echten Auftrag wissen solltest

- Verwende den Leitstand auf einem vertrauenswürdigen Einzelplatzrechner. Die lokalen Ports 4417 und 4418 gehören nicht ins öffentliche Netz.
- Modellaufrufe können Projektinhalte an die jeweiligen Anbieter übertragen und Kontingent verbrauchen. Schreibende Rollen können Dateien ändern und Befehle starten. Verwende Projekte ohne Geheimnisse und prüfe den Diff.
- Aufgaben, Einstellungen, Warteschlange und Protokolle liegen unter `data/`. Im gewählten Projekt kann der Agent Vermerke unter `Agenten-Vermerke/` anlegen. Prüfe Protokolle vor der Weitergabe.
- Das Paket enthält keine privaten Projektfreigaben, Konten oder Auftragsverläufe. Die Planetenoberflächen werden im Code erzeugt. Die Modellverfügbarkeit hängt vom eigenen Konto und der installierten CLI ab.

Das Projekt ist experimentell. [Der Vergleichsplan](docs/comparison.md) beschreibt, wie sich der Nutzen gegenüber zwei Rollen prüfen lässt. [Technik und Tests](README.md) · [MIT-Lizenz](LICENSE) · [Three.js-Lizenz](public/vendor/three-LICENSE)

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
