'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { controllerStatus } = require('../install/windows/diagWindowsSupport');
const { compareControllerVersions } = require('../install/windows/diagWindowsSupport');
const { parseObjectQuery } = require('../install/windows/diagWindowsSupport');
const { selectIobProcesses, pagefileDescription, portableTable, cachedUpdates } = require('../install/windows/diagWindowsSupport');
const { nonStableRepositories } = require('../install/windows/diagWindowsSupport');

function processInfo(id, parent, command, extra = {}) {
    return { ProcessId: id, ParentProcessId: parent, Name: 'node.exe', CommandLine: command, WorkingSetSize: 1024, CreationDate: '2026-12-13T10:00:00Z', ...extra };
}

test('assigns wrapper, controller 7/8, adapters and children exactly once across installations', () => {
    for (const script of ['C:/ioBroker/controller.js', 'C:/ioBroker/node_modules/iobroker.js-controller/controller.js']) {
        const snapshot = [
            processInfo(10, 1, 'C:/ioBroker/daemon/service.exe', { Name: 'service.exe', ExecutablePath: 'C:/ioBroker/daemon/service.exe' }),
            processInfo(20, 10, `node "${script}"`),
            processInfo(30, 20, 'node C:/ioBroker/node_modules/iobroker.web/main.js --instance 0'),
            processInfo(40, 30, 'helper.exe', { Name: 'helper.exe' }),
            processInfo(50, 1, 'node C:/ioBroker-other/controller.js'),
            processInfo(60, 1, 'node C:/ioBroker/diagWindows.js'),
            processInfo(61, 60, 'powershell.exe', { Name: 'powershell.exe' }),
            processInfo(70, 1, 'node C:/ioBroker/node_modules/iobroker.js-controller/iobroker.js status'),
            processInfo(80, 20, 'node C:/second/controller.js'),
            processInfo(90, 20, 'helper.exe', { CreationDate: '2026-12-12T10:00:00Z' }),
        ];
        const result = selectIobProcesses(snapshot, { ProcessId: 10, PathName: '"C:/ioBroker/daemon/service.exe"' }, 'C:/ioBroker', 60);
        assert.deepEqual(result.processes.map(p => p.Id).sort((a,b) => a-b), [10,20,30,40]);
        assert.equal(result.processes.find(p => p.Id === 20).Label, 'js-controller');
        assert.equal(result.processes.find(p => p.Id === 30).Label, 'web.0');
        assert.equal(result.processes.reduce((sum,p) => sum + p.WorkingSet64, 0), 4096);
        assert.equal(result.complete, true);
    }
});

test('adapter labels use the executed script with quoted, equals and legacy instance arguments', () => {
    for (const [script, args] of [
        ['build/main.js', '--instance 2'],
        ['build/main.cjs', '"--instance" "2"'],
        ['dist/main.mjs', '--instance=2'],
        ['main.js', '"2" --loglevel info'],
    ]) {
        const result = selectIobProcesses([
            processInfo(20,1,'node C:/ioBroker/controller.js'),
            processInfo(30,20,`node --require C:/ioBroker/loader.js "C:/ioBroker/node_modules/iobroker.sample-adapter/${script}" ${args}`),
            processInfo(40,30,'helper.exe',{Name:'helper.exe'}),
            processInfo(50,20,'node C:/ioBroker/helper.js C:/ioBroker/node_modules/iobroker.wrong/main.js --instance 9'),
        ], null, 'C:/ioBroker', 999);
        assert.equal(result.processes.find(p=>p.Id===30).Label,'sample-adapter.2');
        assert.equal(result.processes.find(p=>p.Id===40).Owner,'sample-adapter.2');
        assert.equal(result.processes.find(p=>p.Id===50).Label,'ioBroker process');
        assert.equal(result.processes.reduce((sum,p)=>sum+p.WorkingSet64,0),4096);
    }
});

test('recent log PID evidence labels only owned node processes and updates child ancestry without double counting', () => {
    const snapshot = [
        processInfo(20,1,'node C:/ioBroker/controller.js'),
        processInfo(30,20,'io.sample-adapter.2'),
        processInfo(40,30,'conhost.exe',{Name:'conhost.exe'}),
        processInfo(50,1,'node C:/second/controller.js'),
        processInfo(60,20,'node C:/ioBroker/node_modules/iobroker.web/main.js --instance 0'),
        processInfo(70,20,'helper.exe',{Name:'helper.exe'}),
    ];
    const observed = Date.parse('2026-12-13T10:01:00Z');
    const evidence = new Map([
        ['sample-adapter.2',{pid:30,time:observed}],
        ['other.0',{pid:50,time:observed}],
        ['wrong.0',{pid:60,time:observed}],
        ['fake.0',{pid:70,time:observed}],
    ]);
    const result = selectIobProcesses(snapshot,null,'C:/ioBroker',999,evidence,observed+1);
    assert.equal(result.processes.find(p=>p.Id===30).Label,'sample-adapter.2');
    assert.equal(result.processes.find(p=>p.Id===40).Owner,'sample-adapter.2');
    assert.ok(!result.processes.some(p=>p.Id===50));
    assert.equal(result.processes.find(p=>p.Id===60).Label,'web.0');
    assert.equal(result.processes.find(p=>p.Id===70).Label,'ioBroker child process');
    assert.equal(result.processes.reduce((sum,p)=>sum+p.WorkingSet64,0),5120);
});

