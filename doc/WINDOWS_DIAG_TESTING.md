# `iob diag` für Windows testen

Dieser Branch enthält eine erste testbare Windows-Version von `iob diag`. Sie orientiert sich an der
Linux-Diagnose und sammelt Informationen über Windows, Node.js, npm, ioBroker, Dienste, Ports,
Datenträger, Updates und Logdateien.

Der Test installiert keine Updates, Adapter oder Pakete und stoppt oder startet den ioBroker-Dienst
nicht. Die Testversion wird nicht in die vorhandene ioBroker-Installation kopiert. Sie legt lediglich
einen Diagnosebericht im `log`-Verzeichnis der Installation an; falls das nicht möglich ist, wird das
Windows-Temp-Verzeichnis verwendet. Zusätzlich wird der Puffer des aktuellen Konsolenfensters
vergrößert, ohne dessen sichtbare Größe zu verändern.

Die Diagnose fragt Windows Update und die für ioBroker konfigurierten Repositories ab. Dafür ist je
nach System eine Internetverbindung erforderlich. Die Abfragen installieren nichts.

## Quellcode und Sicherheit prüfen

Der ausgeführte Code liegt vollständig offen im Branch
[`feat/windows-diagnostics`](https://github.com/Gaspode69/ioBroker/tree/feat/windows-diagnostics).
Wer Sicherheitsbedenken hat, kann ihn vor dem Test direkt auf GitHub oder nach dem Klonen lokal
einsehen.

Die wichtigsten Dateien sind:

- [`install/windows/diagWindows.js`](../install/windows/diagWindows.js): Hauptprogramm und Windows-Abfragen
- [`install/windows/diagWindowsLogs.js`](../install/windows/diagWindowsLogs.js): begrenzte Analyse der ioBroker-Logs
- [`lib-npx/installSetup.js`](../lib-npx/installSetup.js): spätere Einbindung des Befehls `iob diag`
- [`test/windowsDiag.test.js`](../test/windowsDiag.test.js): grundlegende Windows-Tests
- [`test/windowsDiagIntegration.test.js`](../test/windowsDiagIntegration.test.js): Integrationstest mit kontrollierten Antworten
- [`test/windowsDiagLogs.test.js`](../test/windowsDiagLogs.test.js): Tests der Logauswertung und Lesebegrenzungen

Der lokal ausgecheckte Stand lässt sich vor der Ausführung kontrollieren:

```cmd
cd /d C:\iob_diag_test\ioBroker
git status --short
git log -1 --oneline
```

`git status --short` sollte ohne Ausgabe enden. `git log -1 --oneline` zeigt den Commit, auf dem der
Test basiert.

## Voraussetzungen

- eine vorhandene ioBroker-Installation unter Windows
- die **ioBroker Command Line** aus dem Windows-Startmenü
- Internetzugriff zum Klonen des Branches sowie für Update- und Repository-Abfragen

Git und Node.js werden bei einer regulären ioBroker-Windows-Installation bereits bereitgestellt.

## Testversion vorbereiten

Im Windows-Startmenü folgenden Eintrag öffnen:

```text
ioBroker automation platform
└── ioBroker Command Line
```

Das Fenster wird mit Administratorrechten gestartet und befindet sich normalerweise bereits im
ioBroker-Verzeichnis. Bei einer Standardinstallation ist das:

```text
C:\ioBroker
```

Im geöffneten Fenster die Testversion in einen getrennten Ordner klonen:

```cmd
mkdir C:\iob_diag_test
cd /d C:\iob_diag_test
git clone --depth 1 --branch feat/windows-diagnostics https://github.com/Gaspode69/ioBroker.git
```

Anschließend wieder in das Verzeichnis der vorhandenen ioBroker-Installation wechseln:

```cmd
cd /d C:\ioBroker
```

Bei einer Experteninstallation muss stattdessen deren Installationsverzeichnis verwendet werden. Das
aktuelle Verzeichnis ist wichtig: Die Diagnose verwendet es, um die zu untersuchende ioBroker-Instanz
zu bestimmen.

## Diagnose starten

Für eine kürzere Zusammenfassung:

```cmd
node.exe C:\iob_diag_test\ioBroker\install\windows\diagWindows.js diag --summary
```

Für die vollständige Diagnose:

```cmd
node.exe C:\iob_diag_test\ioBroker\install\windows\diagWindows.js diag
```

Die Datensammlung zeigt zwölf Prüfschritte. Während eines Schritts wird zunächst dessen Bezeichnung
angezeigt. Nach Abschluss wird dieselbe Zeile um die benötigte Zeit und `completed` ergänzt:

```text
[6/12] Searching for Windows updates (this may take a while)
[6/12 | 13.3s] Searching for Windows updates (this may take a while) - completed
```

Die Fortschrittszeilen erscheinen nur in der Konsole und werden nicht in den Diagnosebericht
geschrieben. Je nach Installation und Zustand von Windows Update kann der Lauf zwischen etwa
30 Sekunden und mehreren Minuten dauern.

Für diesen Test noch nicht `iob diag` verwenden. Dieser Befehl funktioniert erst, wenn die Dateien in
einer späteren Version regulär mit dem Windows-Installer ausgeliefert werden.

## Vorhandene Testkopie aktualisieren

Eine bereits geklonte Testversion wird so aktualisiert:

```cmd
cd /d C:\iob_diag_test\ioBroker
git pull --ff-only
```

Danach wieder in das ioBroker-Installationsverzeichnis wechseln und die Diagnose erneut starten.

## Ergebnisse und Datenschutz

Am Ende zeigt die Diagnose den Pfad des gespeicherten Berichts an. IP-, IPv6- und MAC-Adressen werden
standardmäßig maskiert. Der Bericht kann trotzdem Benutzernamen, Hostnamen, Installationspfade,
Prozessnamen, Adapterkonfigurationen und Inhalte aus ioBroker-Logs enthalten. Er muss deshalb vor
einer Veröffentlichung vollständig auf persönliche oder sicherheitsrelevante Daten geprüft werden.

Für eine Rückmeldung sind besonders hilfreich:

- Windows-Version sowie Standard- oder Experteninstallation
- die zwölf Fortschrittszeilen mit ihren Laufzeiten
- Information, ob Zusammenfassung und Vollausgabe erfolgreich waren
- aufgetretene Fehlermeldungen
- der zuvor geprüfte Diagnosebericht

Windows Update, Ereignisprotokolle, physische Datenträger oder einzelne ioBroker-Abfragen können je
nach Berechtigungen und Systemzustand als `unavailable` erscheinen. Das verhindert die übrige
Diagnose nicht.

Das zu Beginn angelegte Verzeichnis `C:\iob_diag_test` kann anschließend gelöscht werden.
