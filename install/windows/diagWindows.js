'use strict';

// Windows counterpart of diag.sh. This file is copied into the ioBroker installation
// directory by the Windows installer/fixer and is invoked by "iob diag".

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { format } = require('node:util');
const { isIP } = require('node:net');
const { getLogFiles: findLogFiles, analyseLogs, classifyRapidStarts } = require('./diagWindowsLogs');
const { analyseNpmTree } = require('./diagWindowsNpm');
const { maskLocationData } = require('./diagWindowsPrivacy');
const { selectIobProcesses, pagefileDescription, portableTable, cachedUpdates, nonStableRepositories, windowsEventScript, controllerStatus, compareControllerVersions, parseObjectQuery } = require('./diagWindowsSupport');

const VERSION = '2026-12-18.4';
const TIMEOUT = 15000;
const STATUS_TIMEOUT = 30000;
const CACHE_QUERY_TIMEOUT = 30000;
const rawArgs = process.argv.slice(3); // iob.bat also passes the "diag" command
const args = rawArgs.filter(arg => arg !== '--allow-root');
const german = args.includes('--de');
const unmasked = args.includes('--unmask');
const summaryOnly = args.some(arg => ['--summary', '--short', '--zusammenfassung', '--kurz', '-s', '-k'].includes(arg));

// Leave the caller's window and scrollback buffer untouched. A wider buffer
// creates a horizontal scrollbar in classic consoles. The report file provides
// the complete output independently of the terminal's scrollback capacity.

const text = {
    title: german ? 'ioBroker Diagnose' : 'ioBroker Diagnosis',
    base: german ? 'BASISSYSTEM' : 'BASE SYSTEM',
    time: german ? 'ZEIT UND ZEITZONEN' : 'TIME AND TIMEZONES',
    user: german ? 'BENUTZER' : 'USER',
    memory: german ? 'ARBEITSSPEICHER UND PROZESSE' : 'MEMORY AND PROCESSES',
    storage: german ? 'DATENTRAEGER UND DATEISYSTEM' : 'STORAGE AND FILESYSTEM',
    physicalStorage: german ? 'PHYSISCHE DATENTRAEGER' : 'PHYSICAL STORAGE',
    windowsHealth: german ? 'WINDOWS-EREIGNISSE UND DIENSTE' : 'WINDOWS EVENTS AND SERVICES',
    windowsUpdates: 'WINDOWS UPDATE',
    node: 'NODE.JS INSTALLATION',
    iob: 'IOBROKER INSTALLATION',
    iobMemory: german ? 'IOBROKER-PROZESSE UND AUSLAGERUNGSDATEI' : 'IOBROKER PROCESSES AND PAGEFILE',
    data: german ? 'OBJEKTE, STATES UND HISTORY' : 'OBJECTS, STATES AND HISTORY',
    service: 'IOBROKER SERVICE',
    ports: german ? 'LAUSCHENDE PORTS' : 'LISTENING PORTS',
    logs: 'LOG ANALYSIS',
    logTail: german ? 'LETZTE 25 LOGZEILEN' : 'LAST 25 LOG LINES',
    summary: german ? 'ZUSAMMENFASSUNG' : 'SUMMARY',
};

function l(english, germanText) {
    return german ? germanText : english;
}

function usage() {
    console.log(german ? 'ioBroker Diagnose fuer Windows' : 'ioBroker diagnostics for Windows');
    console.log('');
    console.log('Usage: iob diag [OPTIONS]');
    console.log('');
    console.log('  --de                         Deutsche Ausgabe');
    console.log('  --unmask                     Show otherwise masked values');
    console.log('  --summary, --short, -s       Show summary only');
    console.log('  --zusammenfassung, --kurz, -k  Alias for --summary');
    console.log('  -h, --help                   Show this help');
    console.log('');
    console.log(l('Output is also saved as log/iob-diag-<timestamp>-<pid>.txt.', 'Die Ausgabe wird zusätzlich als log/iob-diag-<Zeitstempel>-<PID>.txt gespeichert.'));
}

if (args.includes('-h') || args.includes('--help')) {
    usage();
    process.exit(0);
}

const knownArgs = new Set([
    '--de', '--unmask', '--summary', '--short', '--zusammenfassung', '--kurz', '-s', '-k',
]);
const unknown = args.find(arg => !knownArgs.has(arg));
if (unknown) {
    console.error(`${german ? 'Unbekannte Option' : 'Unknown option'}: ${unknown}`);
    usage();
    process.exit(1);
}

function findRootDir() {
    const candidates = [__dirname, process.cwd(), path.resolve(__dirname, '..', '..')];
    return candidates.find(candidate =>
        fs.existsSync(path.join(candidate, 'iobroker-data')) ||
        fs.existsSync(path.join(candidate, 'node_modules', 'iobroker.js-controller')),
    ) || __dirname;
}

const rootDir = findRootDir();
const controllerCli = path.join(rootDir, 'node_modules', 'iobroker.js-controller', 'iobroker.js');
const hostName = os.hostname();
const userName = os.userInfo().username;

function run(command, commandArgs, options = {}) {
    const result = spawnSync(command, commandArgs, {
        cwd: options.cwd || rootDir,
        encoding: 'utf8',
        timeout: options.timeout || TIMEOUT,
        windowsHide: true,
        maxBuffer: options.maxBuffer || 10 * 1024 * 1024,
    });
    return {
        ok: !result.error && result.status === 0,
        stdout: (result.stdout || '').trim(), stderr: (result.stderr || '').trim(),
        timedOut: result.error?.code === 'ETIMEDOUT',
        errorCode: result.error ? (result.error.code || 'PROCESS_ERROR') : null,
        exitCode: result.status, signal: result.signal || null,
    };
}

function powershell(script, timeout) {
    const utf8Script = '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' +
        '$OutputEncoding = [Console]::OutputEncoding; ' + script;
    // UTF-16LE EncodedCommand also preserves Unicode paths independently of the
    // calling shell's codepage. Output remains explicitly UTF-8, including pipes.
    return run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(utf8Script, 'utf16le').toString('base64')], { timeout });
}

function powershellJson(script, fallback, timeout) {
    const result = powershell(`& { ${script} } | ConvertTo-Json -Compress -Depth 6`, timeout);
    if (!result.ok || !result.stdout) {
        return fallback;
    }
    try {
        return JSON.parse(result.stdout);
    } catch {
        return fallback;
    }
}

function iob(commandArgs, timeout = TIMEOUT) {
    if (!fs.existsSync(controllerCli)) {
        return { ok: false, stdout: '', stderr: 'js-controller CLI not found' };
    }
    return run(process.execPath, [controllerCli, ...commandArgs], { timeout, maxBuffer: 30 * 1024 * 1024 });
}

function npmVersion(tool) {
    return npmCommand(tool, ['--version']);
}

function getCachedUpdates() {
    const queryFailures = [];
    const readObject = id => {
        const result = parseObjectQuery(iob(['object', 'get', id], CACHE_QUERY_TIMEOUT));
        if (result.failure) queryFailures.push({ object: id, ...result.failure });
        return result.value;
    };
    const config = readObject('system.config');
    const repositories = readObject('system.repositories');
    const installed = {};
    try {
        for (const name of fs.readdirSync(path.join(rootDir, 'node_modules'))) {
            if (!/^iobroker\.[a-z0-9_-]+$/i.test(name)) continue;
            const version = packageVersion(name);
            if (version) installed[name.slice('iobroker.'.length)] = version;
        }
    } catch { /* Missing installation: leave update status unknown. */ }
    const sources = repositories?.native?.repositories;
    const active = config?.common?.activeRepo;
    return { ...cachedUpdates(sources, active, installed), nonStableRepositories: nonStableRepositories(sources, active), queryFailures };
}

function npmCommand(tool, commandArgs, timeout = TIMEOUT, maxBuffer) {
    const candidates = [path.dirname(process.execPath)];
    if (process.platform === 'win32') {
        const found = powershell(`Get-Command '${tool}.cmd' -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source }`);
        if (found.ok) candidates.push(...found.stdout.split(/\r?\n/).map(file => path.dirname(file)));
    }
    for (const directory of candidates) {
        const cli = path.join(directory, 'node_modules', 'npm', 'bin', `${tool}-cli.js`);
        if (fs.existsSync(cli)) return run(process.execPath, [cli, ...commandArgs], { timeout, maxBuffer });
    }
    return { ok: false, stdout: '', stderr: `${tool} CLI not found` };
}

function getNpmTree() {
    if (!fs.existsSync(path.join(rootDir, 'node_modules'))) return null;
    const result = npmCommand('npm', ['ls', '--all', '--long', '--json', '--offline', '--logs-max=0', '--prefix', rootDir], 30000, 30 * 1024 * 1024);
    try {
        if (result.timedOut || result.errorCode || result.signal) return null;
        const tree = JSON.parse(result.stdout);
        if (!tree || typeof tree !== 'object' || Array.isArray(tree)) return null;
        // npm exits with code 1 for dependency problems, but still returns useful JSON.
        if (!Array.isArray(tree.problems) && !result.ok) return null;
        return analyseNpmTree(tree);
    } catch {
        return null;
    }
}

function getSerialDevices() {
    const result = powershellJson(
        "$devices = @(Get-CimInstance Win32_PnPEntity -Filter \"Name LIKE '%(COM%'\" -ErrorAction Stop | Select-Object Name,Status); " +
        '[pscustomobject]@{ Devices = $devices }',
        null,
        15000,
    );
    return result ? asArray(result.Devices) : null;
}

