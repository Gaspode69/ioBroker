'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

test('diagnostic output reports npm problems, COM devices and loop instances with masked addresses', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'iob-diag-output-'));
    t.after(() => {
        assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
        assert.ok(path.basename(root).startsWith('iob-diag-output-'));
        fs.rmSync(root, { recursive: true, force: true });
    });
    for (const dir of ['iobroker-data', 'node_modules/iobroker.js-controller', 'node_modules/iobroker.web', 'log', 'tools/node_modules/npm/bin']) {
        fs.mkdirSync(path.join(root, dir), { recursive: true });
    }
    fs.writeFileSync(path.join(root, 'node_modules/iobroker.js-controller/iobroker.js'), '');
    fs.writeFileSync(path.join(root, 'node_modules/iobroker.js-controller/package.json'), '{"version":"8.0.0-beta.7"}');
    fs.writeFileSync(path.join(root, 'node_modules/iobroker.web/package.json'), '{"version":"9.1.4"}');
    fs.writeFileSync(path.join(root, 'iobroker-data/iobroker.json'), '{"system":{"hostname":"test-local"}}');
    const ipv6Addresses = ['fe80::723e:7ca:789d:a5aa%56', '2001:db8::1234', '2001:DB8:0:1:2:3:4:5', '::ffff:192.0.2.128', 'fe80::1%Ethernet_2'];
    for (const tool of ['npm', 'npx']) fs.writeFileSync(path.join(root, `tools/node_modules/npm/bin/${tool}-cli.js`), '');
    fs.writeFileSync(path.join(root, 'versions.json'), '{"nodeJsRecommended":24,"npmRecommended":11}');
    fs.writeFileSync(path.join(root, 'log/iobroker.current.log'), [
        '2026-12-06 12:00:00.000 - warn: web.0 (123) Sentry Plugin cannot load package "missing-module" from 192.168.1.23',
        '2026-12-06 12:00:00.000 - warn: web.0 (123) '.padEnd(990,'q')+'2001:DB8:0:1:2:3:4:5',
        '2026-12-06 12:00:00.001 - error: web.0 (123) Sentry Plugin disabled because it is not installed completely',
        '    at load (module.js:10:1)',
        ...Array.from({length:30},(_,index)=>'2026-12-06 12:01:00.000 - info: web.0 (123) filler '+index),
        '2026-12-07 - info: host.test iobroker.js-controller version 8.0.0 js-controller starting',
        '2026-12-07 - error: zigbee.0 (123) failed at 192.168.1.23',
        '2026-12-07 - error: host.test instance system.adapter.zigbee.0 restart loop detected',
        `2026-12-07 - info: mqtt.0 endpoints ${ipv6Addresses.join(' ')} http://[2001:db8::beef]:8081/path 2001:db8::99. loopback ::1 unspecified ::`,
        '2026-12-07 - error: sql.0 (456) Cannot insert INSERT INTO `iobroker`.ts_number (id, ts, val, ack, _from, q) VALUES (379, 1797521615166, 12.3456789, 1, 25, 0);: Error: Duplicate entry (id: google-sharedlocations2.0.users.111111111111111111111.lat)',
        '2026-12-07 - error: sql.0 (456) Cannot insert INSERT INTO `iobroker`.ts_string (id, ts, val) VALUES (42, 1797521615166, \'private SQL text; name\');: Error: Duplicate entry \'private SQL text; name\' for key \'PRIMARY\' (id: userdata.message)',
        '',
    ].join('\n').replace(/2026-12-0[67](?: 12:\d{2}:\d{2}\.\d{3})?/g, value => {
        const offset = Date.parse(value.replace(' ', 'T')) - Date.parse('2026-12-06T12:00:00');
        const date = new Date(Date.now() - 13 * 60 * 60 * 1000 + offset);
        return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().replace('T', ' ').slice(0, -1);
    }));
    const preload = path.join(root, 'fixture.cjs');
    fs.writeFileSync(preload, `
const path = require('node:path');
const fs = require('node:fs');
const openSync = fs.openSync;
const realSpawnSync = require('node:child_process').spawnSync;
if (process.env.IOB_DIAG_FIXTURE_TTY) Object.defineProperty(process.stdout, 'isTTY', {value:true});
fs.openSync = function(file, ...args) {
    if (args[0] === 'wx' && path.basename(file).startsWith('iob-diag-') &&
        (process.env.IOB_DIAG_FIXTURE_REPORT_FAIL === 'all' ||
        (process.env.IOB_DIAG_FIXTURE_REPORT_FAIL === 'local' && path.dirname(file) === path.join(process.cwd(), 'log')))) {
        throw new Error('Report directory is not writable');
    }
    return openSync.call(this, file, ...args);
};
require('node:child_process').spawnSync = (command, args, options) => {
    const ok = stdout => ({ status: 0, stdout, stderr: '' });
    if (/where\\.exe$/i.test(command)) return ok(path.join(process.cwd(), 'tools', args[0]));
    if (/powershell\\.exe$/i.test(command)) {
        const script = args.includes('-EncodedCommand') ? Buffer.from(args.at(-1), 'base64').toString('utf16le') : args.at(-1);
        if (/SetBufferSize|SetWindowSize|SetWindowPosition/.test(script)) throw new Error('Diagnostics must leave console geometry unchanged');
        if (process.env.IOB_DIAG_FIXTURE_CRASH) throw new Error('Synthetic diagnostic failure');
        if (script.includes('Get-Command')) return ok(path.join(process.cwd(), 'tools', /npx/.test(script) ? 'npx.cmd' : 'npm.cmd'));
        if (script.includes('Get-WinEvent')) {
            const mode = process.env.IOB_DIAG_FIXTURE_EVENTS;
            if (mode === 'timeout') return {status:null,error:new Error('timeout'),stdout:'',stderr:''};
            const system = mode !== 'failed';
            const application = !['failed','partial'].includes(mode);
            return ok(JSON.stringify({Available:system || application, Complete:system && application,
                Logs:[{Name:'System',Available:system,Count:system ? 0 : null,ErrorCategory:system ? null : 'PermissionDenied'},
                      {Name:'Application',Available:application,Count:application ? 0 : null,ErrorCategory:application ? null : 'PermissionDenied'}],
                Sampled:system || application ? 0 : null,Critical:system || application ? 0 : null,
                Errors:system || application ? 0 : null,ServiceControlErrors:system || application ? 0 : null,Groups:[]}));
        }
        if (script.includes('Get-Service -ErrorAction')) return ok(JSON.stringify({Name:'ioBroker',State:process.env.IOB_DIAG_FIXTURE_SERVICE_STOPPED ? 'Stopped' : 'Running',StartMode:'Automatic'}));
        if (script.includes('Win32_Service')) return ok(JSON.stringify({ProcessId:3548,PathName:path.join(process.cwd(),'daemon/iobroker.exe')}));
        if (script.includes('Win32_Process') && process.env.IOB_DIAG_FIXTURE_NO_PROCESSES) return ok('[]');
        if (script.includes('Win32_Process')) return ok(JSON.stringify([
            {ProcessId:3548,Name:'iobroker.exe',CommandLine:path.join(process.cwd(),'daemon/iobroker.exe'),WorkingSetSize:28730982},
            {ProcessId:5108,ParentProcessId:3548,Name:'node.exe',CommandLine:'node "'+path.join(process.cwd(),'controller.js')+'"',WorkingSetSize:620547277},
            {ProcessId:52,ParentProcessId:5108,Name:'node.exe',CommandLine:'node "'+path.join(process.cwd(),'node_modules/iobroker.web/main.js')+'" --instance 0',WorkingSetSize:1024},
            {ProcessId:53,ParentProcessId:52,Name:'conhost.exe',CommandLine:'conhost.exe secret-command-line',WorkingSetSize:1024},
            {ProcessId:456,ParentProcessId:5108,Name:'node.exe',CommandLine:'io.sql.0',CreationDate:new Date(Date.now()-14*60*60*1000).toISOString(),WorkingSetSize:1024},
            {ProcessId:457,ParentProcessId:456,Name:'conhost.exe',CommandLine:'conhost.exe',WorkingSetSize:1024},
            {ProcessId:9999,Name:'node.exe',CommandLine:'node C:/other/controller.js',WorkingSetSize:900000000}
        ]));
        if (script.includes('Win32_PageFileUsage')) return ok(JSON.stringify({Configured:['?:\\\\pagefile.sys'],AutomaticManaged:true,ConfiguredAvailable:true,UsageAvailable:true,Usage:[{Name:'C:\\\\pagefile.sys',CurrentUsage:0,AllocatedBaseSize:1280,PeakUsage:0}]}));
        if (script.includes('Microsoft.Update.Session')) {
            const mode = process.env.IOB_DIAG_FIXTURE_WINDOWS_UPDATES;
            if (mode === 'metadata') {
                const fixture = \`
$script:fixtureUpdates = [Collections.ArrayList]@(
    [pscustomobject]@{Title='Regular security update';BrowseOnly=$false;AutoSelectOnWebSites=$true;IsMandatory=$false},
    [pscustomobject]@{Title='Optional driver';BrowseOnly=$false;AutoSelectOnWebSites=$false;IsMandatory=$false},
    [pscustomobject]@{Title='Optional preview';BrowseOnly=$true;AutoSelectOnWebSites=$true;IsMandatory=$false},
    [pscustomobject]@{Title='Mandatory update';BrowseOnly=$false;AutoSelectOnWebSites=$false;IsMandatory=$true},
    [pscustomobject]@{Title='Automatic driver';BrowseOnly=$false;AutoSelectOnWebSites=$true;IsMandatory=$false}
)
function New-Object {
    param([string]$ComObject)
    $session = [pscustomobject]@{}
    $session | Add-Member ScriptMethod CreateUpdateSearcher {
        $searcher = [pscustomobject]@{}
        $searcher | Add-Member ScriptMethod Search { param($criteria); [pscustomobject]@{Updates=$script:fixtureUpdates} }
        $searcher
    }
    $session
}
\`;
                return realSpawnSync(command, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(fixture + script, 'utf16le').toString('base64')], options);
            }
            if (mode === 'unavailable') return ok('{"Available":false}');
            const regular = mode === 'optional-only' || mode === 'none' ? [] : ['Regular security update'];
            const optional = mode === 'none' ? [] : ['Optional driver', 'Optional preview'];
            const group = titles => ({ Count: titles.length, RebootRequired: false, Titles: titles });
            return ok(JSON.stringify({ Available: true, Regular: group(regular), Optional: group(optional) }));
        }
        if (script.includes('Win32_PnPEntity')) return ok('{"Devices":[{"Name":"USB Serial (COM3)","Status":"OK"}]}');
        if (script.includes('CurrentVersion') && script.includes('BuildNumber')) return ok('{"Caption":"Windows 11","BuildNumber":"26100"}');
        if (script.includes('SystemManufacturer')) return ok('{}');
        return ok('[]');
    }
    if (/npm-cli\\.js$/.test(args[0])) {
        if (args.includes('ls') && process.env.IOB_DIAG_FIXTURE_NPM_UNAVAILABLE) return { status: null, error: new Error('timeout'), stdout: '', stderr: '' };
        if (args.includes('ls')) {
            if (!args.includes('--long') || !args.includes('--offline') || !args.includes('--logs-max=0')) throw new Error('npm diagnostics must use bounded local metadata');
            const api={version:'1.10.0',path:path.join(process.cwd(),'node_modules/plugin/node_modules/@opentelemetry/api'),invalid:true,resolved:'https://user:secret@example.invalid/api.tgz'};
            return {status:1,stdout:JSON.stringify({problems:['invalid: @opentelemetry/api@1.10.0 192.168.1.23'],dependencies:{
                'iobroker.js-controller':{version:'8.0.0',dependencies:{'@iobroker/plugin-sentry':{version:'3.2.1',_dependencies:{'@opentelemetry/api':'^1.9.1'},dependencies:{
                    '@opentelemetry/api':api,'@opentelemetry/sdk-trace-base':{version:'2.12.1',peerDependencies:{'@opentelemetry/api':'>=1.3.0 <1.10.0'},dependencies:{'@opentelemetry/api':api}}
                }}}}
            }}),stderr:'ELSPROBLEMS'};
        }
        return ok('11.0.0');
    }
    if (/npx-cli\\.js$/.test(args[0])) return ok('11.0.0');
    if (/iobroker\\.js$/.test(args[0])) {
        if (process.env.IOB_DIAG_FIXTURE_STOPPED) {
            if (args[1] !== 'status') throw new Error('Stopped controller must not receive live queries');
            return { status: 1, stdout: 'ioBroker is not running on this host.', stderr: '' };
        }
        const statusMode = process.env.IOB_DIAG_FIXTURE_STATUS;
        if (statusMode && statusMode !== 'slow' && args[1] !== 'status') throw new Error('Unknown controller status must not trigger live queries');
        if (args[1] === 'status') {
            if (options.timeout !== 30000) throw new Error('Controller status must have a 30-second budget');
            if (statusMode === 'timeout') return {status:null,error:Object.assign(new Error('timeout'),{code:'ETIMEDOUT'}),stdout:'',stderr:''};
            if (statusMode === 'error') return {status:null,error:Object.assign(new Error('missing command'),{code:'ENOENT'}),stdout:'',stderr:''};
            if (statusMode === 'exit') return {status:1,stdout:'',stderr:'Database connection failed'};
            if (statusMode === 'empty') return ok('');
            // A query taking 15 seconds would have exceeded the former budget.
            if (statusMode === 'slow' && options.timeout < 15000) return {status:null,error:Object.assign(new Error('timeout'),{code:'ETIMEDOUT'}),stdout:'',stderr:''};
        }
        if (args[1] === 'update') throw new Error('Diagnostics must not refresh repositories or update admin states');
        if (args[1] === 'status') return ok('ioBroker is running on this host.');
        if (args[1] === 'list' && args[2] === 'hosts') {
            const remote = 'remote remote (version: 9.0.0, hostname: remote, alive, uptime: 10)';
            if (process.env.IOB_DIAG_FIXTURE_HOST_MISSING) return ok(remote);
            const version = process.env.IOB_DIAG_FIXTURE_HOST_OLD ? '7.0.0' : process.env.IOB_DIAG_FIXTURE_HOST_BASE ? '8.0.0' : '8.0.0-beta.7';
            return ok(remote + '\\n' + 'test-local Local Controller (version: ' + version + ', hostname: test-local  , alive, uptime: 20)');
        }
        const cacheMode = process.env.IOB_DIAG_FIXTURE_CACHE;
        const repoMode = process.env.IOB_DIAG_FIXTURE_REPO;
        if (args[1] === 'object' && ['system.config','system.repositories'].includes(args[3]) && options.timeout !== 30000) throw new Error('Cache queries need a bounded 30-second budget');
        if (args[1] === 'object' && args[3] === 'system.config') {
            if (repoMode) return ok(JSON.stringify({common:{activeRepo:repoMode === 'mixed' ? ['Stable (default)','stable'] : repoMode === 'beta' ? 'stable' : 'Stable (default)'}}));
            if (cacheMode === 'config-timeout') return {status:null,error:Object.assign(new Error('secret'),{code:'ETIMEDOUT'}),stdout:'',stderr:'secret'};
            return ok(JSON.stringify({common:{activeRepo:'stable'}}));
        }
        if (args[1] === 'object' && args[3] === 'system.repositories') {
            if (repoMode) return ok(JSON.stringify({native:{repositories:{
                'Stable (default)':{link:'https://download.iobroker.net/sources-dist.json',json:null},
                stable:{link:'https://download.iobroker.net/sources-dist-latest.json',json:null}
            }}}));
            if (cacheMode === 'timeout') return {status:null,error:Object.assign(new Error('secret'),{code:'ETIMEDOUT'}),stdout:'',stderr:'secret'};
            if (cacheMode === 'oversized') return {status:null,error:Object.assign(new Error('secret'),{code:'ENOBUFS'}),stdout:'',stderr:'secret'};
            if (cacheMode === 'exit') return {status:3,stdout:'',stderr:'secret password/path'};
            if (cacheMode === 'bad-json') return ok('secret not JSON');
            return ok(JSON.stringify({native:{repositories:{stable:{json:cacheMode === 'empty-cache' ? null : {'js-controller':{version:'8.0.0'},web:{version:'9.7.0'}}}}}}));
        }
        if (args[1] === 'object') return ok('{"native":{"auth":true}}');
        return ok('');
    }
    return ok('');
};
`);
    const script = path.resolve(__dirname, '../install/windows/diagWindows.js');
    const execute = (options, extraEnv = {}) => {
        const result = spawnSync(process.execPath, ['--require', preload, script, 'diag', ...options], {
            cwd: root, encoding: 'utf8', timeout: 10000, env: { ...process.env, ...extraEnv },
        });
        if (extraEnv.IOB_DIAG_FIXTURE_REPORT_FAIL !== 'all') {
            const label = options.includes('--de') ? 'Diagnosebericht' : 'Diagnostic report';
            const report = new RegExp(`^${label}: (.+)$`, 'm').exec(result.stdout)?.[1].trim();
            assert.ok(report, result.stderr);
            const completed = options.includes('--de') ? 'IOBROKER DIAG ABGESCHLOSSEN' : 'IOBROKER DIAG COMPLETED';
            const footer = `${label}: ${report}\n\n${completed}\n\n`;
            assert.ok(result.stdout.endsWith(footer), 'Console must finish with report path, completion message and a blank line');
            const bytes = fs.readFileSync(report);
            assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
            const saved = bytes.toString('utf8').replace(/^\uFEFF/, '');
            assert.ok(!saved.includes(report), 'Report path must not appear in the report file');
            if (extraEnv.IOB_DIAG_FIXTURE_REPORT_FAIL === 'local') {
                assert.equal(path.dirname(report), path.join(os.tmpdir(), 'iobroker-diag'));
                assert.ok(saved.includes(result.stderr.trim()));
                t.after(() => fs.unlinkSync(report));
            } else {
                assert.equal(path.dirname(report), path.join(root, 'log'));
                const reportOutput = result.stdout.replace(/^\[\d+\/\d+\] [^\r\n]*\r/gm, '').replace(/^\[\d+\/\d+(?: \| \d+\.\d+s)?\] .*\r?\n/gm, '');
                assert.equal(saved, reportOutput.slice(0, -footer.length), 'Report must contain the diagnostic output without progress or its path footer');
                assert.doesNotMatch(saved, /^\[\d+\/\d+(?: \| \d+\.\d+s)?\]/m, 'Progress must remain console-only');
            }
        }
        return result;
    };
    const full = execute([]);
    assert.equal(full.status, 0, full.stderr);
    assert.match(full.stdout, /invalid: @opentelemetry\/api@1\.10\.0/);
    assert.match(full.stdout, /iobroker\.js-controller@8\.0\.0 -> @iobroker\/plugin-sentry@3\.2\.1 -> @opentelemetry\/api@1\.10\.0/);
    assert.match(full.stdout, /@iobroker\/plugin-sentry@3\.2\.1: dependency @opentelemetry\/api "\^1\.9\.1"/);
    assert.match(full.stdout, /@opentelemetry\/sdk-trace-base@2\.12\.1: peer @opentelemetry\/api ">=1\.3\.0 <1\.10\.0"/);
    assert.doesNotMatch(full.stdout,/secret@example/);
    assert.match(full.stdout, /USB Serial \(COM3\)/);
    assert.match(full.stdout, /Restart loops detected by js-controller/);
    assert.match(full.stdout, /zigbee\.0/);
    const examples=full.stdout.split('*** REPRESENTATIVE LOG ERRORS ***')[1].split('*** LAST 25 LOG LINES ***')[0];
    assert.match(examples,/missing-module[\s\S]*Sentry Plugin disabled[\s\S]*at load/);
    assert.doesNotMatch(examples,/q2001:/);
    assert.match(examples,/q<IPv6>/);
    assert.doesNotMatch(full.stdout.split('*** LAST 25 LOG LINES ***')[1],/Sentry Plugin disabled/);
    assert.match(full.stdout, /Windows service wrapper\s+PID 3548/);
    assert.match(full.stdout, /js-controller\s+PID 5108/);
    assert.match(full.stdout, /conhost\.exe \[web\.0\]\s+PID 53/);
    assert.match(full.stdout, /sql\.0\s+PID 456/);
    assert.match(full.stdout, /conhost\.exe \[sql\.0\]\s+PID 457/);
    assert.doesNotMatch(full.stdout, /secret-command-line/);
    assert.doesNotMatch(full.stdout, /PID 9999/);
    assert.match(full.stdout, /Pagefile management\s*: Automatic \(Windows\)/);
    assert.match(full.stdout, /0 MiB used \/ 1280 MiB allocated/);
    assert.match(full.stdout, /192\.168\.1\.xxx/);
    assert.doesNotMatch(full.stdout, /12\.3456789|111111111111111111111/);
    assert.doesNotMatch(full.stdout, /1797521615166/);
    assert.doesNotMatch(full.stdout, /private SQL text/);
    assert.match(full.stdout, /Duplicate entry '<SQLValue>' for key 'PRIMARY'/);
    assert.match(full.stdout, /VALUES \(<SQLValue>, <SQLValue>, <SQLValue>/);
    assert.match(full.stdout, /google-sharedlocations2\.0\.users\.<GoogleUser>\.lat/);
    const tail = full.stdout.split('*** LAST 25 LOG LINES ***')[1];
    assert.match(tail, /<SQLValue>/);
    assert.match(tail, /<GoogleUser>/);
    assert.doesNotMatch(full.stdout, /192\.168\.1\.23/);
    for (const address of [...ipv6Addresses, '2001:db8::beef', '2001:db8::99']) assert.ok(!full.stdout.includes(address), address);
    assert.match(full.stdout, /http:\/\/\[<IPv6>\]:8081\/path/);
    assert.match(full.stdout, /<IPv6>\. loopback ::1 unspecified ::/);
    assert.match(full.stdout, /js-controller running\s*: 8\.0\.0-beta\.7/);
    assert.doesNotMatch(full.stdout, /is still running|Restart ioBroker/);
    const updatesSection = full.stdout.split('*** WINDOWS UPDATE ***')[1].split('*** WINDOWS EVENTS AND SERVICES ***')[0];
    assert.match(updatesSection, /Regular updates\s*: 1[\s\S]*Regular security update[\s\S]*Optional updates\s*: 2[\s\S]*Optional driver[\s\S]*Optional preview/);
    assert.match(full.stdout, /1 regular Windows update\(s\) are pending/);

    const summary = execute(['--summary']);
    for (const options of [[], ['--summary']]) {
        const renamedStable=execute(options,{IOB_DIAG_FIXTURE_REPO:'stable'});
        assert.equal(renamedStable.status,0,renamedStable.stderr);
        assert.doesNotMatch(renamedStable.stdout,/The active repository is/);
        assert.match(renamedStable.stdout,/Unavailable repo caches\s*: Stable \(default\)/);
        for (const mode of ['beta','mixed']) {
            const beta=execute(options,{IOB_DIAG_FIXTURE_REPO:mode});
            assert.equal(beta.status,0,beta.stderr);
            assert.match(beta.stdout,/The active repository is stable\./);
            assert.doesNotMatch(beta.stdout,/The active repository is Stable \(default\)/);
        }
    }
    assert.equal(summary.status, 0, summary.stderr);
    assert.match(summary.stdout, /npm dependency problems\s*: 1/);
    assert.match(summary.stdout, /zigbee\.0\s*: 1/);
    assert.doesNotMatch(summary.stdout, /USB \/ SERIAL DEVICES|BASE SYSTEM/);
    assert.doesNotMatch(summary.stdout,/REPRESENTATIVE LOG ERRORS|missing-module/);
    assert.match(summary.stdout, /Regular Windows updates\s*: 1/);
    assert.match(summary.stdout, /Optional Windows updates\s*: 2/);
    const tty = execute(['--summary'], {IOB_DIAG_FIXTURE_TTY:'1'});
    assert.equal(tty.status, 0, tty.stderr);
    assert.match(tty.stdout, /\[1\/12\] Reading system and installation information\r\[1\/12 \|/);
    assert.match(summary.stdout, /Event log queries\s*: complete sample/);
    for (const options of [[], ['--summary']]) {
        const partial = execute(options, {IOB_DIAG_FIXTURE_EVENTS:'partial'});
        assert.equal(partial.status, 0, partial.stderr);
        assert.match(partial.stdout, /Event log queries\s*: partial sample/);
        assert.match(partial.stdout, /Application\s*: unavailable \(PermissionDenied\)/);
        for (const mode of ['failed','timeout']) {
            const failed = execute(options, {IOB_DIAG_FIXTURE_EVENTS:mode});
            assert.equal(failed.status, 0, failed.stderr);
            assert.match(failed.stdout, /Event log queries\s*: unavailable/);
            assert.doesNotMatch(failed.stdout, /Events sampled\s*: 0|Critical\/error events\s*: 0/);
        }
    }

    const optionalOnly = execute(['--summary'], { IOB_DIAG_FIXTURE_WINDOWS_UPDATES: 'optional-only' });
    assert.equal(optionalOnly.status, 0, optionalOnly.stderr);
    assert.match(optionalOnly.stdout, /Regular Windows updates\s*: 0/);
    assert.match(optionalOnly.stdout, /Optional Windows updates\s*: 2/);
    assert.doesNotMatch(optionalOnly.stdout, /Windows update\(s\) are pending/);
    const unavailableUpdates = execute(['--summary'], { IOB_DIAG_FIXTURE_WINDOWS_UPDATES: 'unavailable' });
    assert.equal(unavailableUpdates.status, 0, unavailableUpdates.stderr);
    assert.match(unavailableUpdates.stdout, /Regular Windows updates\s*: unavailable/);
    assert.match(unavailableUpdates.stdout, /Optional Windows updates\s*: unavailable/);
    const noUpdates = execute(['--summary'], { IOB_DIAG_FIXTURE_WINDOWS_UPDATES: 'none' });
    assert.equal(noUpdates.status, 0, noUpdates.stderr);
    assert.match(noUpdates.stdout, /Regular Windows updates\s*: 0/);
    assert.match(noUpdates.stdout, /Optional Windows updates\s*: 0/);
    assert.doesNotMatch(noUpdates.stdout, /Windows update\(s\) are pending/);
    if (process.platform === 'win32') {
        const metadata = execute([], { IOB_DIAG_FIXTURE_WINDOWS_UPDATES: 'metadata' });
        assert.equal(metadata.status, 0, metadata.stderr);
        const section = metadata.stdout.split('*** WINDOWS UPDATE ***')[1].split('*** WINDOWS EVENTS AND SERVICES ***')[0];
        assert.match(section, /Regular updates\s*: 3[\s\S]*Regular security update[\s\S]*Mandatory update[\s\S]*Automatic driver[\s\S]*Optional updates\s*: 2[\s\S]*Optional driver[\s\S]*Optional preview/);
    }

    const germanSummary = execute(['--summary', '--de']);
    assert.equal(germanSummary.status, 0, germanSummary.stderr);
    assert.match(germanSummary.stdout, /ZUSAMMENFASSUNG/);

    const unmasked = execute(['--unmask']);
    assert.equal(unmasked.status, 0, unmasked.stderr);
    assert.match(unmasked.stdout, /192\.168\.1\.23/);
    assert.match(unmasked.stdout, /private SQL text; name/);
    assert.match(unmasked.stdout, /12\.3456789/);
    assert.match(unmasked.stdout, /111111111111111111111/);
    for (const address of ipv6Addresses) assert.ok(unmasked.stdout.includes(address), address);

    const oldHost = execute([], { IOB_DIAG_FIXTURE_HOST_OLD: '1' });
    assert.equal(oldHost.status, 0, oldHost.stderr);
    assert.match(oldHost.stdout, /WARNING: Installed package 8\.0\.0-beta\.7; host-reported version 7\.0\.0/);
    assert.doesNotMatch(oldHost.stdout, /Restart ioBroker/);
    for (const options of [[],['--summary']]) {
        for (const [mode,reason] of [['timeout','query exceeded 30-second time limit'],['oversized','output limit exceeded'],['exit','command failed (3)'],['bad-json','invalid JSON/object response'],['empty-cache',null],['config-timeout','query exceeded 30-second time limit']]) {
            const cache = execute(options,{IOB_DIAG_FIXTURE_CACHE:mode});
            assert.equal(cache.status,0,cache.stderr);
            assert.match(cache.stdout,/Packages without cache data\s*: 1 /);
            assert.doesNotMatch(cache.stdout,/  web\s*: version missing from cache|secret/);
            assert.match(cache.stdout,/js-controller\s*: prerelease version/);
            if (reason) assert.ok(cache.stdout.includes(reason),mode);
            else assert.doesNotMatch(cache.stdout,/Cache query\s*:/);
        }
    }
    for (const options of [[],['--summary'],['--summary','--de']]) {
        const baseHost = execute(options, {IOB_DIAG_FIXTURE_HOST_BASE:'1'});
        assert.equal(baseHost.status,0,baseHost.stderr);
        assert.doesNotMatch(baseHost.stdout,/is still running|Restart ioBroker|ioBroker neu starten/);
        if (options.includes('--de')) {
            assert.match(baseHost.stdout,/8\.0\.0 \(Host-Angabe\)/);
            assert.match(baseHost.stdout,/1 erkannt; Prüfung unvollständig/);
            assert.match(baseHost.stdout,/js-controller\s*: Vorabversion/);
        } else {
            assert.match(baseHost.stdout,/js-controller running\s*: 8\.0\.0 \(host report\)/);
            assert.match(baseHost.stdout,/same base version/);
            assert.match(baseHost.stdout,/Pending updates \(cache\)\s*: 1 detected; assessment incomplete/);
            assert.match(baseHost.stdout,/js-controller\s*: prerelease version/);
            if (!options.length) assert.match(baseHost.stdout,/web\s*: 9\.1\.4 -> 9\.7\.0/);
        }
    }
    const missingHost = execute([], { IOB_DIAG_FIXTURE_HOST_MISSING: '1' });
    assert.equal(missingHost.status, 0, missingHost.stderr);
    assert.match(missingHost.stdout, /js-controller running\s*: unknown/);
    assert.doesNotMatch(missingHost.stdout, /is still running|Restart ioBroker/);

    const unavailable = execute(['--summary'], { IOB_DIAG_FIXTURE_NPM_UNAVAILABLE: '1' });
    assert.equal(unavailable.status, 0, unavailable.stderr);
    assert.match(unavailable.stdout, /npm dependency problems\s*: unavailable/);

    for (const options of [[], ['--summary']]) {
        const stoppedEmpty = execute(options, { IOB_DIAG_FIXTURE_STOPPED: '1', IOB_DIAG_FIXTURE_NO_PROCESSES: '1' });
        assert.equal(stoppedEmpty.status, 0, stoppedEmpty.stderr);
        assert.match(stoppedEmpty.stdout, /Process assignment\s*: controller stopped; no processes assigned/);
        const unknownEmpty = execute(options, { IOB_DIAG_FIXTURE_STATUS: 'timeout', IOB_DIAG_FIXTURE_NO_PROCESSES: '1' });
        assert.equal(unknownEmpty.status, 0, unknownEmpty.stderr);
        assert.match(unknownEmpty.stdout, /Process assignment\s*: incomplete \/ unavailable/);
        const stopped = execute(options, { IOB_DIAG_FIXTURE_STOPPED: '1' });
        assert.equal(stopped.status, 0, stopped.stderr);
        assert.match(stopped.stdout, /js-controller running\s*: not running/);
        assert.match(stopped.stdout, /Assessment incomplete\s*: controller stopped; cache not queried/);
        assert.doesNotMatch(stopped.stdout, /controller status unavailable; cache not queried/);
        assert.doesNotMatch(stopped.stdout, /is still running|js-controller running\s*: 8\.0\.0/);
        for (const mode of ['timeout','error','exit','empty']) {
            const unknown = execute(options, {IOB_DIAG_FIXTURE_STATUS:mode});
            assert.equal(unknown.status, 0, unknown.stderr);
            assert.match(unknown.stdout, /js-controller running\s*: unknown/);
            assert.match(unknown.stdout, /Assessment incomplete\s*: controller status unavailable; cache not queried/);
            assert.doesNotMatch(unknown.stdout, /service is not running|js-controller running\s*: not running/);
            if (mode === 'timeout') assert.match(unknown.stdout, /Status query exceeded its 30-second time limit/);
            if (mode === 'error') assert.match(unknown.stdout, /Status query failed \(ENOENT\)/);
            if (mode === 'exit') assert.match(unknown.stdout, /Status query failed \(exit code 1\)/);
            if (!options.length) assert.match(unknown.stdout, /query skipped: controller status could not be determined/);
        }
    }

    const manualUnknown = execute(['--summary'], {IOB_DIAG_FIXTURE_STATUS:'timeout',IOB_DIAG_FIXTURE_SERVICE_STOPPED:'1'});
    assert.equal(manualUnknown.status, 0, manualUnknown.stderr);
    assert.match(manualUnknown.stdout, /js-controller running\s*: unknown/);
    const slow = execute(['--summary'], {IOB_DIAG_FIXTURE_STATUS:'slow'});
    assert.equal(slow.status, 0, slow.stderr);
    assert.match(slow.stdout, /js-controller running\s*: 8\.0\.0-beta\.7/);
    const germanTimeout = execute(['--summary','--de'], {IOB_DIAG_FIXTURE_STATUS:'timeout'});
    assert.equal(germanTimeout.status, 0, germanTimeout.stderr);
    assert.match(germanTimeout.stdout, /Statusabfrage hat das Zeitlimit von 30 Sekunden überschritten/);

    const fallback = execute(['--summary'], { IOB_DIAG_FIXTURE_REPORT_FAIL: 'local' });
    assert.equal(fallback.status, 0, fallback.stderr);
    assert.match(fallback.stderr, /not writable/);
    assert.match(fallback.stdout, /SUMMARY/);

    const noReport = execute(['--summary'], { IOB_DIAG_FIXTURE_REPORT_FAIL: 'all' });
    assert.equal(noReport.status, 0, noReport.stderr);
    assert.match(noReport.stderr, /Could not create a diagnostic report file/);
    assert.match(noReport.stdout, /SUMMARY/);
    assert.doesNotMatch(noReport.stdout, /Diagnostic report:/);
    assert.ok(noReport.stdout.endsWith('\nIOBROKER DIAG COMPLETED\n\n'));
    const crashed = spawnSync(process.execPath, ['--require', preload, script, 'diag'], {
        cwd:root, encoding:'utf8', timeout:10000, env:{...process.env,IOB_DIAG_FIXTURE_CRASH:'1'},
    });
    assert.equal(crashed.status, 1);
    assert.match(crashed.stderr, /Synthetic diagnostic failure/);
    assert.ok(crashed.stdout.endsWith('\nIOBROKER DIAG FAILED\n\n'));
    assert.doesNotMatch(crashed.stdout, /IOBROKER DIAG COMPLETED/);
});