test('stale, ambiguous, future and script-conflicting log evidence cannot relabel a generic process', () => {
    const created = Date.parse('2026-12-13T10:00:00Z');
    const now = created+60000;
    for (const [command, creation, evidence] of [
        ['io.sample.0', '2026-12-13T10:00:00Z', [['sample.0',{pid:30,time:created-1}]]],
        ['io.sample.0', null, [['sample.0',{pid:30,time:created+1}]]],
        ['io.sample.0', '2026-12-13T10:00:00Z', [['sample.0',{pid:30,time:now+1}]]],
        ['io.sample.0', '2026-12-13T10:00:00Z', [['sample.0',{pid:30,time:created+1}],['sample.1',{pid:30,time:created+2}]]],
        ['node C:/ioBroker/node_modules/iobroker.other/worker.js', '2026-12-13T10:00:00Z', [['sample.0',{pid:30,time:created+1}]]],
    ]) {
        const result=selectIobProcesses([
            processInfo(20,1,'node C:/ioBroker/controller.js'),
            processInfo(30,20,command,{CreationDate:creation}),
        ],null,'C:/ioBroker',999,new Map(evidence),now);
        assert.ok(['ioBroker process','ioBroker child process'].includes(result.processes.find(p=>p.Id===30).Label));
    }
    const result=selectIobProcesses([
        processInfo(20,1,'node C:/ioBroker/controller.js'),
        processInfo(30,20,'io.sample.0'),
    ],null,'C:/ioBroker',999,new Map([
        ['old.0',{pid:30,time:created-1}],['sample.0',{pid:30,time:created+1}],
    ]),now);
    assert.equal(result.processes.find(p=>p.Id===30).Label,'sample.0');
});

test('stopped services never assign PID zero or its system descendants to ioBroker', () => {
    const snapshot = [
        processInfo(0, 0, null, { Name: 'System Idle Process', ExecutablePath: null }),
        processInfo(4, 0, null, { Name: 'System' }),
        processInfo(936, 4, null, { Name: 'smss.exe' }),
        processInfo(80, 4, 'node C:/second/controller.js'),
    ];
    for (const ProcessId of [0, '0', null, undefined]) {
        const service = { ProcessId, PathName: 'C:/ioBroker/daemon/service.exe' };
        const stopped = selectIobProcesses(snapshot, service, 'C:/ioBroker', 999);
        assert.deepEqual(stopped.processes, []);
        assert.equal(stopped.complete, false);

        const manual = selectIobProcesses([
            ...snapshot,
            processInfo(20, 4, 'node C:/ioBroker/controller.js'),
            processInfo(30, 20, 'node C:/ioBroker/node_modules/iobroker.web/main.js --instance 0'),
        ], service, 'C:/ioBroker', 999);
        assert.deepEqual(manual.processes.map(p => p.Id), [20, 30]);
        assert.equal(manual.processes.reduce((sum, p) => sum + p.WorkingSet64, 0), 2048);
        assert.equal(manual.complete, true);
    }
});

test('recognizes manual starts, Unicode roots and incomplete process access', () => {
    const root = 'C:/Haus mit Umlaut/Größe';
    const result = selectIobProcesses([
        processInfo(20, 1, `node "${root}/controller.js"`),
        processInfo(30, 20, null),
        processInfo(40, 1, 'node C:/unrelated/controller.js'),
    ], null, root, 999);
    assert.deepEqual(result.processes.map(p => p.Id), [20,30]);
    assert.equal(result.complete, false);
    assert.equal(selectIobProcesses([], null, root, 999).complete, false);
});

