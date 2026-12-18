'use strict';

const normalize = value => String(value || '').replace(/\\/g, '/').toLowerCase();

// Match a complete installation directory, never a similarly named sibling.
function belongsToRoot(value, root) {
    const text = normalize(value);
    const directory = normalize(root).replace(/\/$/, '');
    let offset = text.indexOf(directory + '/');
    while (offset !== -1) {
        if (offset === 0 || /[\s"'=]/.test(text[offset - 1])) return true;
        offset = text.indexOf(directory + '/', offset + 1);
    }
    return false;
}

function nodeInvocation(command) {
    const tokens = (normalize(command).match(/"[^"]*"|'[^']*'|\S+/g) || []).map(token => token.replace(/^["']|["']$/g, ''));
    // The usual controller/adapter invocation has a script argument. Skip Node
    // preload options so a loader path cannot stand in for the actual script.
    for (let index = 1; index < tokens.length; index++) {
        if (['-r', '--require', '--import', '--loader', '--experimental-loader'].includes(tokens[index])) { index++; continue; }
        if (!tokens[index].startsWith('-') && /\.[cm]?js$/i.test(tokens[index])) return { script: tokens[index], args: tokens.slice(index + 1) };
    }
    return { script: '', args: [] };
}

const nodeScript = command => nodeInvocation(command).script;

function adapterProcessLabel(item, root) {
    if (!/^node(?:\.exe)?$/i.test(item.Name || '')) return null;
    const invocation = nodeInvocation(item.CommandLine);
    if (!belongsToRoot(invocation.script, root)) return null;
    const adapter = /\/node_modules\/iobroker\.([a-z0-9_-]+)\//i.exec(invocation.script)?.[1];
    if (!adapter || adapter === 'js-controller') return null;
    const args = invocation.args;
    const flag = args.indexOf('--instance');
    const instance = flag >= 0 ? args[flag + 1] : args.find(arg => /^--instance=\d+$/.test(arg))?.split('=')[1] ?? args[0];
    return /^\d+$/.test(instance || '') ? `${adapter}.${instance}` : null;
}

function controllerScript(script, root) {
    const directory = normalize(root).replace(/\/$/, '');
    return script === `${directory}/controller.js` || script === `${directory}/node_modules/iobroker.js-controller/controller.js`;
}

