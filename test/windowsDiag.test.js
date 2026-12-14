'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const script = path.resolve(__dirname, '..', 'install', 'windows', 'diagWindows.js');

function runDiag(args) {
    return spawnSync(process.execPath, [script, 'diag', ...args], {
        encoding: 'utf8',
        timeout: 60000,
        windowsHide: true,
    });
}

test('Windows diagnostics shows help', { skip: process.platform !== 'win32' }, () => {
    const result = runDiag(['--help']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Usage: iob diag/);
    assert.match(result.stdout, /--summary/);
});

test('Windows diagnostics rejects unknown options', { skip: process.platform !== 'win32' }, () => {
    const result = runDiag(['--unknown']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unknown option/);
});

test('Windows diagnostics produces and saves a summary', { skip: process.platform !== 'win32' }, t => {
    const result = runDiag(['--summary']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /SUMMARY/);
    assert.match(result.stdout.toLowerCase(), new RegExp(require('node:os').hostname().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(result.stdout, /Windows/);
    assert.match(result.stdout, /Node\.js/);
    const report = /^Diagnostic report: (.+)$/m.exec(result.stdout)?.[1].trim();
    assert.ok(report);
    assert.equal(path.dirname(report), path.join(os.tmpdir(), 'iobroker-diag'));
    t.after(() => fs.unlinkSync(report));
    const footer = `Diagnostic report: ${report}\n\nIOBROKER DIAG COMPLETED\n\n`;
    assert.ok(result.stdout.endsWith(footer));
    const bytes = fs.readFileSync(report);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const saved = bytes.toString('utf8').replace(/^\uFEFF/, '');
    assert.match(result.stdout, /^\[1\/12 \| \d+\.\d+s\] Reading system and installation information - completed/m);
    assert.equal(saved, result.stdout.replace(/^\[\d+\/\d+(?: \| \d+\.\d+s)?\] .*\r?\n/gm, '').slice(0, -footer.length));
    assert.doesNotMatch(saved, /^\[\d+\/\d+(?: \| \d+\.\d+s)?\]/m);
    assert.ok(!saved.includes(report));
});
