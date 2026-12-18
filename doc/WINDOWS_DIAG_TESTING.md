# `iob diag` für Windows testen

Dieser Branch enthält eine erste testbare Windows-Version von `iob diag`. Sie orientiert sich an der
Linux-Diagnose und sammelt Informationen über Windows, Node.js, npm, ioBroker, Dienste, Ports,
Datenträger, Updates und Logdateien.

Der Test installiert keine Updates, Adapter oder Pakete und stoppt oder startet den ioBroker-Dienst
nicht. Die Testversion wird nicht in die vorhandene ioBroker-Installation kopiert. Sie legt lediglich
einen Diagnosebericht im `log`-Verzeichnis der Installation an; falls das nicht möglich ist, wird das
Windows-Temp-Verzeichnis verwendet. Fenstergröße und Konsolenpuffer werden nicht verändert.
Die vollständige Ausgabe bleibt unabhängig von der Größe des Scrollback-Puffers im Bericht erhalten.

Die Diagnose fragt Windows Update ab; dafür kann eine Internetverbindung erforderlich sein.
ioBroker-Updates werden ausschließlich anhand der gespeicherten Repository-Caches bewertet. Die
Diagnose aktualisiert diese Caches nicht und schreibt keine Admin-Update-States. Bei fehlenden
Metadaten wird aus dem frei wählbaren Repository-Namen keine Kanalwarnung abgeleitet. Das offizielle
Stable-Repository wird anhand seiner HTTP-/HTTPS-Adresse auf `download.iobroker.net/sources-dist.json`
erkannt, auch bei Namen wie `Stable (default)`; Beta- und eigene Quellen werden weiterhin gemeldet.
Bei fehlenden Cache-Daten, Vorabversionen oder nicht unterstützten Versionsformaten wird die Prüfung als
unvollständig gekennzeichnet. Bereits erkannte Updates bleiben sichtbar, beispielsweise als
`7 erkannt; Prüfung unvollständig`. Nicht bewertete Pakete und die jeweiligen Gründe sowie fehlende
Repository-Caches werden separat aufgeführt. Ohne erkannte Updates bleibt bei unvollständiger
Prüfung die Gesamtzahl unbekannt; es wird nicht behauptet, dass keine Updates verfügbar sind.

Die lesenden Abfragen von `system.config` und `system.repositories` haben jeweils ein Zeitlimit
von 30 Sekunden. Zeitüberschreitungen, Aufruffehler, Ausgabelimits und ungültige Antworten werden
von tatsächlich fehlenden Cache-Inhalten unterschieden. Betreffen nicht verfügbare Repository-Daten
viele Pakete, wird deren Anzahl zusammengefasst, statt für jedes Paket denselben Hinweis auszugeben.
Andere Gründe wie Vorabversionen bleiben einzeln sichtbar. Rohe Fehlermeldungen aus den
Datenbankabfragen werden nicht veröffentlicht, da sie sensible Verbindungsdaten enthalten könnten.

## Quellcode und Sicherheit prüfen

