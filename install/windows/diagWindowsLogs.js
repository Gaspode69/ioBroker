'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createGunzip } = require('node:zlib');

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

async function analyseLogs(files, maxBytesPerFile = 32 * 1024 * 1024) {
    const result = {
        errors: 0, warnings: 0, starts: 0, restarts: 0, truncated: 0, nulFiles: 0,
        analysed: 0, skipped: [], controllerVersion: null,
        processIds: new Map(), byInstance: new Map(), startsByInstance: new Map(), loopsByInstance: new Map(),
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
        for (const row of content.split(/\r?\n/)) {
            const controllerStart = /iobroker\.js-controller version\s+([^\s]+)\s+js-controller starting/i.exec(row);
            if (controllerStart) result.controllerVersion = controllerStart[1];
            const processMatch = /\b([a-z][a-z0-9_-]*\.\d+) \((\d+)\)/i.exec(row);
            if (processMatch) result.processIds.set(processMatch[1], Number(processMatch[2]));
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
            const instance = /\bsystem\.adapter\.([a-z0-9_-]+\.\d+)\b/i.exec(row)?.[1];
            if (/\bstarted with pid\b/i.test(row) && instance) {
                result.starts++;
                result.startsByInstance.set(instance, (result.startsByInstance.get(instance) || 0) + 1);
            }
            // An ordinary scheduled restart is not a restart loop.
            if (/\brestart loop detected\b/i.test(row)) {
                result.restarts++;
                const label = instance || 'unknown';
                result.loopsByInstance.set(label, (result.loopsByInstance.get(label) || 0) + 1);
            }
        }
    }
    return result;
}

module.exports = { getLogFiles, analyseLogs };