test('helper names and adapter ancestry survive nested processes without exposing command lines', () => {
    const result = selectIobProcesses([
        processInfo(20,1,'node C:/ioBroker/controller.js'),
        processInfo(30,20,'node C:/ioBroker/node_modules/iobroker.web/main.js --instance 0'),
        processInfo(40,30,'helper.exe --password=secret',{Name:'helper.exe'}),
        processInfo(50,40,'C:/Windows/system32/conhost.exe secret',{Name:'C:/Windows/system32/conhost.exe'}),
    ],null,'C:/ioBroker',999);
    const helper = result.processes.find(p => p.Id === 50);
    assert.equal(helper.Owner,'web.0');
    assert.equal(helper.ParentId,40);
    assert.equal(helper.ProcessName,'conhost.exe');
    assert.equal(result.processes.reduce((sum,p) => sum + p.WorkingSet64,0),4096);
    assert.ok(!JSON.stringify(result).includes('secret'));
});

test('object query results preserve failure categories without leaking raw output', () => {
    const cases = [
        [{ok:false,timedOut:true,errorCode:'ETIMEDOUT'},'timeout'],
        [{ok:false,errorCode:'ENOBUFS'},'output-limit'],
        [{ok:false,errorCode:'ENOENT'},'process-error'],
        [{ok:false,signal:'SIGTERM'},'terminated'],
        [{ok:false,exitCode:3},'exit-error'],
        [{ok:true,stdout:''},'empty-response'],
        [{ok:true,stdout:'null'},'missing-object'],
        [{ok:true,stdout:'secret not JSON'},'invalid-response'],
        [{ok:true,stdout:'[]'},'invalid-response'],
    ];
    for (const [result,kind] of cases) {
        const parsed = parseObjectQuery({stdout:'',stderr:'secret password/path',...result});
        assert.equal(parsed.failure.kind,kind);
        assert.equal(parsed.value,null);
        assert.ok(!JSON.stringify(parsed).includes('secret'));
    }
    assert.deepEqual(parseObjectQuery({ok:true,stdout:'{"native":{}}'}),{value:{native:{}},failure:null});
});

test('does not trust an unrelated configured service or historical PID', () => {
    const snapshot = [processInfo(20, 1, 'node C:/unrelated/main.js')];
    const result = selectIobProcesses(snapshot, {ProcessId:20,PathName:'C:/other/service.exe'}, 'C:/ioBroker', 999);
    assert.deepEqual(result.processes, []);
    assert.equal(result.complete, false);
});

test('distinguishes automatic, per-drive system-managed, fixed and unavailable pagefiles', () => {
    assert.equal(pagefileDescription({AutomaticManaged:true}), 'Automatic (Windows)');
    assert.match(pagefileDescription({Configured:['?:\\pagefile.sys']}), /Automatic/);
    assert.match(pagefileDescription({Configured:['C:\\pagefile.sys 0 0','D:\\pagefile.sys 1024 4096']}), /system-managed size.*D:/);
    assert.equal(pagefileDescription({Configured:[],Usage:[]}), 'unavailable');
    assert.equal(pagefileDescription({AutomaticManaged:false,ConfiguredAvailable:true,UsageAvailable:true,Configured:[]}), 'not configured');
});

test('portable table borders preserve Unicode values and roundtrip through UTF-8', () => {
    const value = portableTable('┌──┬──┐\n│ Größe │ 東京 │\n└──┴──┘');
    assert.equal(value, '+--+--+\n| Größe | 東京 |\n+--+--+');
    assert.equal(Buffer.from(value, 'utf8').toString('utf8'), value);
});

test('encoded Windows PowerShell command returns Unicode as UTF-8', {skip: process.platform !== 'win32'}, () => {
    const value = 'Größe 東京 ┌─';
    for (const codepage of [850, 1252, 65001, 932]) {
        const script = `[Console]::OutputEncoding = [Text.Encoding]::GetEncoding(${codepage}); [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding; [pscustomobject]@{Value='${value}'} | ConvertTo-Json -Compress`;
        const result = spawnSync('powershell.exe', ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')], {encoding:'utf8', windowsHide:true, timeout:10000});
        assert.equal(result.status, 0, result.stderr);
        assert.equal(JSON.parse(result.stdout).Value, value, `Initial codepage ${codepage}`);
    }
});

test('Windows PowerShell recognizes a BOM report without an explicit input encoding', {skip: process.platform !== 'win32'}, t => {
    const file = path.join(os.tmpdir(), `iob-diag-encoding-${randomUUID()}.txt`);
    t.after(() => fs.unlinkSync(file));
    const value = 'Größe 東京';
    fs.writeFileSync(file, '\uFEFF' + value, 'utf8');
    const script = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-Content -Raw -LiteralPath '${file.replace(/'/g, "''")}' | ForEach-Object { [pscustomobject]@{Text=$_.ToString()} } | ConvertTo-Json -Compress`;
    const result = spawnSync('powershell.exe', ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')], {encoding:'utf8',windowsHide:true,timeout:10000});
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).Text,value);
});

