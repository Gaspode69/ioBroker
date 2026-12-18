'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { test } = require('node:test');
const { getLogFiles, analyseLogs, classifyRapidStarts } = require('../install/windows/diagWindowsLogs');
const { createErrorExamples } = require('../install/windows/diagWindowsLogExamples');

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
    const result = await analyseLogs([newer,older]);
    assert.equal(result.processIds.get('web.0'),999);
    assert.deepEqual(result.processEvidence.get('web.0'), {pid:999,time:Date.parse('2026-12-10T12:00:00.000')});
});

test('historical error examples include same-process warnings and stack lines amid interleaved adapters', async t => {
    const dir=fixture(t), file=path.join(dir,'iobroker.20261206.log.gz');
    fs.writeFileSync(file,gzipSync([
        '2026-12-06 12:00:00.000 - warn: web.0 (123) Sentry Plugin cannot load package "missing-module"',
        '2026-12-06 12:00:00.010 - warn: admin.0 (456) unrelated secret',
        '2026-12-06 12:00:00.020 - error: web.0 (123) Sentry Plugin disabled because it is not installed completely',
        '2026-12-06 12:00:00.021 - error: web.0 (123)     at load (module.js:10:1)',
        '    at initialize (module.js:20:1)',
        '2026-12-06 12:00:00.030 - info: admin.0 (456) other work',
        '    at unrelated (other.js:1:1)',
        '2026-12-06 12:00:30.000 - warn: web.0 (123)     at tooLate (module.js:30:1)',
    ].join('\n')));
    const result=await analyseLogs([file]);
    assert.equal(result.errors,2); // Existing line counts include formatted error stack lines.
    assert.equal(result.errorExamples.length,1);
    const sample=result.errorExamples[0];
    assert.equal(sample.count,1);
    assert.equal(sample.file,'iobroker.20261206.log.gz');
    assert.match(sample.before.join('\n'),/missing-module/);
    assert.match(sample.after.join('\n'),/at load[\s\S]*at initialize/);
    assert.doesNotMatch(JSON.stringify(sample),/unrelated|tooLate/);
});

test('repeated messages group across instances; newest example wins regardless of file order', async t => {
    const dir=fixture(t), newer=path.join(dir,'new.log'), older=path.join(dir,'old.log');
    fs.writeFileSync(newer,[
        '2026-12-07 12:00:00.000 - warn: web.0 (789) useful cause',
        '2026-12-07 12:00:00.001 - error: web.0 (789) common failure',
    ].join('\n'));
    fs.writeFileSync(older,[
        '2026-12-06 12:00:00.000 - error: admin.0 (456) common failure',
        '2026-12-06 12:00:01.000 - error: admin.0 (456) common failure',
    ].join('\n'));
    const result=await analyseLogs([newer,older]);
    assert.equal(result.errorExamples.length,1);
    assert.equal(result.errorExamples[0].count,3);
    assert.equal(result.errorExamples[0].file,'new.log');
    assert.match(result.errorExamples[0].before[0],/useful cause/);
    assert.deepEqual(new Set(result.errorExamples[0].instances),new Set(['web.0','admin.0']));
});

test('overlapping files do not duplicate error examples and process/file boundaries prevent false context', async t => {
    const dir=fixture(t), first=path.join(dir,'first.log'), copy=path.join(dir,'copy.log.gz');
    const rows=[
        '2026-12-06 12:00:00.000 - warn: web.0 (111) wrong process cause',
        '2026-12-06 12:00:00.001 - error: web.0 (222) failure',
        '    at load (file.js:1:1)',
    ].join('\n');
    fs.writeFileSync(first,rows);fs.writeFileSync(copy,gzipSync(rows));
    const result=await analyseLogs([first,copy]);
    assert.equal(result.errorExamples[0].count,1);
    assert.deepEqual(result.errorExamples[0].before,[]);
    assert.equal(result.errorExamples[0].after.length,1);
    fs.writeFileSync(first,'2026-12-06 12:00:00.000 - warn: web.0 (222) previous file cause');
    fs.writeFileSync(copy,gzipSync('2026-12-06 12:00:00.001 - error: web.0 (222) failure'));
    assert.deepEqual((await analyseLogs([first,copy])).errorExamples[0].before,[]);
});