function mask(value) {
    let result = String(value == null ? '' : value);
    if (unmasked) {
        return result;
    }
    result = maskLocationData(result);
    result = result.replace(/[0-9a-f:.]+(?:%[0-9a-z_.~-]+)?/gi, candidate => {
        const address = candidate.replace(/\.+$/, '');
        if (isIP(address.split('%')[0]) !== 6 || address === '::' || address === '::1') return candidate;
        return '<IPv6>' + candidate.slice(address.length);
    });
    result = result.replace(/\b(?!127\.0\.0\.1\b)(?!0\.0\.0\.0\b)(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}\b/g, '$1.xxx');
    result = result.replace(/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, '<MAC>');
    return result;
}

function localControllerVersion(hostsOutput) {
    let hostname = hostName;
    try {
        const config = JSON.parse(fs.readFileSync(path.join(rootDir, 'iobroker-data', 'iobroker.json'), 'utf8'));
        if (typeof config.system?.hostname === 'string' && config.system.hostname.trim()) hostname = config.system.hostname.trim();
    } catch {
        // Without a configured name, only accept the operating system's hostname.
    }
    for (const row of hostsOutput.split(/\r?\n/)) {
        const match = /^\s*(\S+)\s+.*\(version:\s*([^,\s)]+),\s*hostname:\s*([^,\s)]+)\s*,\s*(alive|dead)\b/i.exec(row);
        if (match && match[4].toLowerCase() === 'alive' &&
            match[1].toLowerCase() === hostname.toLowerCase() && match[3].toLowerCase() === hostname.toLowerCase() &&
            /^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i.test(match[2])) return match[2];
    }
    return null;
}

function createReport() {
    const original = Object.fromEntries(['log', 'warn', 'error'].map(method => [method, console[method].bind(console)]));
    const filename = `iob-diag-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.txt`;
    const tempDir = path.join(os.tmpdir(), 'iobroker-diag');
    const hasInstallation = fs.existsSync(path.join(rootDir, 'iobroker-data')) || fs.existsSync(controllerCli);
    const directories = hasInstallation ? [path.join(rootDir, 'log'), tempDir] : [tempDir];
    let handle;
    let reportPath;
    for (const directory of directories) {
        try {
            fs.mkdirSync(directory, { recursive: true });
            reportPath = path.join(directory, filename);
            handle = fs.openSync(reportPath, 'wx', 0o600);
            // Legacy Windows tools otherwise guess ANSI when opening UTF-8 files.
            fs.writeSync(handle, '\uFEFF');
            break;
        } catch {
            if (handle != null) {
                try { fs.closeSync(handle); } catch { /* Continue with fallback. */ }
                handle = undefined;
            }
            reportPath = undefined;
        }
    }
    if (handle == null) {
        original.error(l('WARNING: Could not create a diagnostic report file; output is console-only.', 'WARNUNG: Die Ergebnisdatei konnte nicht angelegt werden; Ausgabe nur in der Konsole.'));
        return { close() {} };
    }

    function close(announce = false) {
        for (const method of Object.keys(original)) console[method] = original[method];
        if (handle != null) {
            const opened = handle;
            handle = undefined;
            fs.closeSync(opened);
            if (announce) original.log(l(`Diagnostic report: ${reportPath}`, `Diagnosebericht: ${reportPath}`));
        }
    }
    for (const method of Object.keys(original)) {
        console[method] = (...values) => {
            original[method](...values);
            if (handle == null) return;
            try {
                fs.writeSync(handle, format(...values) + '\n');
            } catch {
                close();
                original.error(l('WARNING: Writing the diagnostic report failed; output continues in the console.', 'WARNUNG: Schreiben der Ergebnisdatei fehlgeschlagen; die Konsolenausgabe läuft weiter.'));
            }
        };
    }
    if (hasInstallation && path.dirname(reportPath) === tempDir) {
        console.warn(l('The installation log directory is not writable; the report is saved in the temporary directory.', 'Das Logverzeichnis der Installation ist nicht beschreibbar; der Bericht wird im temporären Verzeichnis gespeichert.'));
    }
    return { close: () => close(true) };
}

function heading(label) {
    console.log(`\n*** ${label} ***`);
}

function line(label, value) {
    console.log(`${label.padEnd(22)}: ${mask(value)}`);
}

