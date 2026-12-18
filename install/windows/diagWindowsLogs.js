'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createGunzip } = require('node:zlib');
const { createHash } = require('node:crypto');
const { createErrorExamples } = require('./diagWindowsLogExamples');

// Diagnostic checks inspired by Thomas Braun's Windows port of diag.sh:
// https://github.com/Grothesk242/ioBroker/commit/68a0e80165159fe6f1a3e1834cd7bbf5fbf01fa6
// Implemented here with bounded reads and without interactive prompts.
function getLogFiles(logDir) {
    if (!fs.existsSync(logDir)) return [];
    const seen = new Set();
    return fs.readdirSync(logDir)
        .filter(name => /^iobroker\.(?:current|\d{8}|\d{4}-\d{2}-\d{2})\.log(?:\.gz)?$/i.test(name))
        .map(name => path.join(logDir, name))
        .filter(file => {
            try {
                const stat = fs.statSync(file);
                if (!stat.isFile()) return false;
                // current.log may be a symlink or hard link to today's dated log.
                const key = stat.ino ? `${stat.dev}:${stat.ino}` : fs.realpathSync(file);
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            } catch {
                return false;
            }
        })
        .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
}

async function readLog(file, maxBytes) {
    const size = fs.statSync(file).size;
    if (!/\.gz$/i.test(file)) {
        const length = Math.min(size, maxBytes);
        const buffer = Buffer.alloc(length);
        const handle = fs.openSync(file, 'r');
        let bytesRead;
        try {
            bytesRead = fs.readSync(handle, buffer, 0, length, size - length);
        } finally {
            fs.closeSync(handle);
        }
        let content = buffer.subarray(0, bytesRead).toString('utf8');
        // A tail sample can start in the middle of a log entry.
        if (size > length) content = content.slice(content.indexOf('\n') + 1);
        return { content, truncated: size > length };
    }

    // Bound compressed input as well as decompressed output.
    if (size > maxBytes) throw new Error('compressed file exceeds read limit');
    const source = fs.createReadStream(file);
    const unzip = createGunzip();
    source.on('error', error => unzip.destroy(error));
    source.pipe(unzip);
    const chunks = [];
    let length = 0;
    let truncated = false;
    try {
        for await (const chunk of unzip) {
            const remaining = maxBytes - length;
            chunks.push(chunk.subarray(0, remaining));
            length += Math.min(chunk.length, remaining);
            if (chunk.length > remaining) {
                truncated = true;
                break;
            }
        }
    } finally {
        source.destroy();
        unzip.destroy();
    }
    let content = Buffer.concat(chunks, length).toString('utf8');
    // Drop a partial final line from a sampled archive.
    if (truncated) content = content.slice(0, content.lastIndexOf('\n') + 1);
    return { content, truncated };
}