test('error excerpts bound groups, output, context and line length without changing error counts', async t => {
    const collector=createErrorExamples({maxGroups:2,minExamples:1,maxLineLength:50,afterRows:1});
    collector.startFile('test.log');
    const add=(message,time)=>collector.addEntry({row:'x'.repeat(100)+message,severity:'error',message:`web.0 (1) ${message}`,time,timestamp:String(time)});
    add('failure A',1);collector.addContinuation('    at first (x.js:1:1)');collector.addContinuation('    at second (x.js:2:1)');
    add('failure A',2);add('failure B',3);add('failure C',4);
    const result=collector.finish();
    assert.equal(result.examples.length,1);
    assert.equal(result.examples[0].count,1);
    assert.equal(result.limited,true);
    assert.equal(result.examples[0].timestamp, '4');
    assert.ok(result.examples[0].error.length<=56);
    const dir=fixture(t), file=path.join(dir,'iobroker.current.log');
    fs.writeFileSync(file,'2026-12-06 12:00:00.000 - info: web.0 (1) normal');
    assert.deepEqual((await analyseLogs([file])).errorExamples,[]);
});

test('error groups are ordered newest first regardless of frequency, source or input order', () => {
    const collect = reverse => {
        const collector = createErrorExamples();
        const entries = [];
        const add = (instance, body, time, repeats = 1) => {
            for (let n = 0; n < repeats; n++) entries.push({row: `${instance} ${body}`, severity:'error', message:`${instance} (1) ${body}`, time, timestamp:String(time)});
        };
        for (let n = 0; n < 12; n++) add(`web.${n % 3}`, `Invalid pattern ${n}`, 100 + n, 30);
        add('iot.0', 'Unauthorized', 200, 19);
        add('hue.0', 'Connection failed', 300);
        add('alexa2.0', 'Connection failed differently', 400);
        entries.push({row:'host Sentry module missing', severity:'error', message:'host.test Sentry module missing', time:500, timestamp:'500'});
        collector.startFile('synthetic.log');
        for (const entry of reverse ? entries.reverse() : entries) collector.addEntry(entry);
        return collector.finish();
    };
    for (const reverse of [false, true]) {
        const result = collect(reverse);
        assert.match(result.examples[0].error, /Sentry module missing/);
        assert.equal(result.examples[1].count, 1);
        assert.equal(result.examples.filter(example => example.instances.some(instance => instance.startsWith('web.'))).length, 12);
        assert.ok(result.examples.some(example => example.instances.includes('iot.0')));
        assert.ok(result.examples.some(example => example.instances.includes('hue.0')));
        assert.ok(result.examples.some(example => example.instances.includes('alexa2.0')));
        assert.equal(result.examples.length, 16);
        assert.equal(result.omitted, 0);
        assert.equal(result.limited, false);
    }
    const collector = createErrorExamples();
    collector.startFile('many-adapters.log');
    for (let n = 0; n < 25; n++) collector.addEntry({row:`failure ${n}`,severity:'error',message:`adapter${n}.0 failure ${n}`,time:n,timestamp:String(n)});
    assert.equal(collector.finish().examples.length, 20);
    assert.equal(collector.finish().omitted, 5);
});

test('error examples include older groups to fill the minimum and exclude future and undated errors', async t => {
    const dir = fixture(t), file = path.join(dir, 'iobroker.current.log');
    const end = Date.parse('2026-12-17T20:00:00');
    const start = end - 24 * 60 * 60 * 1000;
    fs.writeFileSync(file, [
        '2026-12-16 19:59:59.999 - error: web.0 (1) repeated failure',
        '2026-12-16 20:00:00.000 - warn: web.0 (1) nearby cause',
        '2026-12-16 20:00:00.000 - error: web.0 (1) repeated failure',
        '2026-12-17 20:00:00.000 - error: web.0 (1) newest failure',
        '2026-12-17 20:00:00.001 - error: web.0 (1) future failure',
        ' - error: web.0 (1) undated failure',
    ].join('\n'));
    const result = await analyseLogs([file], undefined, { errorSince: start, errorUntil: end });
    assert.equal(result.errors, 5);
    assert.equal(result.errorExamples.length, 2);
    assert.match(result.errorExamples[0].error, /newest failure/);
    assert.equal(result.errorExamples[1].count, 2);
    assert.ok(result.errorExamples[1].before.some(row => row.includes('nearby cause')));
    const older = await analyseLogs([file], undefined, { errorSince: end + 2, errorUntil: end + 3 });
    assert.equal(older.errors, 5);
    assert.equal(older.errorExamples.length, 3);
    assert.match(older.errorExamples[0].error, /future failure/);
});