function formatBytes(bytes) {
    if (!Number.isFinite(Number(bytes))) {
        return 'unknown';
    }
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let value = Number(bytes);
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    return `${value.toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

function formatDuration(seconds) {
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return `${days}d ${hours}h ${minutes}m`;
}

function localizedBoolean(value) {
    if (String(value).toLowerCase() === 'true') return l('yes', 'ja');
    if (String(value).toLowerCase() === 'false') return l('no', 'nein');
    return value || l('unknown', 'unbekannt');
}

function localizedServiceValue(value) {
    const translations = { Running: 'Läuft', Stopped: 'Gestoppt', Automatic: 'Automatisch', Manual: 'Manuell', Disabled: 'Deaktiviert' };
    return german ? (translations[value] || value) : value;
}

function backupDescription(value) {
    if (!value) return l('none found', 'keins gefunden');
    return german
        ? `vor ${value.ageDays} Tag${value.ageDays === 1 ? '' : 'en'} (${value.name})`
        : `${value.ageDays} day(s) ago (${value.name})`;
}

function asArray(value) {
    if (value == null) return [];
    return Array.isArray(value) ? value : [value];
}

function readDotEnv() {
    const envPath = path.join(rootDir, '.env');
    if (!fs.existsSync(envPath)) return {};
    const values = {};
    for (const row of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
        const match = row.match(/^\s*([^#=]+?)\s*=\s*(.*)\s*$/);
        if (match) values[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
    }
    return values;
}

function envValue(values, name) {
    const match = Object.entries(values).find(([key]) => key.toLowerCase() === name.toLowerCase());
    return match ? match[1] : undefined;
}

function readVersions() {
    for (const candidate of [path.join(rootDir, 'versions.json'), path.resolve(__dirname, '..', '..', 'versions.json')]) {
        try {
            return JSON.parse(fs.readFileSync(candidate, 'utf8'));
        } catch {
            // Try the next location.
        }
    }
    return {};
}

function packageVersion(packageName) {
    try {
        return JSON.parse(fs.readFileSync(path.join(rootDir, 'node_modules', packageName, 'package.json'), 'utf8')).version;
    } catch {
        return null;
    }
}

function getService() {
    const configuredName = envValue(readDotEnv(), 'iobServiceName') || 'ioBroker';
    const escapedName = configuredName.replace(/'/g, "''");
    const result = powershellJson(
        `$s = Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq '${escapedName}' -or ` +
        `$_.Name -eq '${escapedName.toLowerCase()}.exe' -or $_.DisplayName -eq '${escapedName}' } | Select-Object -First 1; ` +
        "if ($s) { $s | Select-Object Name,DisplayName,@{n='State';e={$_.Status.ToString()}},@{n='StartMode';e={$_.StartType.ToString()}} }",
        null,
    );
    if (result?.Name) {
        const name = result.Name.replace(/'/g, "''");
        const details = powershellJson(`Get-CimInstance Win32_Service -ErrorAction Stop | Where-Object { $_.Name -eq '${name}' } | Select-Object ProcessId,PathName`, null);
        if (details) Object.assign(result, details);
    }
    return { configuredName, details: result };
}

function getBaseInfo() {
    const windows = powershellJson(
        "$w = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'; " +
        "$w | Select-Object @{n='Caption';e={$_.ProductName}},@{n='Version';e={$_.DisplayVersion}}," +
        "@{n='BuildNumber';e={\"$($_.CurrentBuild).$($_.UBR)\"}},InstallDate",
        {},
    );
    const computer = powershellJson(
        "$c = Get-ItemProperty 'HKLM:\\HARDWARE\\DESCRIPTION\\System\\BIOS'; " +
        "$c | Select-Object SystemManufacturer,SystemProductName,@{n='SystemType';e={$env:PROCESSOR_ARCHITECTURE}}",
        {},
    );
    computer.Manufacturer = computer.Manufacturer || computer.SystemManufacturer;
    computer.Model = computer.Model || computer.SystemProductName;
    if (Number.parseInt(windows.BuildNumber, 10) >= 22000 && /^Windows 10\b/.test(windows.Caption || '')) {
        windows.Caption = windows.Caption.replace(/^Windows 10\b/, 'Windows 11');
    }
    return { windows, computer };
}

function getDisks() {
    return asArray(powershellJson(
        "[System.IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and $_.DriveType -eq 'Fixed' } | " +
        "Select-Object @{n='DeviceID';e={$_.Name.TrimEnd('\\')}},@{n='VolumeName';e={$_.VolumeLabel}}," +
        "@{n='FileSystem';e={$_.DriveFormat}},@{n='Size';e={$_.TotalSize}},@{n='FreeSpace';e={$_.AvailableFreeSpace}}",
        [],
    ));
}

function getTopProcesses() {
    return asArray(powershellJson(
        'Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 Name,Id,WorkingSet64,CPU',
        [],
    ));
}

function getWindowsEvents() {
    return powershellJson(windowsEventScript(), null, 20000);
}

function getStoppedAutomaticServices() {
    const script = [
        "Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Status -ne 'Running' -and $_.StartType -eq 'Automatic' }",
        "Select-Object -First 20 Name,DisplayName,@{n='Status';e={$_.Status.ToString()}},@{n='StartType';e={$_.StartType.ToString()}}",
    ].join(' | ');
    return asArray(powershellJson(script, [], 15000));
}

function getWindowsUpdates() {
    const script = [
        'try {',
        '  $session = New-Object -ComObject Microsoft.Update.Session',
        '  $searcher = $session.CreateUpdateSearcher()',
        "  $result = $searcher.Search('IsInstalled=0 and IsHidden=0')",
        '  $regular = @(); $optional = @()',
        '  for ($i = 0; $i -lt $result.Updates.Count; $i++) {',
        '    $update = $result.Updates.Item($i)',
        // Some optional drivers have BrowseOnly=false, but are not automatically selected.
        '    if ($update.BrowseOnly -eq $true -or ($update.AutoSelectOnWebSites -eq $false -and $update.IsMandatory -ne $true)) { $optional += $update } else { $regular += $update }',
        '  }',
        '  [pscustomobject]@{',
        '    Available = $true',
        '    Regular = [pscustomobject]@{',
        '      Count = $regular.Count',
        '      RebootRequired = @($regular | Where-Object RebootRequired).Count -gt 0',
        '      Titles = @($regular | Select-Object -First 10 -ExpandProperty Title)',
        '    }',
        '    Optional = [pscustomobject]@{',
        '      Count = $optional.Count',
        '      RebootRequired = @($optional | Where-Object RebootRequired).Count -gt 0',
        '      Titles = @($optional | Select-Object -First 10 -ExpandProperty Title)',
        '    }',
        '  }',
        '} catch { [pscustomobject]@{ Available = $false; Error = $_.Exception.Message } }',
    ].join('\n');
    return powershellJson(script, null, 45000);
}

function getRebootReasons() {
    const script = [
        '$reasons = @()',
        "if (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending') { $reasons += 'Component Based Servicing' }",
        "if (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired') { $reasons += 'Windows Update' }",
        "$pending = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager' -Name PendingFileRenameOperations -ErrorAction SilentlyContinue).PendingFileRenameOperations",
        "if ($pending) { $reasons += 'Pending file rename operations' }",
        '$reasons',
    ].join('; ');
    return asArray(powershellJson(script, [], 10000));
}

function getPhysicalDisks() {
    const script = [
        '$disks = @()',
        'try { $disks = @(Get-PhysicalDisk -ErrorAction Stop | Select-Object FriendlyName,MediaType,HealthStatus,OperationalStatus,Size) } catch {}',
        '$disks',
    ].join('; ');
    return asArray(powershellJson(script, [], 15000));
}

function getPagefiles() {
    const script = [
        '$configured = @(); $configuredAvailable = $false; $usageAvailable = $false; $automatic = $null',
        "try { $configured = @((Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management' -Name PagingFiles -ErrorAction Stop).PagingFiles); $configuredAvailable = $true } catch {}",
        '$usage = @()',
        'try { $usage = @(Get-CimInstance Win32_PageFileUsage -ErrorAction Stop | Select-Object Name,AllocatedBaseSize,CurrentUsage,PeakUsage); $usageAvailable = $true } catch {}',
        'try { $automatic = (Get-CimInstance Win32_ComputerSystem -ErrorAction Stop).AutomaticManagedPagefile } catch {}',
        '[pscustomobject]@{ Configured = $configured; Usage = $usage; AutomaticManaged = $automatic; ConfiguredAvailable = $configuredAvailable; UsageAvailable = $usageAvailable }',
    ].join('; ');
    return powershellJson(script, { Configured: [], Usage: [] }, 15000);
}

function getPorts() {
    const script = 'Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ' +
        'Sort-Object LocalPort | Select-Object LocalAddress,LocalPort,OwningProcess,@{n="Process";e={(Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName}}';
    const fromPowerShell = asArray(powershellJson(script, []));
    if (fromPowerShell.length) return fromPowerShell;

    // Get-NetTCPConnection may require rights which a regular ioBroker user does not have.
    const netstat = powershell('netstat.exe -ano -p tcp');
    if (!netstat.ok) return [];
    const processes = new Map(asArray(powershellJson(
        "Get-Process | Select-Object Id,@{n='Process';e={$_.ProcessName}}",
        [],
    )).map(item => [String(item.Id), item.Process]));
    const result = [];
    for (const row of netstat.stdout.split(/\r?\n/)) {
        const fields = row.trim().split(/\s+/);
        if (fields.length < 5 || fields[0].toUpperCase() !== 'TCP' || !/:0$/.test(fields[2])) continue;
        const local = fields[1];
        const separator = local.lastIndexOf(':');
        if (separator < 0) continue;
        const pid = fields[4];
        result.push({
            LocalAddress: local.slice(0, separator).replace(/^\[|\]$/g, ''),
            LocalPort: local.slice(separator + 1),
            OwningProcess: pid,
            Process: processes.get(pid) || '',
        });
    }
    return result.sort((a, b) => Number(a.LocalPort) - Number(b.LocalPort));
}

function getUdpEndpoints() {
    const fromPowerShell = asArray(powershellJson(
        'Get-NetUDPEndpoint -ErrorAction SilentlyContinue | Sort-Object LocalPort | ' +
        'Select-Object LocalAddress,LocalPort,OwningProcess,@{n="Process";e={(Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName}}',
        [],
        15000,
    ));
    if (fromPowerShell.length) return uniqueEndpoints(fromPowerShell);

    const netstat = powershell('netstat.exe -ano -p udp');
    if (!netstat.ok) return [];
    const processes = new Map(asArray(powershellJson(
        "Get-Process | Select-Object Id,@{n='Process';e={$_.ProcessName}}",
        [],
    )).map(item => [String(item.Id), item.Process]));
    const result = [];
    for (const row of netstat.stdout.split(/\r?\n/)) {
        const fields = row.trim().split(/\s+/);
        if (fields.length < 4 || fields[0].toUpperCase() !== 'UDP') continue;
        const local = fields[1];
        const separator = local.lastIndexOf(':');
        if (separator < 0) continue;
        const pid = fields[3];
        result.push({
            LocalAddress: local.slice(0, separator).replace(/^\[|\]$/g, ''),
            LocalPort: local.slice(separator + 1),
            OwningProcess: pid,
            Process: processes.get(pid) || '',
        });
    }
    return uniqueEndpoints(result).sort((a, b) => Number(a.LocalPort) - Number(b.LocalPort));
}

function uniqueEndpoints(endpoints) {
    const seen = new Set();
    return endpoints.filter(endpoint => {
        const key = `${endpoint.LocalAddress}|${endpoint.LocalPort}|${endpoint.OwningProcess}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function latestBackup() {
    const backupDir = path.join(rootDir, 'backups');
    if (!fs.existsSync(backupDir)) return null;
    const files = fs.readdirSync(backupDir, { withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => ({ name: entry.name, stat: fs.statSync(path.join(backupDir, entry.name)) }))
        .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    if (!files.length) return null;
    return { name: files[0].name, ageDays: Math.floor((Date.now() - files[0].stat.mtimeMs) / 86400000) };
}

function databaseFiles() {
    const dataDir = path.join(rootDir, 'iobroker-data');
    if (!fs.existsSync(dataDir)) return [];
    return fs.readdirSync(dataDir, { withFileTypes: true })
        .filter(entry => entry.isFile() && /(objects|states).*\.(jsonl|json)$/i.test(entry.name))
        .map(entry => ({ name: entry.name, size: fs.statSync(path.join(dataDir, entry.name)).size }))
        .sort((a, b) => b.size - a.size);
}

function getHistoryStats() {
    const historyDir = path.join(rootDir, 'iobroker-data', 'history');
    if (!fs.existsSync(historyDir)) return { available: false, files: 0, truncated: false, top: [] };
    const pending = [historyDir];
    const totals = new Map();
    let files = 0;
    const maxFiles = 200000;
    while (pending.length && files < maxFiles) {
        const current = pending.pop();
        let entries;
        try {
            entries = fs.readdirSync(current, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            const entryPath = path.join(current, entry.name);
            if (entry.isDirectory()) {
                pending.push(entryPath);
            } else if (entry.isFile() && /^history\..+\.json$/i.test(entry.name)) {
                files++;
                const size = fs.statSync(entryPath).size;
                totals.set(entry.name, (totals.get(entry.name) || 0) + size);
                if (files >= maxFiles) break;
            }
        }
    }
    return {
        available: true,
        files,
        truncated: pending.length > 0,
        top: [...totals.entries()]
            .map(([name, size]) => ({ name, size }))
            .sort((a, b) => b.size - a.size)
            .slice(0, 10),
    };
}

function getIobProcessMemory(service, processEvidence) {
    const snapshot = powershellJson('Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine,WorkingSetSize,@{n="CreationDate";e={if ($_.CreationDate) {$_.CreationDate.ToUniversalTime().ToString("o")}}}', null, 15000);
    if (snapshot == null) return { processes: [], complete: false };
    return selectIobProcesses(asArray(snapshot), service.details, rootDir, process.pid, processEvidence);
}

function getLogFiles() {
    return findLogFiles(path.join(rootDir, 'log'));
}

async function main() {
    let activeProgress = null;
    const finishProgress = () => {
        if (!activeProgress) return;
        const elapsedSeconds = Number(process.hrtime.bigint() - activeProgress.started) / 1e9;
        const completed = `[${activeProgress.step}/12 | ${elapsedSeconds.toFixed(1)}s] ${activeProgress.label} - ${l('completed', 'abgeschlossen')}`;
        if (process.stdout.isTTY) {
            process.stdout.write(`\r${completed}\n`);
        } else {
            process.stdout.write(`${completed}\n`);
        }
        activeProgress = null;
    };
    const progress = (step, label) => {
        finishProgress();
        activeProgress = { step, label, started: process.hrtime.bigint() };
        if (process.stdout.isTTY) process.stdout.write(`[${step}/12] ${label}`);
    };

    progress(1, l('Reading system and installation information', 'System- und Installationsinformationen werden gelesen'));
    const baseInfo = getBaseInfo();
    const service = getService();
    const disks = getDisks();
    const backup = latestBackup();
    const dbFiles = databaseFiles();
    const versions = readVersions();
    const nodeVersion = process.version;
    const npmResult = npmVersion('npm');
    const npxResult = npmVersion('npx');
    const controllerVersion = packageVersion('iobroker.js-controller');

    progress(2, l('Checking the ioBroker service and controller', 'ioBroker-Dienst und Controller werden geprüft'));
    const statusResult = fs.existsSync(controllerCli) ? iob(['status'], STATUS_TIMEOUT) : { ok: false, stdout: '', stderr: 'js-controller CLI not found' };
    const status = controllerStatus(statusResult);
    const queryLiveIob = status === 'running';
    const statusDescription = status === 'running' ? l('running', 'läuft') : status === 'stopped' ? l('not running', 'nicht gestartet') :
        statusResult.timedOut ? l(
            `Status query exceeded its ${STATUS_TIMEOUT / 1000}-second time limit; controller status is unknown.`,
            `Statusabfrage hat das Zeitlimit von ${STATUS_TIMEOUT / 1000} Sekunden überschritten; Controllerstatus unbekannt.`,
        ) : statusResult.errorCode ? l(
            `Status query failed (${statusResult.errorCode}); controller status is unknown.`,
            `Statusabfrage fehlgeschlagen (${statusResult.errorCode}); Controllerstatus unbekannt.`,
        ) : !statusResult.ok && statusResult.exitCode != null ? l(
            `Status query failed (exit code ${statusResult.exitCode}); controller status is unknown.`,
            `Statusabfrage fehlgeschlagen (Exitcode ${statusResult.exitCode}); Controllerstatus unbekannt.`,
        ) : l('Status query returned no usable result; controller status is unknown.', 'Statusabfrage ohne verwertbares Ergebnis; Controllerstatus unbekannt.');
    const skippedLiveQuery = { ok: false, stdout: '', stderr: status === 'stopped'
        ? l('Live ioBroker query skipped: controller reports it is not running.', 'Live-ioBroker-Abfrage übersprungen: Controller meldet sich als nicht gestartet.')
        : l('Live ioBroker query skipped: controller status could not be determined.', 'Live-ioBroker-Abfrage übersprungen: Controllerstatus konnte nicht ermittelt werden.') };

    progress(3, l('Reading ioBroker hosts and instances', 'ioBroker-Hosts und -Instanzen werden gelesen'));
    const instanceResult = queryLiveIob ? iob(['list', 'instances']) : skippedLiveQuery;
    const hostsResult = queryLiveIob ? iob(['list', 'hosts']) : skippedLiveQuery;

    progress(4, l('Analysing ioBroker log files', 'ioBroker-Logdateien werden analysiert'));
    const logFiles = getLogFiles();
    const logAnalysisTime = Date.now();
    const logAnalysis = await analyseLogs(logFiles, undefined, { maskRow: mask, errorSince: logAnalysisTime - 24 * 60 * 60 * 1000, errorUntil: logAnalysisTime });
    const instanceConfig = new Map();
    const candidates = [...new Set([...logAnalysis.rapidStarts.values()].map(item => item.instance))];
    // Bound extra read-only CLI queries; unknown configurations remain unclassified.
    const metadataDeadline = Date.now() + 10000;
    if (queryLiveIob) for (const instance of candidates.slice(0, 10)) {
        if (Date.now() >= metadataDeadline) break;
        const result = iob(['object', 'get', `system.adapter.${instance}`, 'common'], Math.min(2000, metadataDeadline - Date.now()));
        try { if (result.ok) instanceConfig.set(instance, JSON.parse(result.stdout)); } catch { /* unavailable */ }
    }
    const restartBursts = classifyRapidStarts(logAnalysis.rapidStarts, instanceConfig);
    const hasIobInstallation = fs.existsSync(path.join(rootDir, 'iobroker-data'));

    progress(5, l('Reading Windows events and services', 'Windows-Ereignisse und -Dienste werden gelesen'));
    const windowsEvents = hasIobInstallation ? getWindowsEvents() : null;
    const stoppedAutomaticServices = hasIobInstallation ? getStoppedAutomaticServices() : [];

    progress(6, l('Searching for Windows updates (this may take a while)', 'Windows-Updates werden gesucht (dies kann länger dauern)'));
    const windowsUpdates = hasIobInstallation ? getWindowsUpdates() : null;
    const rebootReasons = hasIobInstallation ? getRebootReasons() : [];

    progress(7, l('Checking storage and pagefiles', 'Datenträger und Auslagerungsdateien werden geprüft'));
    const physicalDisks = hasIobInstallation ? getPhysicalDisks() : [];
    const pagefiles = hasIobInstallation ? getPagefiles() : { Configured: [], Usage: [] };

    progress(8, l('Scanning ioBroker history data', 'ioBroker-History-Daten werden durchsucht'));
    const historyStats = hasIobInstallation ? getHistoryStats() : { available: false, files: 0, truncated: false, top: [] };

    progress(9, l('Checking npm dependencies and serial devices', 'npm-Abhängigkeiten und serielle Geräte werden geprüft'));
    const npmDiagnostics = hasIobInstallation ? getNpmTree() : null;
    const npmTreeProblems = npmDiagnostics?.problems ?? null;
    const serialDevices = hasIobInstallation ? getSerialDevices() : [];
    // Startup logs may omit prerelease suffixes and may belong to earlier runs.
    // Only the matching live host can supply the running controller's version.
    const runningControllerVersion = queryLiveIob && hostsResult.ok ? localControllerVersion(hostsResult.stdout) : null;
    const controllerStopped = status === 'stopped';
    const runningControllerLabel = runningControllerVersion ? `${runningControllerVersion} (${l('host report', 'Host-Angabe')})`
        : (controllerStopped ? l('not running', 'nicht gestartet') : l('unknown', 'unbekannt'));
    const activeInstances = instanceResult.ok ? (instanceResult.stdout.match(/^\+\s+system\.adapter\./gm) || []).length : l('unknown', 'unbekannt');

    progress(10, l('Checking adapter updates and ioBroker data', 'Adapter-Updates und ioBroker-Daten werden geprüft'));
    const adapterUpdates = queryLiveIob ? getCachedUpdates() : { updates: [], complete: false, active: [], unassessed: [], unavailableRepositories: [], issues: [status === 'stopped' ? 'controller-stopped' : 'controller-status-unavailable'] };
    const repositoriesResult = queryLiveIob && !summaryOnly ? iob(['repo', 'list']) : skippedLiveQuery;
    const installedAdaptersResult = queryLiveIob && !summaryOnly ? iob(['list', 'adapters'], 30000) : skippedLiveQuery;
    const pendingIobUpdates = adapterUpdates.complete
        ? adapterUpdates.updates.length
        : adapterUpdates.updates.length
            ? l(`${adapterUpdates.updates.length} detected; assessment incomplete`, `${adapterUpdates.updates.length} erkannt; Prüfung unvollständig`)
            : l('unknown; assessment incomplete', 'unbekannt; Prüfung unvollständig');
    const activeRepository = adapterUpdates.active.join(', ') || null;
    const adminObjectResult = queryLiveIob ? iob(['object', 'get', 'system.adapter.admin.0'], 10000) : skippedLiveQuery;
    let adminAuth = null;
    try {
        adminAuth = JSON.parse(adminObjectResult.stdout).native?.auth;
    } catch {
        // Older controllers or unavailable object DB: keep the value unknown.
    }
    const objectsResult = queryLiveIob ? iob(['list', 'objects'], 30000) : skippedLiveQuery;
    const statesResult = queryLiveIob ? iob(['list', 'states'], 30000) : skippedLiveQuery;
    const objectCount = objectsResult.ok ? objectsResult.stdout.split(/\r?\n/).filter(Boolean).length : null;
    const stateCount = statesResult.ok ? statesResult.stdout.split(/\r?\n/).filter(Boolean).length : null;

    progress(11, l('Reading ioBroker process information', 'ioBroker-Prozessinformationen werden gelesen'));
    const processMemory = getIobProcessMemory(service, logAnalysis.processEvidence);
    const iobProcesses = processMemory.processes;
    const processAssignmentDescription = status === 'stopped' && !iobProcesses.length
        ? l('controller stopped; no processes assigned', 'Controller gestoppt; keine Prozesse zugeordnet')
        : processMemory.complete ? l('controller identified; snapshot', 'Controller erkannt; Momentaufnahme') : l('incomplete / unavailable', 'unvollständig / nicht verfügbar');
    const iobProcessMemoryTotal = iobProcesses.reduce((total, processInfo) => total + Number(processInfo.WorkingSet64 || 0), 0);

    function collectWarnings() {
        const warnings = [];
        if (status === 'unknown') warnings.push(statusDescription);
        const major = value => /^v?(\d+)/.exec(String(value || ''))?.[1];
        for (const [label, installed, recommended] of [
            ['Node.js', nodeVersion, versions.nodeJsRecommended],
            ['npm', npmResult.stdout, versions.npmRecommended],
        ]) {
            if (major(installed) && major(recommended) && major(installed) !== major(recommended)) {
                warnings.push(l(
                    `${label} ${installed} differs from the recommended major version ${recommended}.`,
                    `${label} ${installed} weicht von der empfohlenen Hauptversion ${recommended} ab.`,
                ));
            }
        }
        if (npmResult.ok && npxResult.ok && npmResult.stdout !== npxResult.stdout) {
            warnings.push(l('npm and npx report different versions.', 'npm und npx melden unterschiedliche Versionen.'));
        }
        if (npmTreeProblems?.length) {
            warnings.push(l(
                `npm reports ${npmTreeProblems.length} dependency problem(s).`,
                `npm meldet ${npmTreeProblems.length} Abhängigkeitsproblem(e).`,
            ));
        }
        if (backup && backup.ageDays > 7) {
            warnings.push(l(
                `The latest local backup is ${backup.ageDays} days old; check newer external backups if applicable.`,
                `Das letzte lokale Backup ist ${backup.ageDays} Tage alt; gegebenenfalls neuere externe Backups prüfen.`,
            ));
        }
        if (service.details && service.details.StartMode !== 'Automatic') {
            warnings.push(l(
                `The ioBroker service start mode is ${service.details.StartMode}; it may not start after a reboot.`,
                `Der Starttyp des ioBroker-Dienstes ist ${localizedServiceValue(service.details.StartMode)}; nach einem Neustart startet er möglicherweise nicht automatisch.`,
            ));
        }
        if (adapterUpdates.nonStableRepositories?.length) {
            const names = adapterUpdates.nonStableRepositories.join(', ');
            warnings.push(l(`The active repository is ${names}.`, `Das aktive Repository ist ${names}.`));
        }
        if (adminAuth === false) {
            warnings.push(l('Admin login is not enforced.', 'Die Anmeldung am Admin ist nicht erzwungen.'));
        }
        if (pagefileDescription(pagefiles) === 'not configured' && !asArray(pagefiles.Usage).length) {
            warnings.push(l('No Windows pagefile is configured.', 'Es ist keine Windows-Auslagerungsdatei konfiguriert.'));
        }
        if (windowsUpdates?.Available && Number(windowsUpdates.Regular.Count) > 0) {
            warnings.push(l(
                `${windowsUpdates.Regular.Count} regular Windows update(s) are pending.`,
                `${windowsUpdates.Regular.Count} reguläre Windows-Update(s) stehen aus.`,
            ));
        }
        if (rebootReasons.length) {
            warnings.push(l(
                `Windows needs a reboot (${rebootReasons.join(', ')}).`,
                `Windows muss neu gestartet werden (${rebootReasons.join(', ')}).`,
            ));
        }
        if (windowsEvents?.ServiceControlErrors > 0) {
            warnings.push(l(
                `${windowsEvents.ServiceControlErrors} Service Control Manager error(s) occurred in the sampled event logs.`,
                `${windowsEvents.ServiceControlErrors} Fehler des Service Control Managers wurden in den untersuchten Ereignissen gefunden.`,
            ));
        }
        const unhealthyDisks = physicalDisks.filter(disk => String(disk.HealthStatus).toLowerCase() !== 'healthy');
        if (unhealthyDisks.length) {
            warnings.push(l(
                `${unhealthyDisks.length} physical disk(s) do not report a healthy state.`,
                `${unhealthyDisks.length} physische Datenträger melden keinen fehlerfreien Zustand.`,
            ));
        }
        const lowDisks = disks.filter(disk => disk.Size && Number(disk.FreeSpace) / Number(disk.Size) <= 0.1).map(disk => disk.DeviceID);
        if (lowDisks.length) {
            warnings.push(l(
                `Low free space on ${lowDisks.join(', ')} (10% or less).`,
                `Wenig freier Speicher auf ${lowDisks.join(', ')} (höchstens 10 %).`,
            ));
        }
        return warnings;
    }

    progress(12, l('Preparing diagnostic output', 'Diagnoseausgabe wird vorbereitet'));
    const diagnosticWarnings = collectWarnings();
    finishProgress();

    function printControllerVersionComparison() {
        const comparison = compareControllerVersions(controllerVersion, runningControllerVersion);
        if (comparison === 'build-unknown') console.log(l(
            'The host reports the same base version; prerelease/build details of the running controller are not verified. This does not establish a need to restart.',
            'Der Host meldet dieselbe Basisversion; Vorab-/Builddetails des laufenden Controllers sind nicht bestätigt. Daraus ergibt sich kein belegter Neustartbedarf.',
        ));
        if (comparison === 'different') console.log(l(
            `WARNING: Installed package ${controllerVersion}; host-reported version ${runningControllerVersion}. Check which controller version is running.`,
            `WARNUNG: Installiertes Paket ${controllerVersion}; Host-Angabe ${runningControllerVersion}. Laufende Controller-Version prüfen.`,
        ));
    }

    function printCachedUpdateStatus() {
        line(l('Pending updates (cache)', 'Offene Updates (Cache)'), pendingIobUpdates);
        const reasons = {
            'prerelease': l('prerelease version', 'Vorabversion'),
            'missing-repository-version': l('version missing from cache', 'Version fehlt im Cache'),
            'unsupported-version': l('unsupported version format', 'nicht unterstütztes Versionsformat'),
            'no-active-repository': l('active repository unavailable', 'aktives Repository nicht ermittelbar'),
            'installed-packages-unavailable': l('installed packages unavailable', 'installierte Pakete nicht ermittelbar'),
            'controller-status-unavailable': l('controller status unavailable; cache not queried', 'Controllerstatus nicht verfügbar; Cache nicht abgefragt'),
            'controller-stopped': l('controller stopped; cache not queried', 'Controller gestoppt; Cache nicht abgefragt'),
        };
        if (adapterUpdates.unavailableRepositories.length) line(l('Unavailable repo caches', 'Nicht verfügbare Repo-Caches'), adapterUpdates.unavailableRepositories.join(', '));
        const queryReasons = {
            'timeout': l(`query exceeded ${CACHE_QUERY_TIMEOUT / 1000}-second time limit`, `Abfrage hat das Zeitlimit von ${CACHE_QUERY_TIMEOUT / 1000} Sekunden überschritten`),
            'output-limit': l('output limit exceeded', 'Ausgabelimit überschritten'),
            'process-error': l('command could not be executed', 'Befehl konnte nicht ausgeführt werden'),
            'terminated': l('command was terminated', 'Befehl wurde abgebrochen'),
            'exit-error': l('command failed', 'Befehl fehlgeschlagen'),
            'empty-response': l('empty response', 'leere Antwort'),
            'missing-object': l('object unavailable', 'Objekt nicht verfügbar'),
            'invalid-response': l('invalid JSON/object response', 'ungültige JSON-/Objektantwort'),
        };
        const failures = adapterUpdates.queryFailures || [];
        for (const failure of failures) line(l('Cache query', 'Cache-Abfrage'), `${failure.object}: ${queryReasons[failure.kind]}${failure.code != null ? ` (${failure.code})` : ''}`);
        for (const issue of adapterUpdates.issues) line(l('Assessment incomplete', 'Prüfung unvollständig'), reasons[issue]);
        if (adapterUpdates.unassessed.length) {
            line(l('Unassessed packages', 'Nicht bewertete Pakete'), adapterUpdates.unassessed.length);
            const cacheUnavailable = failures.length || adapterUpdates.unavailableRepositories.length || adapterUpdates.issues.includes('no-active-repository');
            const missing = adapterUpdates.unassessed.filter(item => item.reason === 'missing-repository-version');
            if (cacheUnavailable && missing.length) line(l('Packages without cache data', 'Pakete ohne Cache-Daten'), `${missing.length} (${l('repository data unavailable; not assessed', 'Repository-Daten nicht verfügbar; nicht bewertet')})`);
            for (const item of adapterUpdates.unassessed) {
                if (cacheUnavailable && item.reason === 'missing-repository-version') continue;
                line(`  ${item.name}`, reasons[item.reason]);
            }
        }
    }

    function printEventStatus() {
        const status = !windowsEvents?.Available ? l('unavailable', 'nicht verfügbar') :
            windowsEvents.Complete ? l('complete sample', 'vollständige Stichprobe') : l('partial sample', 'Teilstichprobe');
        line(l('Event log queries', 'Ereignisabfragen'), status);
        for (const log of asArray(windowsEvents?.Logs)) {
            line(`  ${log.Name}`, log.Available
                ? `${log.Count} ${l('matching events', 'passende Ereignisse')}`
                : `${l('unavailable', 'nicht verfügbar')} (${log.ErrorCategory || l('unknown error', 'unbekannter Fehler')})`);
        }
    }

    function printLogAssessment() {
        line(l('Log period (local)', 'Logzeitraum (lokal)'), logAnalysis.firstTime ? `${logAnalysis.firstTime} - ${logAnalysis.lastTime}` : l('unknown', 'unbekannt'));
        line(l('Duplicate log entries', 'Doppelte Logeinträge'), logAnalysis.duplicates);
        if (logAnalysis.dedupLimited) console.log(l('Deduplication limit reached; some overlaps may remain.', 'Deduplizierungslimit erreicht; Überschneidungen können verbleiben.'));
        if (logAnalysis.eventLimitReached) console.log(l('Start-event limit reached; burst analysis is incomplete.', 'Limit für Startereignisse erreicht; zeitliche Analyse ist unvollständig.'));
        line(l('Controller-reported loops', 'Vom Controller gemeldete Loops'), logAnalysis.restarts);
        line(l('Suspected restart bursts', 'Verdächtige Neustartfolgen'), restartBursts.suspected.length);
        line(l('Unclassified start bursts', 'Unbewertete Startfolgen'), restartBursts.unclassified.length);
        for (const item of restartBursts.suspected) line(`  ${item.instance}`, `${item.count} ${l('starts within 5 minutes', 'Starts innerhalb von 5 Minuten')}`);
        for (const item of restartBursts.unclassified) line(`  ${item.instance}`, `${item.count} ${l('starts/5 min; configuration unknown or host changed', 'Starts/5 Min.; Konfiguration unbekannt oder Host gewechselt')}`);
        console.log(l(
            'Burst heuristic: >=5 starts/5 min; first minute after controller startup excluded. Current schedules are excluded when known. Findings are hints; zero does not rule out loops.',
            'Startfolgen: >=5 Starts/5 Min.; erste Minute nach Controllerstart ausgenommen. Aktuell bekannte Zeitpläne werden ausgenommen. Hinweise, kein Beweis; null schließt Loops nicht aus.',
        ));
    }

    function printSummary() {
        console.log('```text');
        console.log(`========================== ${text.summary} ==========================`);
        line(l('diag version', 'diag-Version'), VERSION);
        line(l('Host', 'Windows-Rechner'), hostName);
        line('Windows', `${baseInfo.windows.Caption || os.release()} ${baseInfo.windows.Version || ''} (Build ${baseInfo.windows.BuildNumber || os.release()})`);
        line(l('Architecture', 'Architektur'), `${os.arch()} / ${baseInfo.computer.SystemType || ''}`);
        line(l('Uptime', 'Systemlaufzeit'), formatDuration(os.uptime()));
        line(l('Timezone', 'Zeitzone'), Intl.DateTimeFormat().resolvedOptions().timeZone || l('unknown', 'unbekannt'));
        line(l('Memory', 'Arbeitsspeicher'), german
            ? `${formatBytes(os.totalmem() - os.freemem())} verwendet / ${formatBytes(os.totalmem())}`
            : `${formatBytes(os.totalmem() - os.freemem())} used / ${formatBytes(os.totalmem())}`);
        line(l('ioBroker working sets', 'ioBroker-Working-Sets'), iobProcesses.length
            ? `${formatBytes(iobProcessMemoryTotal)} (${iobProcesses.length} ${l('processes', 'Prozesse')})`
            : l('unavailable', 'nicht verfügbar'));
        const pagefileUsage = asArray(pagefiles.Usage);
        line(l('Pagefile', 'Auslagerungsdatei'), pagefileUsage.length
            ? `${pagefileUsage.reduce((sum, item) => sum + Number(item.CurrentUsage || 0), 0)} MiB / ${pagefileUsage.reduce((sum, item) => sum + Number(item.AllocatedBaseSize || 0), 0)} MiB`
            : pagefileDescription(pagefiles, german));
        line(l('Pagefile management', 'Auslagerungsdatei-Verwaltung'), pagefileDescription(pagefiles, german));
        line(l('Process assignment', 'Prozesszuordnung'), processAssignmentDescription);
        line('Node.js', nodeVersion);
        line(l('Recommended Node.js', 'Empfohlenes Node.js'), versions.nodeJsRecommended || l('unknown', 'unbekannt'));
        line('npm / npx', `${npmResult.stdout || 'not found'} / ${npxResult.stdout || 'not found'}`);
        line(l('npm dependency problems', 'npm-Abhängigkeitsprobleme'), npmTreeProblems == null ? l('unavailable', 'nicht verfügbar') : npmTreeProblems.length);
        line(l('js-controller installed', 'js-controller installiert'), controllerVersion || l('not found', 'nicht gefunden'));
        line(l('js-controller running', 'js-controller aktiv'), runningControllerLabel);
        printControllerVersionComparison();
        line(l('Controller status query', 'Controller-Statusabfrage'), statusDescription);
        line(l('ioBroker service', 'ioBroker-Dienst'), service.details
            ? `${localizedServiceValue(service.details.State)}, ${localizedServiceValue(service.details.StartMode)}`
            : l('not found', 'nicht gefunden'));
        line(l('Active instances', 'Aktive Instanzen'), activeInstances);
        printCachedUpdateStatus();
        line(l('Regular Windows updates', 'Reguläre Windows-Updates'), windowsUpdates?.Available ? windowsUpdates.Regular.Count : l('unavailable', 'nicht verfügbar'));
        line(l('Optional Windows updates', 'Optionale Windows-Updates'), windowsUpdates?.Available ? windowsUpdates.Optional.Count : l('unavailable', 'nicht verfügbar'));
        line(l('Windows reboot pending', 'Windows-Neustart ausstehend'), localizedBoolean(rebootReasons.length > 0));
        line(l('Active repository', 'Aktives Repository'), activeRepository || l('unknown', 'unbekannt'));
        line(l('Admin login enforced', 'Admin-Anmeldung erzwungen'), adminAuth == null ? l('unknown', 'unbekannt') : localizedBoolean(adminAuth));
        line(l('Latest local backup', 'Letztes lokales Backup'), backupDescription(backup));
        line(l('Log errors / warnings', 'Logfehler / Warnungen'), `${logAnalysis.errors} / ${logAnalysis.warnings}`);
        line(l('Sampled / skipped logs', 'Logstichproben / übersprungen'), `${logAnalysis.truncated} / ${logAnalysis.skipped.length}`);
        printLogAssessment();
        for (const [instance, count] of logAnalysis.loopsByInstance) line(`  ${instance}`, count);
        line(l('Logs containing NUL bytes', 'Logs mit NUL-Bytes'), logAnalysis.nulFiles);
        printEventStatus();
        line(l('Critical/error events', 'Kritische/Fehler-Ereignisse'), windowsEvents?.Available
            ? `${windowsEvents.Critical} / ${windowsEvents.Errors} (${windowsEvents.Complete ? l('sample', 'Stichprobe') : l('partial sample', 'Teilstichprobe')})`
            : l('unavailable', 'nicht verfügbar'));
        line(l('Stopped automatic/trigger services', 'Gestoppte Automatik-/Triggerdienste'), stoppedAutomaticServices.length);
        line(l('Physical disks', 'Physische Datenträger'), physicalDisks.length
            ? `${physicalDisks.length}, ${physicalDisks.filter(disk => String(disk.HealthStatus).toLowerCase() === 'healthy').length} ${l('healthy', 'fehlerfrei')}`
            : l('unavailable', 'nicht verfügbar'));
        line(l('Objects / states', 'Objekte / States'), objectCount == null || stateCount == null
            ? l('unavailable', 'nicht verfügbar')
            : `${objectCount} / ${stateCount}`);
        line(l('History files', 'History-Dateien'), historyStats.available ? historyStats.files : l('not found', 'nicht gefunden'));
        for (const disk of disks) {
            const freePercent = disk.Size ? Math.round(Number(disk.FreeSpace) / Number(disk.Size) * 100) : 0;
            line(`${l('Disk', 'Laufwerk')} ${disk.DeviceID}`, german
                ? `${formatBytes(disk.FreeSpace)} frei von ${formatBytes(disk.Size)} (${freePercent} %)`
                : `${formatBytes(disk.FreeSpace)} free of ${formatBytes(disk.Size)} (${freePercent}%)`);
        }
        if (diagnosticWarnings.length) {
            console.log(`\n${l('WARNINGS', 'WARNUNGEN')}:`);
            for (const warning of diagnosticWarnings) console.log(`  - ${warning}`);
        }
        console.log(`================== ${german ? 'ENDE DER ZUSAMMENFASSUNG' : 'END OF SUMMARY'} ==================`);
        console.log('```');
    }

    if (summaryOnly) {
        printSummary();
        return;
    }

    console.log(`*** ${text.title} ***`);
    console.log(german
        ? 'Die Ausgabe kann fuer eine Support-Anfrage vollstaendig kopiert werden.'
        : 'The complete output can be copied into a support request.');
    if (!unmasked) {
        console.log(german
            ? 'IP-/MAC-Adressen, SQL-Datenwerte, erkannte Standortwerte und Google-Standort-Nutzerkennungen werden maskiert. Fuer Klartext: iob diag --unmask'
            : 'IP/MAC addresses, SQL data values, recognized location values and Google location user IDs are masked. For plain text: iob diag --unmask');
    }
    console.log('\n```text');
    line('diag version', VERSION);

    heading(text.base);
    line(l('Host', 'Windows-Rechner'), hostName);
    line(l('Operating system', 'Betriebssystem'), `${baseInfo.windows.Caption || 'Windows'} ${baseInfo.windows.Version || os.release()}`);
    line('Build', baseInfo.windows.BuildNumber || os.release());
    line(l('Architecture', 'Architektur'), `${os.arch()} / ${baseInfo.computer.SystemType || l('unknown', 'unbekannt')}`);
    line('Hardware', `${baseInfo.computer.Manufacturer || ''} ${baseInfo.computer.Model || ''}`.trim());
    if (baseInfo.computer.HypervisorPresent != null) {
        line(l('Hypervisor present', 'Hypervisor vorhanden'), localizedBoolean(baseInfo.computer.HypervisorPresent));
    }
    line(l('System uptime', 'Systemlaufzeit'), formatDuration(os.uptime()));
    line(l('Installation root', 'Installationsverzeichnis'), rootDir);
    line(l('Reboot pending', 'Neustart ausstehend'), localizedBoolean(rebootReasons.length > 0));
    if (rebootReasons.length) line(l('Reboot reasons', 'Neustartgründe'), rebootReasons.join(', '));

    heading(text.time);
    line(l('Local time', 'Lokale Zeit'), new Date().toLocaleString('sv-SE', { hour12: false }));
    line('UTC', new Date().toISOString());
    line(l('Timezone', 'Zeitzone'), Intl.DateTimeFormat().resolvedOptions().timeZone || l('unknown', 'unbekannt'));

    heading(text.windowsUpdates);
    if (windowsUpdates?.Available) {
        for (const [label, group] of [
            [l('Regular updates', 'Reguläre Updates'), windowsUpdates.Regular],
            [l('Optional updates', 'Optionale Updates'), windowsUpdates.Optional],
        ]) {
            line(label, group.Count);
            line(l('Update needs reboot', 'Update benötigt Neustart'), localizedBoolean(group.RebootRequired));
            for (const title of asArray(group.Titles)) console.log(`  - ${title}`);
            if (group.Count > 10) console.log(l('  Only the first 10 updates are shown.', '  Es werden nur die ersten 10 Updates angezeigt.'));
            console.log('');
        }
    } else {
        console.log(l('Windows Update status could not be read.', 'Der Windows-Update-Status konnte nicht gelesen werden.'));
    }

    heading(text.windowsHealth);
    printEventStatus();
    if (windowsEvents?.Available) {
        line(l('Events sampled', 'Untersuchte Ereignisse'), windowsEvents.Sampled);
        line(l('Critical', 'Kritisch'), windowsEvents.Critical);
        line(l('Errors', 'Fehler'), windowsEvents.Errors);
        line(l('Service control errors', 'Dienststeuerungsfehler'), windowsEvents.ServiceControlErrors);
        console.log(`\n${l('Most frequent critical/error events', 'Häufigste kritische/Fehler-Ereignisse')}:`);
        for (const event of asArray(windowsEvents.Groups)) {
            console.log(`  ${String(event.Count).padStart(4)}x  ${event.Latest || ''}  ${event.LogName || ''}  ${event.ProviderName || ''}  ID ${event.Id}  ${event.Level || ''}`);
        }
    } else {
        console.log(l('Windows event logs could not be read.', 'Die Windows-Ereignisprotokolle konnten nicht gelesen werden.'));
    }
    console.log(`\n${l('Automatic services currently stopped (trigger-start services may be normal)', 'Derzeit gestoppte automatische Dienste (bei Triggerstart möglicherweise normal)')}:`);
    if (stoppedAutomaticServices.length) {
        for (const stoppedService of stoppedAutomaticServices) console.log(`  ${stoppedService.Name}: ${stoppedService.DisplayName}`);
    } else {
        console.log(`  ${l('none', 'keine')}`);
    }

    heading(text.user);
    line(l('Current user', 'Aktueller Benutzer'), `${os.userInfo().domain ? `${os.userInfo().domain}\\` : ''}${userName}`);
    line(l('Elevated', 'Administratorrechte'), localizedBoolean(
        powershell('([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)').stdout,
    ));

    heading(text.memory);
    line(l('Memory used', 'Speicher verwendet'), `${formatBytes(os.totalmem() - os.freemem())} / ${formatBytes(os.totalmem())}`);
    line(l('Free memory', 'Speicher frei'), formatBytes(os.freemem()));
    console.log(`\n${l('Top processes by memory', 'Prozesse mit dem höchsten Speicherverbrauch')}:`);
    for (const processInfo of getTopProcesses()) {
        console.log(`  ${String(processInfo.Name || '').padEnd(28)} PID ${String(processInfo.Id).padEnd(7)} ${formatBytes(processInfo.WorkingSet64)}`);
    }

    heading(text.iobMemory);
    if (iobProcesses.length) {
        for (const processInfo of iobProcesses) {
            const generic = ['ioBroker child process', 'ioBroker process'].includes(processInfo.Label);
            const label = generic && processInfo.ProcessName
                ? `${processInfo.ProcessName}${processInfo.Owner ? ` [${processInfo.Owner}]` : processInfo.ParentId ? ` [parent PID ${processInfo.ParentId}]` : ''}`
                : processInfo.Label;
            console.log(mask(`  ${String(label).padEnd(28)} PID ${String(processInfo.Id).padEnd(7)} ${formatBytes(processInfo.WorkingSet64)}`));
        }
        line(l('ioBroker working-set sum', 'ioBroker-Working-Set-Summe'), formatBytes(iobProcessMemoryTotal));
        console.log(l('Working sets include shared pages; this is not unique physical memory usage.', 'Working Sets enthalten gemeinsam genutzte Seiten; dies ist kein exklusiver physischer Speicherverbrauch.'));
    } else {
        console.log(l('No running ioBroker processes could be assigned.', 'Es konnten keine laufenden ioBroker-Prozesse zugeordnet werden.'));
    }
    line(l('Process assignment', 'Prozesszuordnung'), processAssignmentDescription);
    const pagefileUsage = asArray(pagefiles.Usage);
    line(l('Pagefile management', 'Auslagerungsdatei-Verwaltung'), pagefileDescription(pagefiles, german));
    if (pagefileUsage.length) {
        for (const pagefile of pagefileUsage) {
            line(pagefile.Name || l('Pagefile', 'Auslagerungsdatei'), `${pagefile.CurrentUsage} MiB ${l('used', 'genutzt')} / ${pagefile.AllocatedBaseSize} MiB ${l('allocated', 'zugewiesen')} (${l('peak', 'Spitze')}: ${pagefile.PeakUsage} MiB)`);
        }
    } else if (!pagefiles.UsageAvailable || asArray(pagefiles.Configured).filter(Boolean).length) {
        line(l('Pagefile usage', 'Auslagerungsdatei-Auslastung'), l('unavailable', 'nicht verfügbar'));
    }

    heading(text.storage);
    for (const disk of disks) {
        const freePercent = disk.Size ? Math.round(Number(disk.FreeSpace) / Number(disk.Size) * 100) : 0;
        line(`${disk.DeviceID} ${disk.VolumeName || ''}`.trim(), `${disk.FileSystem || '?'}; ${formatBytes(disk.FreeSpace)} free of ${formatBytes(disk.Size)} (${freePercent}%)`);
    }
    line(l('Latest local backup', 'Letztes lokales Backup'), backupDescription(backup));
    console.log('\nioBroker database files:');
    for (const file of dbFiles) console.log(`  ${file.name.padEnd(35)} ${formatBytes(file.size)}`);

    heading(text.physicalStorage);
    if (physicalDisks.length) {
        for (const disk of physicalDisks) {
            line(disk.FriendlyName || l('Disk', 'Datenträger'), `${disk.MediaType || '?'}; ${disk.HealthStatus || '?'}; ${formatBytes(disk.Size)}`);
        }
    } else {
        console.log(l(
            'Physical disk health is unavailable (Storage Management rights/provider may be missing).',
            'Der Zustand physischer Datenträger ist nicht verfügbar (fehlende Rechte oder Storage-Provider).',
        ));
    }

    heading(text.node);
    line('node executable', process.execPath);
    line('node', nodeVersion);
    line('npm', npmResult.stdout || 'not found');
    line('npx', npxResult.stdout || 'not found');
    line(l('Recommended npm', 'Empfohlenes npm'), versions.npmRecommended || l('unknown', 'unbekannt'));
    line(l('Recommended Node.js', 'Empfohlenes Node.js'), versions.nodeJsRecommended || l('unknown', 'unbekannt'));
    line(l('Accepted Node.js', 'Unterstütztes Node.js'), asArray(versions.nodeJsAccepted).join(', ') || l('unknown', 'unbekannt'));
    if (/-/.test(nodeVersion)) console.log(german ? 'WARNUNG: Node.js ist eine Vorabversion.' : 'WARNING: Node.js is a pre-release version.');
    console.log(`\n${l('npm dependency check', 'npm-Abhängigkeitsprüfung')}:`);
    if (npmTreeProblems == null) {
        console.log(l('Could not inspect npm dependencies.', 'npm-Abhängigkeiten konnten nicht geprüft werden.'));
    } else if (npmTreeProblems.length) {
        for (const problem of npmTreeProblems.slice(0, 10)) console.log(`  - ${mask(problem)}`);
        if (npmTreeProblems.length > 10) console.log(l('Only the first 10 problems are shown.', 'Es werden nur die ersten 10 Probleme angezeigt.'));
        console.log(l('Affected dependency branches and declared requirements (local npm data):', 'Betroffene Abhängigkeitszweige und deklarierte Anforderungen (lokale npm-Daten):'));
        for (const detail of npmDiagnostics.details) {
            line(`  ${detail.name}@${detail.version}`, detail.flags.join(', '));
            for (const chain of detail.chains) console.log(mask(`    ${chain.join(' -> ')}`));
            for (const requirement of detail.requirements) console.log(mask(`    ${requirement.from}: ${requirement.type} ${detail.name} "${requirement.spec}"`));
            if (!detail.requirements.length) console.log(l('    Requirements unavailable in npm output.', '    Anforderungen in der npm-Ausgabe nicht verfügbar.'));
        }
        if (!npmDiagnostics.details.length) console.log(l('Dependency branch metadata unavailable in npm output.', 'Metadaten der Abhängigkeitszweige in der npm-Ausgabe nicht verfügbar.'));
        if (npmDiagnostics.limited) console.log(l('Dependency excerpt limited (up to 8 packages, 3 chains and 12 requirements each; 50000 nodes / depth 60).', 'Abhängigkeitsauszug begrenzt (bis zu 8 Pakete, je 3 Ketten und 12 Anforderungen; 50000 Knoten / Tiefe 60).'));
    } else {
        console.log(l('npm reports no dependency problems.', 'npm meldet keine Abhängigkeitsprobleme.'));
    }

    heading(l('USB / SERIAL DEVICES', 'USB-/SERIELLE GERÄTE'));
    if (serialDevices == null) {
        console.log(l('COM devices could not be queried.', 'COM-Geräte konnten nicht abgefragt werden.'));
    } else if (asArray(serialDevices).length) {
        for (const device of asArray(serialDevices)) line(device.Name || 'COM', device.Status || l('unknown', 'unbekannt'));
    } else {
        console.log(l('No COM devices found.', 'Keine COM-Geräte gefunden.'));
    }

    heading(text.iob);
    console.log('Status:');
    line(l('Controller status query', 'Controller-Statusabfrage'), statusDescription);
    console.log(mask(statusResult.stdout || statusResult.stderr || 'not available'));
    console.log('\nHosts:');
    console.log(mask(hostsResult.stdout || hostsResult.stderr || 'not available'));
    line('js-controller installed', controllerVersion || 'not found');
    line(l('js-controller running', 'js-controller aktiv'), runningControllerLabel);
    printControllerVersionComparison();
    line(l('Admin login enforced', 'Admin-Anmeldung erzwungen'), adminAuth == null ? l('unknown', 'unbekannt') : localizedBoolean(adminAuth));
    console.log('\nInstances:');
    console.log(mask(instanceResult.stdout || instanceResult.stderr || 'not available'));
    console.log('\nRepositories:');
    console.log(mask(portableTable(repositoriesResult.stdout || repositoriesResult.stderr || 'not available')));
    console.log('\nInstalled adapters:');
    console.log(mask(portableTable(installedAdaptersResult.stdout || installedAdaptersResult.stderr || 'not available')));
    console.log('\nAdapter versions and update status:');
    console.log(l('Stored repository cache only; no repository refresh or state changes. Prerelease versions are left unassessed.', 'Nur gespeicherter Repository-Cache; keine Aktualisierung oder State-Änderung. Vorabversionen werden nicht bewertet.'));
    printCachedUpdateStatus();
    for (const update of adapterUpdates.updates) line(update.name, `${update.installed} -> ${update.available}`);

    heading(text.data);
    line(l('Objects', 'Objekte'), objectCount == null ? l('unavailable', 'nicht verfügbar') : objectCount);
    line('States', stateCount == null ? l('unavailable', 'nicht verfügbar') : stateCount);
    if (historyStats.available) {
        line(l('History files scanned', 'Untersuchte History-Dateien'), historyStats.files);
        if (historyStats.truncated) console.log(l('WARNING: History scan was limited to 200000 files.', 'WARNUNG: Die History-Prüfung wurde auf 200000 Dateien begrenzt.'));
        for (const item of historyStats.top) console.log(`  ${formatBytes(item.size).padStart(10)}  ${item.name}`);
    } else {
        console.log(l('No history directory found.', 'Kein History-Verzeichnis gefunden.'));
    }

    heading(text.service);
    line('Configured name', service.configuredName);
    if (service.details) {
        line(l('State', 'Status'), localizedServiceValue(service.details.State));
        line(l('Start mode', 'Starttyp'), localizedServiceValue(service.details.StartMode));
        if (service.details.StartName) line(l('Account', 'Dienstkonto'), service.details.StartName);
        if (service.details.ProcessId) line('Prozess-ID', service.details.ProcessId);
    } else {
        console.log(german ? 'Der konfigurierte Windows-Dienst wurde nicht gefunden.' : 'The configured Windows service was not found.');
    }

    if (diagnosticWarnings.length) {
        heading(l('WARNINGS', 'WARNUNGEN'));
        for (const warning of diagnosticWarnings) console.log(`- ${warning}`);
    }

    heading(text.ports);
    console.log('TCP:');
    for (const port of getPorts()) {
        const address = mask(port.LocalAddress).padEnd(18);
        console.log(`  ${address} ${String(port.LocalPort).padEnd(7)} PID ${String(port.OwningProcess).padEnd(7)} ${mask(port.Process || '')}`);
    }
    console.log('\nUDP:');
    for (const port of getUdpEndpoints()) {
        const address = mask(port.LocalAddress).padEnd(18);
        console.log(`  ${address} ${String(port.LocalPort).padEnd(7)} PID ${String(port.OwningProcess).padEnd(7)} ${mask(port.Process || '')}`);
    }

    heading(text.logs);
    line('Log files analysed', logAnalysis.analysed);
    if (logAnalysis.truncated) {
        line('Large logs sampled', logAnalysis.truncated);
        console.log(l('Read limit: 32 MiB per file (plain logs: tail; gzip archives: beginning).', 'Leselimit: 32 MiB pro Datei (Klartextlogs: Ende; gzip-Archive: Anfang).'));
    }
    if (logAnalysis.skipped.length) line(l('Unreadable/oversized archives or logs', 'Unlesbare/zu große Archive oder Logs'), logAnalysis.skipped.join(', '));
    if (logAnalysis.nulFiles) console.log(l(
        `WARNING: ${logAnalysis.nulFiles} sampled log file(s) contain NUL bytes; check the originating adapter.`,
        `WARNUNG: ${logAnalysis.nulFiles} untersuchte Logdatei(en) enthalten NUL-Bytes; verursachenden Adapter prüfen.`,
    ));
    line('Errors', logAnalysis.errors);
    line('Warnings', logAnalysis.warnings);
    line(l('Process start messages', 'Prozessstartmeldungen'), logAnalysis.starts);
    printLogAssessment();
    console.log(`\n${l('Instance starts', 'Instanzstarts')}:`);
    for (const [instance, count] of [...logAnalysis.startsByInstance].sort((a, b) => b[1] - a[1])) line(`  ${instance}`, count);
    if (logAnalysis.loopsByInstance.size) {
        console.log(`\n${l('Restart loops detected by js-controller', 'Vom js-controller erkannte Neustartschleifen')}:`);
        for (const [instance, count] of [...logAnalysis.loopsByInstance].sort((a, b) => b[1] - a[1])) line(`  ${instance}`, count);
    }
    console.log('\nErrors/warnings by instance:');
    for (const [instance, count] of [...logAnalysis.byInstance.entries()].sort((a, b) => b[1].errors - a[1].errors)) {
        console.log(`  ${instance.padEnd(30)} ${count.errors} error(s), ${count.warnings} warning(s)`);
    }

    heading(l('REPRESENTATIVE LOG ERRORS', 'BEISPIELE AUS FEHLERLOGS'));
    console.log(l('All error groups seen in the last 24 hours before this diagnostic run; older groups supplement the output to at least 20 when available. Occurrence counts cover the entire analysed period.', 'Alle Fehlergruppen mit Auftreten in den letzten 24 Stunden vor dieser Diagnose; bei Bedarf ergänzen ältere Gruppen auf mindestens 20, soweit vorhanden. Häufigkeiten gelten für den gesamten analysierten Zeitraum.'));
    console.log(l('Repeated messages are grouped across instances, newest group first, with the newest example per group. Context is nearby output, not proof of cause.', 'Wiederholte Meldungen werden instanzübergreifend gruppiert, neueste Gruppe zuerst, mit dem jüngsten Beispiel je Gruppe. Kontext ist benachbarte Ausgabe, kein Ursachenbeweis.'));
    if (!logAnalysis.errorExamples.length) console.log(l('No error examples found in the analysed log samples.', 'Keine Fehlerbeispiele in den untersuchten Logstichproben gefunden.'));
    for (const example of logAnalysis.errorExamples) {
        line(l('Occurrences / instances', 'Vorkommen / Instanzen'), `${example.count} / ${example.instances.join(', ')}${example.instancesOmitted ? ', ...' : ''}`);
        line(l('Example from', 'Beispiel aus'), example.file);
        for (const row of example.before) console.log(mask(`    ${row}`));
        console.log(mask(`  > ${example.error}`));
        for (const row of example.after) console.log(mask(`    ${row}`));
        console.log('');
    }
    if (logAnalysis.errorExamplesOmitted) line(l('Additional error groups not shown', 'Weitere nicht angezeigte Fehlergruppen'), logAnalysis.errorExamplesOmitted);
    if (logAnalysis.errorExamplesLimited) console.log(l('Error excerpt limited by selection or resource bounds: 1000 stored groups, 256 context sources per file, 3 preceding lines, 5 following stack lines and 1000 characters per line.', 'Fehlerauszug durch Auswahl oder Ressourcengrenzen begrenzt: 1000 gespeicherte Gruppen, 256 Kontextquellen je Datei, 3 vorherige Zeilen, 5 folgende Stackzeilen und 1000 Zeichen je Zeile.'));

    heading(text.logTail);
    console.log(l('Newest timestamped entries across analysed log samples, including preceding files when needed; independent of the 24-hour example window.', 'Jüngste Einträge mit Zeitstempel aus den analysierten Logstichproben, bei Bedarf auch aus vorherigen Dateien; unabhängig vom 24-Stunden-Fenster der Beispiele.'));
    for (const row of logAnalysis.tailLines) console.log(mask(row));
    console.log('```');
}

const report = createReport();
main().catch(error => {
    console.error(mask(error.message));
    process.exitCode = 1;
}).finally(() => {
    report.close();
    const finished = process.exitCode ? l('IOBROKER DIAG FAILED', 'IOBROKER DIAG FEHLGESCHLAGEN') : l('IOBROKER DIAG COMPLETED', 'IOBROKER DIAG ABGESCHLOSSEN');
    console.log(`\n${finished}\n`);
});
