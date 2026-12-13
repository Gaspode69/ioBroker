'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { test } = require('node:test');
const { getLogFiles, analyseLogs, classifyRapidStarts } = require('../install/windows/diagWindowsLogs');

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

test('deduplicates dated copies and gzip overlaps, but preserves distinct events and same-file repetitions', async t => {
    const dir = fixture(t);
    const start = '2026-12-10 12:00:00.000 - info: host.test instance system.adapter.web.0 in version "1.0.0" started with pid 123';
    const error = '2026-12-10 12:00:01.000 - error: web.0 (123) failed';
    const first = path.join(dir,'iobroker.20261210.log');
    const second = path.join(dir,'iobroker.20261210.log.gz');
    fs.writeFileSync(first, `${start}\n${error}\n${error}\n`);
    fs.writeFileSync(second, gzipSync(`${start}\n${error}\n${start.replace('12:00:00','12:00:02')}\n`));
    const result = await analyseLogs([first,second]);
    assert.equal(result.starts, 2);
    assert.equal(result.errors, 2);
    assert.equal(result.duplicates, 2);
    assert.equal(result.firstTime, '2026-12-10 12:00:00.000');
    assert.equal(result.lastTime, '2026-12-10 12:00:02.000');
});

test('quoted, embedded and malformed start/loop messages do not become lifecycle events', async t => {
    const dir = fixture(t);
    const file = path.join(dir,'iobroker.current.log');
    fs.writeFileSync(file, [
        '2026-12-10 12:00:00.000 - warn: javascript.0 (9) quote: host.test instance system.adapter.web.0 started with pid 123',
        '2026-12-10 12:00:00.001 - error: javascript.0 (9) restart loop detected system.adapter.web.0',
        '2026-12-10 12:00:00.002 - info: host.test instance system.adapter.web.0 started with pid invalid',
        '2026-12-10 12:00:00.003 - warn: host.test Do not restart adapter system.adapter.web.0 because restart loop detected',
    ].join('\n'));
    const result = await analyseLogs([file]);
    assert.equal(result.starts,0);
    assert.equal(result.restarts,1);
});

test('rapid starts are time-based, chronological and separate from controller-reported loops and schedules', async t => {
    const dir = fixture(t);
    const file = path.join(dir,'iobroker.current.log');
    const start = (instance, second) => `2026-12-10 12:05:${String(second).padStart(2,'0')}.000 - info: host.test instance system.adapter.${instance} started with pid ${100+second}`;
    const rows = [];
    for (const instance of ['web.0','ical.0','unknown.0','planned.0']) for(let i=0;i<5;i++) rows.push(start(instance,i*10));
    // Out-of-order input must not affect the time window.
    fs.writeFileSync(file,rows.reverse().join('\n'));
    const result = await analyseLogs([file]);
    assert.equal(result.restarts,0);
    const classified = classifyRapidStarts(result.rapidStarts,new Map([
        ['web.0',{mode:'daemon',host:'test'}],['ical.0',{mode:'schedule'}],['planned.0',{mode:'daemon',restartSchedule:'* * * * *'}],
    ]));
    assert.equal(classified.suspected.length,1);
    assert.equal(classified.suspected[0].instance,'web.0');
    assert.equal(classified.unclassified.length,1);
    assert.equal(classified.unclassified[0].instance,'unknown.0');
    fs.writeFileSync(file,[
        '2026-12-10 12:05:00.000 - info: host.test iobroker.js-controller version 7.2.5 js-controller starting',
        ...rows,
    ].join('\n'));
    assert.equal((await analyseLogs([file])).rapidStarts.size,0);
    fs.writeFileSync(file,Array.from({length:5},(_,i)=>start('web.0',0).replace('12:05:',`12:${String(i*6).padStart(2,'0')}:`)).join('\n'));
    assert.equal((await analyseLogs([file])).rapidStarts.size,0);
});

test('PID evidence uses event timestamps instead of file ordering', async t => {
    const dir = fixture(t);
    const newer=path.join(dir,'new.log'), older=path.join(dir,'old.log');
    fs.writeFileSync(newer,'2026-12-10 12:00:00.000 - info: web.0 (999) running\n');
    fs.writeFileSync(older,'2026-12-09 12:00:00.000 - info: web.0 (888) old\n');
    assert.equal((await analyseLogs([newer,older])).processIds.get('web.0'),999);
});