test('selection shows at least 20 groups and every group from the last 24 hours, newest first', () => {
    const until = Date.parse('2026-12-18T12:00:00');
    const since = until - 86400000;
    for (const recentCount of [0, 5, 20, 25]) {
        for (const reverse of [false, true]) {
            const collector = createErrorExamples({since, until});
            collector.startFile('selection.log');
            const entries = Array.from({length:35}, (_, index) => {
                const time = index < recentCount ? since + index : since - 1 - index;
                return {row:`failure ${index}`,severity:'error',message:`web.0 (1) failure ${index}`,time,timestamp:String(time)};
            });
            // The exact window boundary is included; an older occurrence of
            // the same group affects its count, not the number of examples.
            entries.push({...entries[0],time:since-100000,timestamp:'older repetition'});
            for (const entry of reverse ? entries.reverse() : entries) collector.addEntry(entry);
            const result = collector.finish();
            const expected = [...new Set(entries.map(entry => entry.row))].sort((a,b) => {
                const latest = row => Math.max(...entries.filter(entry => entry.row === row).map(entry => entry.time));
                return latest(b) - latest(a);
            }).slice(0, Math.max(20,recentCount));
            assert.deepEqual(result.examples.map(example => example.error),expected);
            assert.equal(result.omitted,35-Math.max(20,recentCount));
            assert.equal(result.examples.find(example => example.error==='failure 0').count,2);
        }
    }
});

test('last 25 log lines span rotated and gzip files, exclude overlaps and retain final lines and stacks', async t => {
    const dir = fixture(t);
    const rows = Array.from({length:30}, (_, n) => `2026-12-17 12:00:${String(n).padStart(2,'0')}.000 - info: web.0 (1) entry ${n}`);
    const old = path.join(dir,'iobroker.2026-12-16.log.gz');
    const copy = path.join(dir,'iobroker.2026-12-16.log');
    const current = path.join(dir,'iobroker.current.log');
    fs.writeFileSync(old, gzipSync(rows.slice(0,28).join('\n')));
    fs.writeFileSync(copy, rows.slice(0,28).join('\n'));
    fs.writeFileSync(current, [...rows.slice(28),'    at final (file.js:1:1)'].join('\n'));
    for (const files of [[current,old,copy],[copy,old,current]]) {
        const result = await analyseLogs(files);
        assert.deepEqual(result.tailLines,[...rows.slice(6),'    at final (file.js:1:1)']);
        assert.equal(result.duplicates,28);
    }
});

test('controller-forwarded errors and stack frames stay with their own stream and file', () => {
    const collector = createErrorExamples();
    collector.startFile('forwarded.log');
    let time = 0;
    const add = message => collector.addEntry({row:message,severity:'error',message,time:++time,timestamp:String(time)});
    add('host.test Caught by controller[1]: This error originated in an async function. The promise rejected with the reason:');
    add('host.test Caught by controller[1]: Error: DB closed');
    add('host.test Caught by controller[2]: independent failure');
    add('host.test ordinary host failure');
    add('host.test Caught by controller[1]:     at EventEmitter.sendCommand (Redis.js:344:28)');
    add('host.test Caught by controller[1]:     at StateRedisClient.setState (states.ts:1001:32)');
    let result = collector.finish();
    assert.equal(result.examples.length, 3);
    const original = result.examples.find(example => example.error.includes('This error originated'));
    assert.equal(original.count, 1);
    assert.equal(original.after.length, 3);
    assert.ok(original.after[0].includes('Error: DB closed'));
    assert.ok(original.after[2].includes('StateRedisClient.setState'));
    assert.ok(!original.after.some(row => /independent|ordinary/.test(row)));
    collector.startFile('different.log');
    add('host.test Caught by controller[1]:     at orphan (other.js:1:1)');
    result = collector.finish();
    assert.equal(result.examples.length, 4);
    assert.equal(original.after.length, 3);
});

test('error examples transform complete rows before truncation, preserving address masking', () => {
    const collector=createErrorExamples({maxLineLength:50,transformRow:row=>row.replace('2001:db8:0:1:2:3:4:5','<IPv6>')});
    collector.startFile('test.log');
    collector.addEntry({row:'x'.repeat(44)+'2001:db8:0:1:2:3:4:5',severity:'error',message:'web.0 (1) failure',time:1,timestamp:'test'});
    assert.equal(collector.finish().examples[0].error,'x'.repeat(44)+'<IPv6>');
});