function selectIobProcesses(snapshot, service, root, diagnosticPid, processEvidence = new Map(), snapshotTime = Date.now()) {
    const all = new Map(snapshot.map(item => [Number(item.ProcessId), item]));
    const selected = new Map();
    const excluded = new Set([Number(diagnosticPid)]);
    const childrenOf = (child, parent) => Number(child.ParentProcessId) === Number(parent.ProcessId) &&
        (!child.CreationDate || !parent.CreationDate || String(child.CreationDate) >= String(parent.CreationDate));
    let changed = true;
    while (changed) {
        changed = false;
        for (const item of all.values()) {
            if (!excluded.has(Number(item.ProcessId)) && excluded.has(Number(item.ParentProcessId))) {
                excluded.add(Number(item.ProcessId));
                changed = true;
            }
        }
    }
    // A stopped Windows service reports PID 0. This is not a wrapper PID:
    // resolving it would select the idle process and its system descendants.
    const servicePid = Number(service?.ProcessId);
    const serviceProcess = Number.isInteger(servicePid) && servicePid > 0 ? all.get(servicePid) : null;
    const wrapper = serviceProcess && belongsToRoot(service.PathName, root) &&
        (!serviceProcess.ExecutablePath || belongsToRoot(serviceProcess.ExecutablePath, root)) ? serviceProcess : null;
    if (wrapper) selected.set(Number(wrapper.ProcessId), { ...wrapper, Label: 'Windows service wrapper' });
    for (const item of all.values()) {
        if (excluded.has(Number(item.ProcessId))) continue;
        const command = normalize(item.CommandLine);
        if (!belongsToRoot(command, root)) continue;
        if (!/^node(?:\.exe)?$/i.test(item.Name || '') && !belongsToRoot(item.ExecutablePath, root)) continue;
        const script = nodeScript(command);
        if (/^node(?:\.exe)?$/i.test(item.Name || '') && !belongsToRoot(script, root)) continue;
        // CLI/diagnostic sessions are maintenance processes, not the running service.
        if (/(?:^|[\/\s"])(?:iobroker|diagwindows|diagwindowslogs)\.js(?:[\s"]|$)/i.test(command)) continue;
        const controller = controllerScript(script, root);
        const label = controller ? 'js-controller' : adapterProcessLabel(item, root) || 'ioBroker process';
        if (Number(item.ProcessId) !== Number(wrapper?.ProcessId)) selected.set(Number(item.ProcessId), { ...item, Label: label });
    }
    changed = true;
    while (changed) {
        changed = false;
        for (const item of all.values()) {
            const id = Number(item.ProcessId);
            const parent = selected.get(Number(item.ParentProcessId));
            if (excluded.has(id) || selected.has(id) || !parent || !childrenOf(item, parent)) continue;
            const command = normalize(item.CommandLine);
            const script = nodeScript(command);
            if (/(?:^|[\/\s"])(?:iobroker|diagwindows)\.js(?:[\s"]|$)/i.test(command)) continue;
            // Do not absorb a second installation launched through a shared helper.
            if ((/\/node_modules\/iobroker\./.test(script) || /[a-z]:\/.*\/controller\.js/i.test(script)) && !belongsToRoot(script, root)) continue;
            const controller = /^node(?:\.exe)?$/i.test(item.Name || '') && (controllerScript(script, root) ||
                (parent.Label === 'Windows service wrapper' && /^(?:\.\/)?controller\.js$/i.test(script)));
            selected.set(id, { ...item, Label: controller ? 'js-controller' : adapterProcessLabel(item, root) || 'ioBroker child process' });
            changed = true;
        }
    }
    // Logs can improve a label, never establish process ownership or add memory.
    // Reject stale/reused PIDs, ambiguous identities and conflicts with a known
    // adapter script. Without creation time, keep the generic executable label.
    for (const [id, item] of selected) {
        if (!['ioBroker process', 'ioBroker child process'].includes(item.Label) || !/^node(?:\.exe)?$/i.test(item.Name || '')) continue;
        const created = Date.parse(item.CreationDate);
        if (!Number.isFinite(created)) continue;
        const candidates = [...processEvidence].filter(([instance, evidence]) =>
            /^[a-z][a-z0-9_-]*\.\d+$/i.test(instance) && evidence.pid === id &&
            Number.isFinite(evidence.time) && evidence.time >= created && evidence.time <= snapshotTime);
        if (candidates.length !== 1) continue;
        const instance = candidates[0][0];
        const adapter = /\/node_modules\/iobroker\.([a-z0-9_-]+)\//i.exec(nodeScript(item.CommandLine))?.[1];
        if (adapter && adapter !== instance.replace(/\.\d+$/, '').toLowerCase()) continue;
        item.Label = instance;
    }
    const ownerOf = item => {
        const visited = new Set();
        let current = item;
        while (current && !visited.has(Number(current.ProcessId))) {
            visited.add(Number(current.ProcessId));
            if (current.Label === 'js-controller' || /^[a-z][a-z0-9_-]*\.\d+$/i.test(current.Label)) return current.Label;
            const parent = selected.get(Number(current.ParentProcessId));
            current = parent && childrenOf(current, parent) ? parent : null;
        }
        return null;
    };
    const processes = [...selected.values()].map(item => ({
        Id: Number(item.ProcessId), Label: item.Label, WorkingSet64: item.WorkingSetSize,
        ProcessName: String(item.Name || '').split(/[\\/]/).pop(),
        ParentId: Number(item.ParentProcessId) || null, Owner: ownerOf(item),
    })).sort((a, b) => Number(b.WorkingSet64 || 0) - Number(a.WorkingSet64 || 0));
    return {
        processes,
        complete: processes.some(item => item.Label === 'js-controller') &&
            (!Number(service?.ProcessId) || !!wrapper) &&
            [...selected.values()].every(item => item.CommandLine && item.WorkingSetSize != null),
    };
}

