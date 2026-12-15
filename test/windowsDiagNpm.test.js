'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { analyseNpmTree } = require('../install/windows/diagWindowsNpm');

function treeFixture() {
    const api = {version:'1.10.0',path:'C:/root/node_modules/plugin/node_modules/@opentelemetry/api',invalid:'peer mismatch',resolved:'https://user:secret@example.invalid/api.tgz'};
    return JSON.parse(JSON.stringify({name:'private-installation-name',problems:['invalid: @opentelemetry/api@1.10.0'],dependencies:{
        'iobroker.js-controller':{version:'8.0.0',dependencies:{
            '@iobroker/plugin-sentry':{version:'3.2.1',_dependencies:{'@opentelemetry/api':'^1.9.1'},dependencies:{
                '@opentelemetry/api':api,
                '@opentelemetry/sdk-trace-base':{version:'2.12.1',peerDependencies:{'@opentelemetry/api':'>=1.3.0 <1.10.0'},dependencies:{'@opentelemetry/api':api}},
            }},
        }},
    }}));
}

test('npm excerpt identifies controller/plugin chains and conflicting peer requirements without raw metadata', () => {
    const result = analyseNpmTree(treeFixture());
    assert.equal(result.details.length,1);
    const detail = result.details[0];
    assert.deepEqual(detail.flags,['invalid']);
    assert.equal(detail.chains.length,2);
    assert.ok(detail.chains[0].includes('@iobroker/plugin-sentry@3.2.1'));
    assert.deepEqual(detail.requirements,[
        {from:'@iobroker/plugin-sentry@3.2.1',type:'dependency',spec:'^1.9.1'},
        {from:'@opentelemetry/sdk-trace-base@2.12.1',type:'peer',spec:'>=1.3.0 <1.10.0'},
    ]);
    assert.equal(result.limited,false);
    assert.doesNotMatch(JSON.stringify(result),/secret|https:|C:\/|private-installation-name/);
});

test('separate installed copies retain their own requirements; missing and extraneous nodes remain useful', () => {
    const tree = treeFixture();
    tree.dependencies.other = {version:'1.0.0',_dependencies:{'@opentelemetry/api':'<1.0.0'},dependencies:{
        '@opentelemetry/api':{version:'1.10.0',path:'C:/root/node_modules/other/node_modules/@opentelemetry/api',invalid:true},
        missing:{missing:true,required:'^2.0.0'},extra:{version:'1.0.0',extraneous:true},
    }};
    const result = analyseNpmTree(tree);
    const apis = result.details.filter(detail => detail.name === '@opentelemetry/api');
    assert.equal(apis.length,2);
    assert.equal(apis[0].requirements.length,2);
    assert.deepEqual(apis[1].requirements,[{from:'other@1.0.0',type:'dependency',spec:'<1.0.0'}]);
    assert.equal(result.details.find(detail => detail.name === 'missing').requirements[0].spec,'^2.0.0');
    assert.deepEqual(result.details.find(detail => detail.name === 'extra').flags,['extraneous']);
});

test('npm excerpt bounds traversal/output and omits non-version dependency specifications', () => {
    const tree = {dependencies:{}};
    for(let i=0;i<12;i++) tree.dependencies['pkg'+i] = {version:'1.0.0',invalid:true};
    assert.equal(analyseNpmTree(tree).details.length,8);
    assert.equal(analyseNpmTree(tree).limited,true);
    assert.equal(analyseNpmTree(tree,{maxNodes:2}).limited,true);
    const linked = {dependencies:{}};
    linked.dependencies.loop = linked;
    assert.equal(analyseNpmTree(linked).limited,true);
    const privateSpec = { _dependencies:{bad:'git+https://user:secret@example.invalid/repo'},dependencies:{bad:{version:'1.0.0',invalid:true}} };
    const result = analyseNpmTree(privateSpec);
    assert.equal(result.details[0].requirements[0].spec,'<non-version specification omitted>');
    assert.doesNotMatch(JSON.stringify(result),/secret|https:/);
    assert.deepEqual(analyseNpmTree({dependencies:{ok:{version:'1.0.0'}}}).details,[]);
});

const npmCli = path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
test('real offline npm long JSON exposes the Sentry-style peer conflict without installing packages', {skip:!fs.existsSync(npmCli)}, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'iob-diag-npm-'));
    t.after(() => {
        assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));
        assert.ok(path.basename(dir).startsWith('iob-diag-npm-'));
        fs.rmSync(dir,{recursive:true,force:true});
    });
    const write = (location,name,version,dependencies={},peerDependencies={}) => {
        fs.mkdirSync(path.join(dir,location),{recursive:true});
        fs.writeFileSync(path.join(dir,location,'package.json'),JSON.stringify({name,version,dependencies,peerDependencies}));
    };
    const controller='node_modules/iobroker.js-controller';
    const plugin=controller+'/node_modules/@iobroker/plugin-sentry';
    write('','fixture','1.0.0',{'iobroker.js-controller':'8.0.0'});
    write(controller,'iobroker.js-controller','8.0.0',{'@iobroker/plugin-sentry':'3.2.1'});
    write(plugin,'@iobroker/plugin-sentry','3.2.1',{'@opentelemetry/api':'^1.9.1','@opentelemetry/sdk-trace-base':'2.12.1'});
    write(plugin+'/node_modules/@opentelemetry/api','@opentelemetry/api','1.10.0');
    write(plugin+'/node_modules/@opentelemetry/sdk-trace-base','@opentelemetry/sdk-trace-base','2.12.1',{}, {'@opentelemetry/api':'>=1.3.0 <1.10.0'});
    const result=spawnSync(process.execPath,[npmCli,'ls','--all','--long','--json','--offline','--logs-max=0','--prefix',dir],{cwd:dir,encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:2*1024*1024});
    assert.equal(result.status,1,result.stderr);
    const analysed=analyseNpmTree(JSON.parse(result.stdout));
    assert.match(analysed.problems.join('\n'),/invalid: @opentelemetry\/api@1\.10\.0/);
    const api=analysed.details.find(detail=>detail.name==='@opentelemetry/api');
    assert.ok(api);
    assert.ok(api.requirements.some(item=>item.from==='@iobroker/plugin-sentry@3.2.1' && item.spec==='^1.9.1'));
    assert.ok(api.requirements.some(item=>item.from==='@opentelemetry/sdk-trace-base@2.12.1' && item.type==='peer' && item.spec==='>=1.3.0 <1.10.0'));
    assert.equal(fs.existsSync(path.join(dir,'package-lock.json')),false);
});