Der ausgeführte Code liegt vollständig offen im Branch
[`feat/windows-diagnostics`](https://github.com/Gaspode69/ioBroker/tree/feat/windows-diagnostics).
Wer Sicherheitsbedenken hat, kann ihn vor dem Test direkt auf GitHub oder nach dem Klonen lokal
einsehen.

Die wichtigsten Dateien sind:

- [`install/windows/diagWindows.js`](../install/windows/diagWindows.js): Hauptprogramm und Windows-Abfragen
- [`install/windows/diagWindowsLogs.js`](../install/windows/diagWindowsLogs.js): begrenzte Analyse der ioBroker-Logs
- [`install/windows/diagWindowsLogExamples.js`](../install/windows/diagWindowsLogExamples.js): Auswahl repräsentativer Fehler mit kurzem Kontext
- [`install/windows/diagWindowsPrivacy.js`](../install/windows/diagWindowsPrivacy.js): Maskierung von SQL-Datenwerten, erkannten Standortdaten und Google-Standort-Nutzerkennungen
- [`install/windows/diagWindowsSupport.js`](../install/windows/diagWindowsSupport.js): Zuordnung aktueller Prozesse, Pagefile-Darstellung und Cache-Auswertung
- [`install/windows/diagWindowsNpm.js`](../install/windows/diagWindowsNpm.js): gezielte Auswertung problematischer npm-Abhängigkeitszweige
- [`lib-npx/installSetup.js`](../lib-npx/installSetup.js): spätere Einbindung des Befehls `iob diag`
- [`test/windowsDiag.test.js`](../test/windowsDiag.test.js): grundlegende Windows-Tests
- [`test/windowsDiagIntegration.test.js`](../test/windowsDiagIntegration.test.js): Integrationstest mit kontrollierten Antworten
- [`test/windowsDiagLogs.test.js`](../test/windowsDiagLogs.test.js): Tests der Logauswertung und Lesebegrenzungen
- [`test/windowsDiagSupport.test.js`](../test/windowsDiagSupport.test.js): Prozess-, Pagefile-, Unicode- und Cache-Tests
- [`test/windowsDiagNpm.test.js`](../test/windowsDiagNpm.test.js): Abhängigkeits- und Peer-Konflikte, einschließlich eines isolierten Offline-Tests mit npm

## Voraussetzungen

- eine vorhandene ioBroker-Installation unter Windows
- die **ioBroker Command Line** aus dem Windows-Startmenü
- Internetzugriff zum Klonen des Branches sowie gegebenenfalls für Windows-Update-Abfragen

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

Die Ausgabe enthält unter `diag version` eine eigene datumsbasierte Skriptversion, unabhängig von
der Installer- oder js-controller-Version. Der aktuelle Stand ist `2026-12-18.4`.
Bitte diese Angabe bei Rückmeldungen mit angeben.

Die als laufend angezeigte Controller-Version ist ausdrücklich als Host-Angabe gekennzeichnet.
Bei gleicher Basisversion, aber abweichenden Vorab-/Buildangaben lässt sich der genaue laufende Build
nicht sicher bestimmen. Die Diagnose fordert deshalb allein aufgrund dieser Abweichung keinen
Neustart an. Unterschiedliche Basisversionen werden weiterhin als prüfenswerte Abweichung angezeigt.

Die Controller-Statusabfrage darf bis zu 30 Sekunden dauern. Bei einem Timeout oder einer anderen
fehlgeschlagenen Abfrage bleibt der Controllerstatus unbekannt; die Diagnose zeigt den Grund und
überspringt davon abhängige Live-Abfragen. Das ist keine Aussage darüber, ob der Windows-Dienst
gestoppt ist. Dessen Status wird unabhängig angezeigt.

Windows-Ereignisabfragen zeigen für `System` und `Application` getrennt, ob die Abfrage erfolgreich
war. Null Treffer sind ein gültiges Ergebnis; Zugriffsfehler werden als `unavailable` mit einer
Fehlerkategorie angezeigt. Wenn nur ein Protokoll lesbar ist, werden die Zähler ausdrücklich als
Teilstichprobe ausgewiesen. Abgefragt werden höchstens 200 kritische/Fehler-Ereignisse je Protokoll
aus den letzten sieben Tagen.

Am Ende zeigt die Diagnose den Pfad des gespeicherten Berichts an, gefolgt von `IOBROKER DIAG COMPLETED`
(deutsch: `IOBROKER DIAG ABGESCHLOSSEN`) und einer Leerzeile. Ein unerwarteter Abbruch wird stattdessen
mit `IOBROKER DIAG FAILED` bzw. `IOBROKER DIAG FEHLGESCHLAGEN` angezeigt. Die Abschlussmeldung und die
Fortschrittsanzeigen stehen nur in der Konsole, nicht im Bericht. Wenn eine ältere Testversion das
Konsolenfenster bereits verbreitert hat, bitte für den nächsten Test ein neues Konsolenfenster öffnen.

IP-, IPv6- und MAC-Adressen werden
standardmäßig maskiert. Der Bericht kann trotzdem Benutzernamen, Hostnamen, Installationspfade,
Prozessnamen, Adapterkonfigurationen und Inhalte aus ioBroker-Logs enthalten. Er muss deshalb vor
einer Veröffentlichung vollständig auf persönliche oder sicherheitsrelevante Daten geprüft werden.

Der Bericht wird mit UTF-8-BOM gespeichert, damit auch PowerShell 5.1 und ältere Windows-Werkzeuge
die Zeichencodierung erkennen. Bei Zeichenfehlern in kopiertem Text bitte den gespeicherten Bericht
zum Vergleich öffnen. Tabellen verwenden portable ASCII-Rahmen.

Die Prozessliste trennt den Windows-Dienstwrapper vom Controller und berücksichtigt zugehörige
Kindprozesse. Jede PID zählt nur einmal. Die Working-Set-Summe enthält gemeinsam genutzte Seiten
und ist deshalb kein exklusiver physischer Speicherverbrauch. Fehlende Leserechte oder ein nicht
erkennbarer Controller werden als unvollständige Prozesszuordnung angezeigt. Die Daten sind eine
Momentaufnahme; kurzlebige oder vollständig abgekoppelte Prozesse lassen sich nicht immer zuordnen.

Adapternamen werden aus dem tatsächlich gestarteten Skript und seinen Instanzargumenten abgeleitet,
einschließlich zitierter Optionen, `--instance=<Nummer>` und älterer positionaler Instanzargumente.
Bei bereits dieser Installation zugeordneten Node-Prozessen mit allgemeiner Bezeichnung kann eine
eindeutige Adapter-/PID-Meldung aus den analysierten Logs den Namen ergänzen. Die Meldung muss
nach der aus Windows gelesenen Prozesserstellung und spätestens zur Momentaufnahme liegen.
Fehlende Erstellungszeiten, widersprüchliche Instanzen oder ein abweichendes bekanntes Adapterskript
verhindern diese Ergänzung. Logs fügen keine Prozesse zur Speichersumme hinzu. Hilfsprozesse können
anschließend den ergänzten Adapternamen als Herkunft anzeigen.

Hilfsprozesse werden mit ihrem Programmnamen und, soweit aus dem Prozessbaum erkennbar, dem
zugehörigen Adapter oder Controller angezeigt, beispielsweise `conhost.exe [web.0]`. Ohne eine
solche Zuordnung wird gegebenenfalls die Eltern-PID angegeben. Vollständige Kommandozeilen und
Programmpfade werden dafür nicht ausgegeben. Jeder Prozess bleibt nur einmal in der Speichersumme.

Bei npm-Abhängigkeitsproblemen enthält die Vollausgabe zusätzlich einen gezielten Auszug aus dem
logischen Abhängigkeitsbaum: betroffene Pakete und Versionen, zugehörige Abhängigkeitsketten und
deklarierte Versionsanforderungen, einschließlich Peer-Anforderungen. So können etwa unterschiedliche
Anforderungen zweier Pakete an dieselbe installierte Paketkopie nachvollzogen werden. Verschiedene
installierte Kopien desselben Pakets werden anhand ihrer internen Pfade getrennt bewertet.

Dafür wird einmal lokal `npm ls --all --long --json --offline --logs-max=0` ausgeführt, ohne Pakete zu
installieren oder zu ändern. Es gelten 30 Sekunden Zeitlimit und 30 MiB Ausgabelimit. Der Auszug ist auf
acht betroffene Pakete mit jeweils drei Ketten und zwölf Anforderungen begrenzt; verarbeitet werden
höchstens 50000 Knoten bis Tiefe 60. Erreichte Auszugslimits werden angezeigt. Fehlen die Metadaten,
bleibt die npm-Problemliste erhalten und der fehlende Kontext wird benannt. Die Zusammenfassung zeigt
weiterhin nur die Anzahl der Probleme.

Zusätzliche Paketbeschreibungen, Registry-URLs, freie Konfigurationsfelder und lokale Metadatenpfade
werden nicht in diesen Auszug übernommen. Anforderungen, die keine einfachen Versionsangaben sind,
werden durch einen Platzhalter ersetzt. Die bisherige Maskierung bleibt aktiv. Der Auszug zeigt
deklarierte Anforderungen und ist kein vollständiger Nachweis der Laufzeitkompatibilität.

Die Logauswertung zählt passende Controller-Prozessstartmeldungen und dedupliziert identische,
datierte Einträge über Dateigrenzen hinweg. Gleichzeitige Wiederholungen innerhalb einer Datei
bleiben erhalten. Speicherlimits für Deduplizierung und Ereignisse werden bei Erreichen angezeigt.
Compact-Instanzstarts ohne eigenen Prozess sind keine Prozessstartmeldungen.

Die Vollausgabe enthält alle gespeicherten Fehlergruppen, die in den letzten 24 Stunden vor Beginn
der Loganalyse aufgetreten sind. Sind das weniger als zwanzig Gruppen, ergänzen die jüngsten älteren
Gruppen auf zwanzig, soweit vorhanden. Auch bei mehr als zwanzig aktuellen Gruppen werden alle
angezeigt, innerhalb der unten genannten Ressourcen- und Lesegrenzen. Wiederholungen derselben
Meldung werden instanzübergreifend gruppiert und mit dem jüngsten Beispiel samt Dateiname und
Zeitstempel angezeigt, neueste Gruppe zuerst. Die Häufigkeiten und Gesamtzähler gelten für den
gesamten analysierten Zeitraum. Fehler ohne auswertbaren Zeitstempel oder mit zukünftigem
Zeitstempel werden nicht als Beispiele ausgewählt. Die Anzahl gespeicherter, aber nicht angezeigter
Fehlergruppen wird genannt. Sind keine Fehlerbeispiele vorhanden, wird das ausdrücklich angezeigt.
Für die Gruppierung wird der Absender mit PID entfernt; unterschiedliche Zahlen oder Pfade innerhalb
einer Fehlermeldung bleiben unterscheidbar. Höchstens fünf betroffene Instanzen werden je Gruppe genannt.

Zum Beispiel gehören bis zu drei vorausgehende Zeilen derselben Instanz/PID innerhalb von zehn
Sekunden sowie bis zu fünf folgende Stackzeilen. Dadurch kann etwa eine konkrete Warnung zum fehlenden
Paket vor einer pauschalen Plugin-Fehlermeldung sichtbar werden. Unpräfixierte Stackzeilen werden nur
direkt an die vorhergehende Meldung angehängt. Kontext wird nicht über Dateigrenzen oder bekannte
Prozesswechsel hinweg übernommen und ist kein Beweis für einen ursächlichen Zusammenhang.

Vom Controller mit `Caught by controller[n]:` weitergereichte Fehler werden anhand ihres Inhalts
erkannt. Nachfolgende Fehler- und Stackzeilen bleiben beim Beispiel derselben Weiterleitung;
unterschiedliche Indizes und gewöhnliche Host-Meldungen erhalten getrennten Kontext.

Die Auswahl speichert höchstens 1000 Fehlergruppen und 256 Kontextquellen je Datei. Eine neue
Fehlergruppe jenseits der Speichergrenze verdrängt bei neuerem Auftreten die älteste gespeicherte
Gruppe. Häufigkeiten können an dieser Grenze unvollständig sein; die Begrenzung wird angezeigt. Jede
Zeile ist auf 1000 Zeichen begrenzt. Erreichte Grenzen werden angezeigt. Die bestehende Maskierung
wird vor dem Kürzen angewendet, damit auch lange Zeilen keine angeschnittenen unmaskierten IP-Adressen
enthalten. `--unmask` gilt weiterhin. Die Zusammenfassung erhält keine Fehlertexte. Die bisherigen
Fehler-/Warnungszähler bleiben unverändert; separat protokollierte Stackzeilen können darin weiterhin
mitzählen, während sie im Beispiel als Kontext erscheinen.

Zusätzlich zu IP-/MAC-Adressen werden erkannte numerische Standortwerte hinter `lat`, `latitude`,
`lon`, `long` und `longitude` in JSON-/Zuweisungsform maskiert. In erkannten SQL-Statements
(`INSERT`, `REPLACE`, `UPDATE`, `DELETE`, `SELECT`) werden Datenliterale unabhängig vom
Datenpunkt durch `<SQLValue>` ersetzt: Texte, Zahlen einschließlich IDs und Zeitstempeln sowie
Wahrheitswerte und NULL. Tabellen-/Spaltennamen und Statement-Struktur bleiben erkennbar.
Anführungszeichen, maskierte Anführungszeichen und Semikolons innerhalb von Textwerten werden
berücksichtigt. Auch wiederholte Werte in MySQL-Meldungen `Duplicate entry ... for key ...` werden
maskiert; Fehlerart und Schlüsselname bleiben erhalten. Nutzerkennungen unter
`google-sharedlocations2.<Instanz>.users` werden ebenfalls ersetzt.
Das gilt sowohl für Fehlerbeispiele als auch für die letzten Logzeilen und wird vor dem Kürzen
angewendet. Beliebige freie Logtexte können weiterhin persönliche Daten enthalten; die Erkennung
ist keine vollständige Anonymisierung. `--unmask` zeigt auch diese Werte im Klartext.

Die letzten 25 Logzeilen werden anhand ihrer Zeitstempel über alle analysierten Dateien einschließlich
gzip-Archiven zusammengestellt und chronologisch ausgegeben. Ein kurzes aktuelles Log wird damit aus
vorherigen Dateien ergänzt. Die vorhandene Überlappungserkennung vermeidet doppelte Einträge;
zugehörige Folgezeilen bleiben erhalten. Es gelten weiterhin die ausgewiesenen Stichproben- und
Lesegrenzen der Loganalyse. Dieser Abschnitt ist unabhängig vom 24-Stunden-Fenster der Fehlerbeispiele.

Vom Controller ausdrücklich gemeldete Restart-Loops und zeitliche Auffälligkeiten werden getrennt
angezeigt. Die Heuristik sucht mindestens fünf Starts derselben Instanz auf demselben Host innerhalb
von fünf Minuten. Die erste Minute nach einem Controllerstart wird ausgenommen. Aktuell bekannte
Zeitpläne, einmalige Starts und geplante Neustarts werden ausgenommen. Dafür werden höchstens zehn
Instanzkonfigurationen mit insgesamt zehn Sekunden Zeitbudget gelesen. Fehlende Konfigurationen
bleiben unbewertet. Historische Konfigurationen und Absichten sind aus diesen Daten nicht beweisbar;
ein Verdacht ist kein bestätigter Loop und null Meldungen schließen Loops nicht aus.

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