function pagefileDescription(info, german = false) {
    if (info.AutomaticManaged === true) return german ? 'Automatisch (Windows)' : 'Automatic (Windows)';
    const configured = (Array.isArray(info.Configured) ? info.Configured : [info.Configured]).filter(Boolean);
    if (configured.some(value => /^\?:\\pagefile\.sys(?:\s|$)/i.test(value))) {
        return german ? 'Automatisch (Windows; Registry-Angabe)' : 'Automatic (Windows; registry setting)';
    }
    if (configured.length) return configured.map(value => String(value).replace(/\s+0\s+0$/, german ? ' (systemverwaltete Größe)' : ' (system-managed size)')).join(', ');
    if (!info.ConfiguredAvailable || info.AutomaticManaged == null || !info.UsageAvailable) return german ? 'nicht verfügbar' : 'unavailable';
    return german ? 'nicht konfiguriert' : 'not configured';
}

// Keep human-readable CLI tables portable even in legacy console/copy paths.
function portableTable(value) {
    return String(value).replace(/[─━]/g, '-').replace(/[│┃]/g, '|').replace(/[\u2500-\u257f]/g, '+');
}

// Repository display names are freely configurable; classify the source URL.
function nonStableRepositories(repositories, active) {
    const names = Array.isArray(active) ? active : typeof active === 'string' ? [active] : [];
    return names.filter(name => {
        const entry = repositories?.[name];
        const link = typeof entry === 'string' ? entry : entry?.link ?? entry?.url;
        // Missing metadata cannot establish a non-stable repository. The
        // normal cache assessment separately reports unavailable data.
        if (typeof link !== 'string' || !link.trim()) return false;
        try {
            const url = new URL(link);
            return !(['http:', 'https:'].includes(url.protocol) && url.hostname === 'download.iobroker.net' &&
                !url.port && !url.username && !url.password && url.pathname === '/sources-dist.json');
        } catch { return true; } // Custom local files are not the official source.
    });
}

// Repository versions outside simple stable releases are left unassessed rather
// than guessing SemVer prerelease precedence or installation-specific policies.
function cachedUpdates(repositories, active, installed) {
    const sources = {};
    const names = Array.isArray(active) ? active : typeof active === 'string' ? [active] : [];
    const issues = [];
    const unavailableRepositories = [];
    const unassessed = [];
    if (!names.length) issues.push('no-active-repository');
    if (!Object.keys(installed).length) issues.push('installed-packages-unavailable');
    for (const name of names) {
        const cached = repositories?.[name]?.json;
        if (!cached || typeof cached !== 'object') { unavailableRepositories.push(name); continue; }
        Object.assign(sources, cached);
    }
    const updates = [];
    for (const [name, version] of Object.entries(installed)) {
        const target = sources[name]?.version;
        const prerelease = value => /^\d+\.\d+\.\d+-/.test(value);
        if (prerelease(version) || prerelease(target)) {
            unassessed.push({ name, reason: 'prerelease' });
            continue;
        }
        if (!target) { unassessed.push({ name, reason: 'missing-repository-version' }); continue; }
        const parse = value => /^(\d+)\.(\d+)\.(\d+)(?:\+[0-9A-Za-z.-]+)?$/.exec(value)?.slice(1).map(Number);
        const current = parse(version), available = parse(target);
        if (!current || !available) { unassessed.push({ name, reason: 'unsupported-version' }); continue; }
        const difference = available.map((part, index) => part - current[index]).find(part => part !== 0) || 0;
        if (difference > 0) updates.push({ name, installed: version, available: target });
    }
    return { updates, complete: !issues.length && !unavailableRepositories.length && !unassessed.length,
        active: names, unassessed, unavailableRepositories, issues };
}

