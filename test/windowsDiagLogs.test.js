'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { test } = require('node:test');
const { getLogFiles, analyseLogs } = require('../install/windows/diagWindowsLogs');

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iob-diag-logs-'));
    t.after(() => {
        assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
        assert.ok(path.basename(dir).startsWith('iob-diag-logs-'));
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return dir;
}

test('analyses plain and gzip logs, groups starts and loops, strips ANSI and NUL bytes', async t => {
    const dir = fixture(t);
    fs.writeFileSync(path.join(dir, 'iobroker.2026-12-06.log.gz'), gzipSync([
        '2026-12-06 - error: zigbee.0 (123) failed\0',
        '\x1b[33m2026-12-06 - warn: mqtt.0 (124) disconnected\x1b[0m',
        '2026-12-06 - info: host.test instance system.adapter.zigbee.0 started with pid 123',
        '2026-12-06 - error: host.test instance system.adapter.zigbee.0 restart loop detected',
        '',
    ].join('\n')));
    fs.writeFileSync(path.join(dir, 'iobroker.current.log'), [
        '2026-12-07 - info: host.test instance system.adapter.zigbee.0 will be restarted in 30 seconds',
        '2026-12-07 - info: host.test instance system.adapter.zigbee.0 started with pid 456',
        '2026-12-07 - error: zigbee.0 (456) failed again',
        '',
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'unrelated.log'), ' - error: mqtt.0 unrelated');
    const result = await analyseLogs(getLogFiles(dir));
    assert.equal(result.analysed, 2);
    assert.equal(result.errors, 3);
    assert.equal(result.warnings, 1);
    assert.equal(result.starts, 2);
    assert.equal(result.startsByInstance.get('zigbee.0'), 2);
    assert.equal(result.restarts, 1);
    assert.equal(result.loopsByInstance.get('zigbee.0'), 1);
    assert.equal(result.nulFiles, 1);
    assert.deepEqual(result.byInstance.get('zigbee.0'), { errors: 2, warnings: 0 });
    assert.deepEqual(result.skipped, []);
});

test('counts a current.log hard link to a dated log only once', async t => {
    const dir = fixture(t);
    const dated = path.join(dir, 'iobroker.20261207.log');
    fs.writeFileSync(dated, ' - error: mqtt.0 failure\n');
    fs.linkSync(dated, path.join(dir, 'iobroker.current.log'));
    const files = getLogFiles(dir);
    assert.equal(files.length, 1);
    assert.equal((await analyseLogs(files)).errors, 1);
});

test('corrupt archives are reported and do not prevent analysis of other logs', async t => {
    const dir = fixture(t);
    fs.writeFileSync(path.join(dir, 'iobroker.20261206.log.gz'), 'not gzip');
    fs.writeFileSync(path.join(dir, 'iobroker.current.log'), ' - warn: mqtt.0 disconnected\n');
    const result = await analyseLogs(getLogFiles(dir));
    assert.equal(result.analysed, 1);
    assert.equal(result.warnings, 1);
    assert.deepEqual(result.skipped, ['iobroker.20261206.log.gz']);
});

test('bounds decompression and samples complete lines at the start of gzip archives', async t => {
    const dir = fixture(t);
    const first = ' - error: zigbee.0 first\n';
    const file = path.join(dir, 'iobroker.20261206.log.gz');
    fs.writeFileSync(file, gzipSync(first + 'x'.repeat(10000) + '\n - error: zigbee.0 last\n'));
    const result = await analyseLogs([file], 128);
    assert.equal(result.truncated, 1);
    assert.equal(result.errors, 1);
    assert.equal(result.analysed, 1);
});

test('samples the end of plain logs and reports archives over the compressed input limit', async t => {
    const dir = fixture(t);
    const plain = path.join(dir, 'iobroker.current.log');
    fs.writeFileSync(plain, ' - error: mqtt.0 old\n' + 'x'.repeat(256) + '\n - warn: mqtt.0 recent\n');
    const archive = path.join(dir, 'iobroker.20261206.log.gz');
    fs.writeFileSync(archive, Buffer.alloc(129));
    const result = await analyseLogs([plain, archive], 128);
    assert.equal(result.truncated, 1);
    assert.equal(result.errors, 0);
    assert.equal(result.warnings, 1);
    assert.deepEqual(result.skipped, ['iobroker.20261206.log.gz']);
});