test('repository warnings follow source URLs rather than freely chosen names or cache availability', () => {
    const repositories = {
        'Stable (default)': {link:'http://download.iobroker.net/sources-dist.json',json:null},
        'Mein Repo': {link:'https://DOWNLOAD.IOBROKER.NET:443/sources-dist.json'},
        stable: {link:'https://download.iobroker.net/sources-dist-latest.json'},
        beta: {link:'https://example.org/repository.json'},
        misleading: {link:'https://download.iobroker.net.example.org/sources-dist.json'},
        local: {link:'C:/custom/repository.json'},
        missing: {json:null},
    };
    assert.deepEqual(nonStableRepositories(repositories,['Stable (default)','Mein Repo']),[]);
    assert.deepEqual(nonStableRepositories(repositories,['Stable (default)','stable','beta','misleading','local']),['stable','beta','misleading','local']);
    assert.deepEqual(nonStableRepositories(repositories,'stable'),['stable']);
    assert.deepEqual(nonStableRepositories(repositories,['missing','absent']),[]);
    assert.deepEqual(nonStableRepositories(undefined,undefined),[]);
});

test('cached update assessment needs no refresh and leaves missing/prerelease versions unknown', () => {
    const repositories = {stable:{json:{web:{version:'7.10.0'},admin:{version:'8.0.0'}}}};
    assert.deepEqual(cachedUpdates(repositories, 'stable', {web:'7.9.9',admin:'9.0.0'}), {
        updates:[{name:'web',installed:'7.9.9',available:'7.10.0'}],complete:true,active:['stable'],
        unassessed:[],unavailableRepositories:[],issues:[],
    });
    assert.equal(cachedUpdates(repositories, 'missing', {web:'7.0.0'}).complete, false);
    assert.equal(cachedUpdates(repositories, 'stable', {web:'8.0.0-beta.1'}).complete, false);
});

test('partial cache assessment retains known updates and identifies unassessed packages and repositories', () => {
    const result = cachedUpdates({stable:{json:{web:{version:'9.7.0'},broken:{version:'latest'}}}}, ['stable','missing'], {
        web:'9.1.4','js-controller':'8.0.0-beta.1-20261129-410230535',shelly:'12.2.0-alpha.9',private:'1.0.0',broken:'1.0.0',
    });
    assert.equal(result.complete,false);
    assert.deepEqual(result.updates,[{name:'web',installed:'9.1.4',available:'9.7.0'}]);
    assert.deepEqual(result.unassessed,[{name:'js-controller',reason:'prerelease'},{name:'shelly',reason:'prerelease'},
        {name:'private',reason:'missing-repository-version'},{name:'broken',reason:'unsupported-version'}]);
    assert.deepEqual(result.unavailableRepositories,['missing']);
    assert.deepEqual(cachedUpdates({},null,{}).issues,['no-active-repository','installed-packages-unavailable']);
    assert.deepEqual(cachedUpdates({stable:{json:{web:{version:'10.0.0-beta.1'}}}},'stable',{web:'9.0.0'}).unassessed,[{name:'web',reason:'prerelease'}]);
});

test('host base versions cannot establish the running prerelease/build identity', () => {
    assert.equal(compareControllerVersions('8.0.0-beta.1-20261129-410230535','8.0.0'),'build-unknown');
    assert.equal(compareControllerVersions('8.0.0','8.0.0-beta.1'),'build-unknown');
    assert.equal(compareControllerVersions('8.0.0-alpha.1','8.0.0-beta.1'),'build-unknown');
    assert.equal(compareControllerVersions('8.0.0+build.1','8.0.0+build.2'),'build-unknown');
    assert.equal(compareControllerVersions('8.0.0-beta.1','8.0.0-beta.1'),'equal');
    assert.equal(compareControllerVersions('7.2.5','7.2.5'),'equal');
    assert.equal(compareControllerVersions('8.0.0-beta.1','7.2.5'),'different');
    assert.equal(compareControllerVersions('8.0.0',null),'unknown');
});

test('partial output from a timed-out or killed status query cannot prove controller state', () => {
    for (const stdout of ['ioBroker is running on this host.', 'ioBroker is not running on this host.']) {
        assert.equal(controllerStatus({ok:false,stdout,timedOut:true,errorCode:'ETIMEDOUT'}),'unknown');
        assert.equal(controllerStatus({ok:false,stdout,signal:'SIGTERM'}),'unknown');
    }
    assert.equal(controllerStatus({ok:true,stdout:'ioBroker is running on this host.'}),'running');
    assert.equal(controllerStatus({ok:false,exitCode:1,stdout:'ioBroker is not running on this host.'}),'stopped');
    assert.equal(controllerStatus({ok:true,stdout:''}),'unknown');
});