function compareControllerVersions(installed, reported) {
    const core = version => /^(\d+\.\d+\.\d+)(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i.exec(version || '')?.[1];
    const installedCore = core(installed), reportedCore = core(reported);
    if (!installedCore || !reportedCore) return 'unknown';
    if (installed === reported) return 'equal';
    return installedCore === reportedCore ? 'build-unknown' : 'different';
}

// Keep structured failure details, never raw stderr/exception messages, which
// may contain credentials, paths or connection strings from database clients.
function parseObjectQuery(result) {
    if (result.timedOut) return { value: null, failure: { kind: 'timeout' } };
    if (result.errorCode) return { value: null, failure: { kind: result.errorCode === 'ENOBUFS' ? 'output-limit' : 'process-error', code: result.errorCode } };
    if (result.signal) return { value: null, failure: { kind: 'terminated', code: result.signal } };
    if (!result.ok) return { value: null, failure: { kind: 'exit-error', code: result.exitCode ?? null } };
    if (!result.stdout?.trim()) return { value: null, failure: { kind: 'empty-response' } };
    try {
        const value = JSON.parse(result.stdout);
        if (value === null) return { value: null, failure: { kind: 'missing-object' } };
        if (typeof value !== 'object' || Array.isArray(value)) return { value: null, failure: { kind: 'invalid-response' } };
        return { value, failure: null };
    } catch { return { value: null, failure: { kind: 'invalid-response' } }; }
}

function controllerStatus(result) {
    // A killed/failed invocation may have printed a partial result. Do not treat
    // that as proof that the controller is stopped (or available for queries).
    if (result.timedOut || result.errorCode || result.signal) return 'unknown';
    if (result.ok && /\bis running\b/i.test(result.stdout)) return 'running';
    if (/\bnot running\b/i.test(result.stdout)) return 'stopped';
    return 'unknown';
}

function windowsEventScript() {
    return `
$since = (Get-Date).AddDays(-7)
$events = @()
$logs = @()
foreach ($log in @('System', 'Application')) {
    try {
        $found = @(Get-WinEvent -FilterHashtable @{LogName=$log; Level=1,2; StartTime=$since} -MaxEvents 200 -ErrorAction Stop)
        $events += $found
        $logs += [pscustomobject]@{Name=$log; Available=$true; Count=$found.Count; ErrorCategory=$null}
    } catch {
        # Get-WinEvent reports an empty result as an error. Use its stable error
        # identifier, never a localized exception message, to distinguish this.
        if (($_.FullyQualifiedErrorId -split ',')[0] -eq 'NoMatchingEventsFound') {
            $logs += [pscustomobject]@{Name=$log; Available=$true; Count=0; ErrorCategory=$null}
        } else {
            $logs += [pscustomobject]@{Name=$log; Available=$false; Count=$null; ErrorCategory=$_.CategoryInfo.Category.ToString()}
        }
    }
}
$readable = @($logs | Where-Object Available).Count
[pscustomobject]@{
    Available = $readable -gt 0
    Complete = $readable -eq 2
    Logs = $logs
    Sampled = $(if ($readable) {$events.Count} else {$null})
    Critical = $(if ($readable) {@($events | Where-Object Level -eq 1).Count} else {$null})
    Errors = $(if ($readable) {@($events | Where-Object Level -eq 2).Count} else {$null})
    ServiceControlErrors = $(if ($readable) {@($events | Where-Object ProviderName -eq 'Service Control Manager').Count} else {$null})
    Groups = @($events | Group-Object LogName,ProviderName,Id,LevelDisplayName | Sort-Object Count -Descending | Select-Object -First 10 Count,
        @{n='Latest';e={($_.Group | Sort-Object TimeCreated -Descending | Select-Object -First 1).TimeCreated.ToString('yyyy-MM-dd HH:mm:ss')}},
        @{n='LogName';e={$_.Group[0].LogName}},@{n='ProviderName';e={$_.Group[0].ProviderName}},@{n='Id';e={$_.Group[0].Id}},@{n='Level';e={$_.Group[0].LevelDisplayName}})
}`;
}

module.exports = { belongsToRoot, selectIobProcesses, pagefileDescription, portableTable, cachedUpdates, nonStableRepositories, windowsEventScript, controllerStatus, compareControllerVersions, parseObjectQuery };
