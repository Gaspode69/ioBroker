# Changelog for Windows-Installer-NPX
## **WORK IN PROGRESS**
* Windows diagnostics 2026-12-18.4 identifies the official stable repository by its configured source URL instead of its display name, avoiding false warnings for renamed stable repositories while retaining warnings for beta and custom sources
* Windows diagnostics 2026-12-18.3 recognizes additional adapter invocation forms and labels already-owned generic Node processes from unambiguous log PID evidence after their creation time, including helper ancestry, without changing memory ownership
* Windows diagnostics 2026-12-18.2 masks data literals in recognized SQL statements regardless of datapoint, including values repeated in MySQL duplicate-entry errors; --unmask retains the complete output
* Windows diagnostics 2026-12-18.1 groups controller-forwarded stack lines with their error context and masks recognized location coordinates, SQL location values and Google shared-location user IDs unless --unmask is used
* Windows diagnostics 2026-12-18 includes all stored error groups seen in the last 24 hours and supplements older groups to at least 20 when available, newest first; occurrence counts cover the full analysed period
* Windows diagnostics 2026-12-17.5 shows the newest 20 grouped error examples from the preceding 24 hours and collects the last 25 timestamped log lines across analysed files, including gzip archives and overlap deduplication
* Windows diagnostics 2026-12-17.4 distinguishes a stopped controller from an unavailable controller status when explaining skipped cached update checks
* Windows diagnostics 2026-12-17.3 balances error examples across adapter types, prioritizes the newest and most frequent errors, limits each type to two examples and reports omitted groups
* Windows diagnostics 2026-12-17.2 explicitly labels a stopped controller with no assigned processes in both full and summary reports
* Windows diagnostics 2026-12-17.1 ignores PID 0 reported by stopped services when identifying the wrapper, preventing Windows system processes from being included in ioBroker memory usage
* Windows diagnostics 2026-12-17 shows bounded representative log errors with nearby same-process context and stack lines, groups repeated messages across instances and masks complete rows before truncating them
* Windows diagnostics 2026-12-15 adds bounded dependency-branch and declared peer/dependency requirement excerpts for npm problems using local offline npm long JSON; full manifests, registry URLs and non-version specifications are omitted from the excerpt
* Windows diagnostics 2026-12-14.4 preserves cache query failure categories with bounded 30-second queries, groups packages affected by unavailable repository data and identifies helper processes by executable name and adapter/controller ancestry without printing command lines
* Windows diagnostics 2026-12-14.3 labels controller versions reported by the host and avoids restart advice for ambiguous prerelease/build differences; incomplete cached update checks retain detected update counts and list unassessed packages and reasons
* Windows diagnostics 2026-12-14.2 leaves console window/buffer dimensions unchanged to avoid introducing horizontal scrollbars and prints an explicit completion/failure message after the report path
* Windows diagnostics 2026-12-14.1 allows 30 seconds for the controller status query, preserves process failure details and reports unknown status instead of incorrectly claiming the Windows service is stopped
* Windows diagnostics 2026-12-14 distinguishes empty Windows event queries from failed queries and explicitly labels partial results for System/Application logs
* Windows diagnostics distinguishes the service wrapper from the controller using a live process snapshot, isolates installations and sums each process working set once
* Windows diagnostics deduplicates overlapping logs, validates controller lifecycle messages and reports timed restart suspicions separately from controller-reported loops, considering known schedules and controller starts
* Windows diagnostics uses explicit PowerShell encodings, portable table borders and UTF-8 reports with BOM for legacy Windows readers
* Windows diagnostics explains automatic pagefile management and separates unavailable data from an absent pagefile; adapter update checks now read cached repositories without refreshing caches or writing admin states
* Show console-only progress, including all live ioBroker queries, and replace each active step with its own completion time
* Windows diagnostics lists regular and optional Windows updates separately; only regular updates produce a pending-update warning
* Windows diagnostics masks IPv6 addresses and obtains the running controller version from the matching live host instead of historical or shortened startup logs
* Windows diagnostics now mirrors console output into a timestamped UTF-8 report in the installation's log directory, with a temporary-directory fallback; the report path appears only at the end of the console output
* Windows diagnostics no longer reports a historical controller version from logs as running when the controller is stopped
* Improved Windows diagnostics with bounded gzip log analysis, per-instance starts and confirmed restart loops, NUL-byte warnings, npm dependency/version checks and COM devices; checks inspired by Thomas Braun's Windows diag port
* Added `iob diag` for Windows with Linux-style system, ioBroker, service, network, log and summary diagnostics
* Extended Windows diagnostics with event logs, update/reboot status, service failures, ioBroker process and pagefile memory, physical disks, UDP ports, object/state counts and history usage

## 7.1.0 (2026-10-27)
* Windows: Added `iob docker`, which shows whether Docker is installed and its engine is running

## 7.0.0 (2026-10-01)
* Read the supported Node.js and npm versions from versions.json instead of hardcoding them
* Abort when the installed Node.js is not one of the supported versions
* Recommend npm 11, the version bundled with the now recommended Node.js 24

## 6.0.1 (2024-08-23)
* Windows: Fix service installation error on very slow PCs

## 6.0.0 (2024-08-10)
* Adjust a minimum Node.js version to 18 of the new main package which match to the minimum version of js-controller 6.0.x
* Rebuild Windows install logic to use the new installer script
* Windows: Ensure that git installations run without user interaction

## 5.1.2 (2024-05-23)
* Create the correct `controller.js` file on Windows to work with controller v6

## 5.0.0 (2023-09-14)
* Adjust a minimum Node.js version to 16.13 for new installations which match to the minimum version of js-controller 5.0.x

## 4.3.4 (2023-04-20)
* Handle restart properly in iob.bat and iobroker.bat for Windows

## 4.3.1 (2023-02-27)
* Optimize Windows installation

## 4.3.0 (2023-02-27)
* Also create Start-menu entries for Windows installation
* Add option to specify the Windows service name for Windows installation

## 4.2.2 (2023-01-14)
* Optimize Windows installer script
* Do JSONL DB compression earlier in the Windows installer flow

## 4.2.1 (2022-12-22)
* Caught some errors when executed in the wrong directory on Windows

## 4.2.0 (2022-12-09)
* Sync Windows installer with Linux installer
* Add Windows Fixer to compress JSONL databases

## 4.1.11 (2022-05-25)
* Made the parameters call list longer

## 4.1.10 (2022-05-23)
* Start/stop service by calling `iob.bat start/stop`

## 4.1.9 (2022-05-23)
* Stop service before fix and then start service again

## 4.1.7 (2022-05-23)
* ioBroker stopped now before fix

## 4.1.5 (2022-05-22)
* Added support for Windows: `iob fix`

## 4.1.4 (2022-05-22)
* Allowed to install on Linux too

## 4.0.3 (2022-05-22)
* Corrected fixer

## 4.0.2 (2022-05-22)
* Activate Windows as npx installer again