async function analyseLogs(files, maxBytesPerFile = 32 * 1024 * 1024, { maskRow, errorSince = Infinity, errorUntil = Infinity } = {}) {
    const result = {
        errors: 0, warnings: 0, starts: 0, restarts: 0, truncated: 0, nulFiles: 0,
        analysed: 0, skipped: [], controllerVersion: null, duplicates: 0, dedupLimited: false,
        firstTime: null, lastTime: null, events: [], eventLimitReached: false, rapidStarts: new Map(),
        processIds: new Map(), processEvidence: new Map(), byInstance: new Map(), startsByInstance: new Map(), loopsByInstance: new Map(),
    };
    const seen = new Map();
    const errorExamples = createErrorExamples({ transformRow: maskRow, since: errorSince, until: errorUntil });
    const tailEntries = [];
    const pidTimes = new Map();
    const addEvent = event => {
        if (result.events.length < 250000) result.events.push(event); else result.eventLimitReached = true;
    };
    for (const file of files) {
        let content;
        try {
            const sample = await readLog(file, maxBytesPerFile);
            content = sample.content;
            if (sample.truncated) result.truncated++;
            result.analysed++;
        } catch {
            result.skipped.push(path.basename(file));
            continue;
        }
        if (content.includes('\0')) result.nulFiles++;
        content = content.replace(/\0/g, '').replace(/\x1b\[[0-9;]*m/g, '');
        errorExamples.startFile(path.basename(file));
        let tailEntry = null;
        for (const row of content.split(/\r?\n/)) {
            const parsed = /^(?:(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?))?\s*)?\s*-\s*(silly|debug|info|warn|warning|error):\s+(.+)$/i.exec(row);
            if (!parsed) {
                errorExamples.addContinuation(row);
                if (tailEntry && row.trim()) {
                    tailEntry.after.push(row);
                    if (tailEntry.after.length > 25) tailEntry.after.shift();
                }
                continue;
            }
            const timestamp = parsed[1] ? `${parsed[1]} ${parsed[2] || '00:00:00'}` : null;
            const time = timestamp ? Date.parse(timestamp.replace(' ', 'T')) : NaN;
            let duplicate = false;
            if (Number.isFinite(time)) {
                if (!result.firstTime || timestamp < result.firstTime) result.firstTime = timestamp;
                if (!result.lastTime || timestamp > result.lastTime) result.lastTime = timestamp;
                const key = createHash('sha256').update(row).digest('hex');
                const previous = seen.get(key);
                if (previous) {
                    if (previous.file !== file) {
                        previous.maximum = Math.max(previous.maximum, previous.count);
                        previous.file = file;
                        previous.count = 0;
                    }
                    previous.count++;
                    duplicate = previous.count <= previous.maximum;
                } else if (seen.size < 250000) {
                    // Preserve same-millisecond repeats: overlapping files contribute
                    // the largest occurrence count, not merely one identical row.
                    seen.set(key, { file, count: 1, maximum: 0 });
                } else result.dedupLimited = true;
                if (duplicate) result.duplicates++;
            }
            errorExamples.addEntry({ row, severity: parsed[3], message: parsed[4], time, timestamp, duplicate });
            tailEntry = null;
            if (duplicate) continue;
            if (Number.isFinite(time)) {
                tailEntry = { row, time, after: [] };
                tailEntries.push(tailEntry);
                tailEntries.sort((a, b) => a.time - b.time);
                if (tailEntries.length > 25) tailEntries.shift();
            }
            const message = parsed[4];
            const host = /^host\.([^\s]+)\s+(.+)$/i.exec(message);
            const controllerStart = host && /^iobroker\.js-controller version\s+([^\s]+)\s+js-controller starting\b/i.exec(host[2]);
            if (controllerStart) result.controllerVersion = controllerStart[1];
            if (controllerStart && parsed[2] && Number.isFinite(time)) addEvent({ type: 'controller', host: host[1], time });
            const processMatch = /^([a-z][a-z0-9_-]*\.\d+) \((\d+)\)/i.exec(message);
            if (processMatch && Number.isFinite(time) && time >= (pidTimes.get(processMatch[1]) ?? -Infinity)) {
                result.processIds.set(processMatch[1], Number(processMatch[2]));
                result.processEvidence.set(processMatch[1], { pid: Number(processMatch[2]), time });
                pidTimes.set(processMatch[1], time);
            }
            const entry = /\s-\s(error|warn(?:ing)?):\s+(.+)/i.exec(row);
            if (entry) {
                const isError = entry[1].toLowerCase() === 'error';
                if (isError) result.errors++; else result.warnings++;
                const match = /^([a-z][a-z0-9_-]*\.\d+)(?:\s|\()/i.exec(entry[2]);
                const instance = /^host\.[^\s]+/i.test(entry[2]) ? 'host' : (match ? match[1] : 'other');
                const count = result.byInstance.get(instance) || { errors: 0, warnings: 0 };
                if (isError) count.errors++; else count.warnings++;
                result.byInstance.set(instance, count);
            }
            const start = host && /^instance system\.adapter\.([a-z0-9_-]+\.\d+)(?: in version "[^"]*"(?: \(non-npm: .*\))?)? started with pid (\d+)\s*$/i.exec(host[2]);
            if (start && parsed[3].toLowerCase() === 'info') {
                const instance = start[1];
                result.starts++;
                result.startsByInstance.set(instance, (result.startsByInstance.get(instance) || 0) + 1);
                if (parsed[2] && Number.isFinite(time)) addEvent({ type: 'start', host: host[1], instance, time });
            }
            const loop = host && /^(?:Do not restart adapter|instance) system\.adapter\.([a-z0-9_-]+\.\d+)(?: because)? restart loop detected\s*$/i.exec(host[2]);
            if (loop && /^(?:error|warn|warning)$/i.test(parsed[3])) {
                result.restarts++;
                const label = loop[1];
                result.loopsByInstance.set(label, (result.loopsByInstance.get(label) || 0) + 1);
            }
        }
    }
    result.rapidStarts = findRapidStarts(result.events);
    const examples = errorExamples.finish();
    result.errorExamples = examples.examples;
    result.errorExamplesOmitted = examples.omitted;
    result.errorExamplesLimited = examples.limited;
    result.tailLines = tailEntries.flatMap(entry => [entry.row, ...entry.after]).slice(-25);
    return result;
}

function findRapidStarts(events) {
    const sessions = new Map();
    const windows = new Map();
    const rapid = new Map();
    for (const event of [...events].sort((a, b) => a.time - b.time || Number(b.type === 'controller') - Number(a.type === 'controller'))) {
        if (event.type === 'controller') {
            sessions.set(event.host, event.time);
            for (const key of windows.keys()) if (key.startsWith(event.host + '\0')) windows.delete(key);
            continue;
        }
        // Bulk adapter starts immediately after a controller restart are expected.
        if (event.time - (sessions.get(event.host) ?? -Infinity) < 60000) continue;
        const key = `${event.host}\0${event.instance}`;
        const times = (windows.get(key) || []).filter(time => event.time - time <= 300000);
        times.push(event.time);
        windows.set(key, times);
        if (times.length >= 5) rapid.set(key, { host: event.host, instance: event.instance, count: times.length });
    }
    return rapid;
}

function classifyRapidStarts(rapidStarts, instanceConfig) {
    const suspected = [], unclassified = [];
    for (const burst of rapidStarts.values()) {
        const config = instanceConfig.get(burst.instance);
        // Current configuration is supporting evidence, not proof of historical intent.
        if (config?.host && config.host !== burst.host) { unclassified.push(burst); continue; }
        if (config && (['schedule', 'once', 'extension'].includes(config.mode) || config.restartSchedule)) continue;
        (config?.mode === 'daemon' ? suspected : unclassified).push(burst);
    }
    return { suspected, unclassified };
}

module.exports = { getLogFiles, analyseLogs, classifyRapidStarts };
