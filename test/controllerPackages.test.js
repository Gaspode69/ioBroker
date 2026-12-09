'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { execSync, exec, spawn } = require('node:child_process');
const vm = require('node:vm');
const http = require('node:http');
const { promisify } = require('node:util');
const execAsync = promisify(exec);
const { inspectControllerPackages, repairControllerPackages, runNpm } = require('../lib-npx/controllerPackages.js');
const { installedIoBrokerVersions, assertIoBrokerVersions, withPreservedIoBrokerVersions } = require('../lib-npx/versionPreservation.js');

const old = '8.0.0-alpha.26-20261124-26d6e1bcd';
const current = '8.0.0-beta.11-20261209-e31a50df1';
const names = ['adapter', 'cli', 'common', 'common-db'].map(name => `@iobroker/js-controller-${name}`);
const databases = ['db-base', 'db-objects-file', 'db-objects-jsonl', 'db-objects-redis', 'db-states-file',
    'db-states-jsonl', 'db-states-redis'].map(name => `@iobroker/${name}`);
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function write(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2));
}
function pkg(root, name, version, extra = {}) {
    const directory = path.join(root, 'node_modules', name);
    write(path.join(directory, 'package.json'), { name, version, main: 'index.js', ...extra });
    fs.writeFileSync(path.join(directory, 'index.js'), 'throw new Error("must not import package code");');
}
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-controller-packages-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const dependencies = { 'iobroker.js-controller': '^' + current, 'iobroker.admin': 'stable', '@iobroker/adapter-core': '^3.4.1' };
    for (const name of names) {
        dependencies[name] = `file:../../ioBroker-Tests/controller-pr3637/test-packages/dist/${name.replace('@', '').replace('/', '-')}-${old}.tgz`;
        pkg(root, name, old);
        pkg(path.join(root, 'node_modules/iobroker.js-controller'), name, current);
    }
    pkg(root, 'iobroker.js-controller', current, { dependencies: Object.fromEntries(names.map(name => [name, current])) });
    pkg(root, 'iobroker.admin', '8.3.25');
    pkg(root, '@iobroker/adapter-core', '3.4.3');
    write(path.join(root, 'package.json'), { private: true, dependencies, scripts: { custom: 'retained' } });
    write(path.join(root, 'package-lock.json'), { lockfileVersion: 3, packages: { '': { dependencies } } });
    fs.mkdirSync(path.join(root, 'iobroker-data'));
    fs.writeFileSync(path.join(root, 'iobroker-data/unchanged'), 'adapter configuration');
    return root;
}
function fixtureWithDatabases(t) {
    const root = fixture(t);
    const file = path.join(root, 'package.json');
    const manifest = json(file);
    const controllerFile = path.join(root, 'node_modules/iobroker.js-controller/package.json');
    const controller = json(controllerFile);
    for (const name of databases) {
        manifest.dependencies[name] = `file:../../ioBroker-Tests/controller-pr3637/test-packages/dist/${name.replace('@', '').replace('/', '-')}-${old}.tgz`;
        pkg(root, name, old, { dependencies: { '@iobroker/js-controller-common-db': old } });
        pkg(path.join(root, 'node_modules/iobroker.js-controller'), name, current, {
            dependencies: { '@iobroker/js-controller-common-db': current, ...(name !== '@iobroker/db-base' ? { '@iobroker/db-base': current } : {}) },
        });
        if (name !== '@iobroker/db-base') controller.dependencies[name] = current;
    }
    write(file, manifest);
    write(controllerFile, controller);
    return root;
}
function mockInstall(root) {
    return () => {
        const manifest = json(path.join(root, 'package.json'));
        assert.equal(manifest.dependencies['iobroker.js-controller'], current);
        assert.equal(manifest.dependencies['iobroker.admin'], '8.3.25');
        for (const name of names) {
            assert.equal(manifest.dependencies[name], current);
            pkg(root, name, current);
        }
        write(path.join(root, 'package-lock.json'), { lockfileVersion: 3, packages: { '': manifest } });
    };
}

function repairMetadata(root, options, optionalDependencies = {}) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../lib-npx/installCopyFiles.js'), 'utf8'), {
        require(name) {
            if (name === 'fs-extra') return fs;
            if (name === 'node:path') return path;
            if (name === './tools.js') return { copyFilesRecursiveSync() {} };
            if (name === '../package.json') return { optionalDependencies };
            if (name === '../versions.json') return { nodeJsAccepted: [22, 24] };
            if (name === './versionPreservation.js') return require('../lib-npx/versionPreservation.js');
            throw new Error('Unexpected import: ' + name);
        },
        __dirname: path.join(__dirname, '../lib-npx'),
        process: { cwd: () => root }, console, module,
    });
    module.exports(options);
}

test('diagnoses actual adapter and controller resolution without importing packages', t => {
    const root = fixture(t);
    const result = inspectControllerPackages(root);
    assert.equal(result.repairable, true);
    assert.equal(result.packages[0].adapter.version, old);
    assert.equal(result.packages[0].controller.version, current);
    assert.match(result.packages[0].controller.directory, /iobroker\.js-controller/);
});

test('repairs known test pins, preserves versions/specifications/configuration and is idempotent', t => {
    const root = fixture(t);
    const original = fs.readFileSync(path.join(root, 'package.json'));
    const result = repairControllerPackages(root, { install: mockInstall(root), log() {} });
    assert.equal(result.repaired, true);
    assert.deepEqual(fs.readFileSync(path.join(result.backupDir, 'package.json')), original);
    const manifest = json(path.join(root, 'package.json'));
    assert.equal(manifest.dependencies['iobroker.js-controller'], '^' + current);
    assert.equal(manifest.dependencies['iobroker.admin'], 'stable');
    assert.equal(manifest.scripts.custom, 'retained');
    assert.deepEqual(json(path.join(root, 'package-lock.json')).packages[''].dependencies, manifest.dependencies);
    assert.equal(fs.readFileSync(path.join(root, 'iobroker-data/unchanged'), 'utf8'), 'adapter configuration');
    const before = fs.readFileSync(path.join(root, 'package.json'));
    assert.equal(repairControllerPackages(root, { install() { assert.fail('must not run npm twice'); }, log() {} }).repaired, false);
    assert.deepEqual(fs.readFileSync(path.join(root, 'package.json')), before);
});

test('removes all eleven test pins, including the database packages that otherwise require old controller libraries', t => {
    const root = fixtureWithDatabases(t);
    assert.equal(inspectControllerPackages(root).repairable, true);
    repairControllerPackages(root, { log() {}, install() {
        const manifest = json(path.join(root, 'package.json'));
        for (const name of [...names, ...databases]) assert.equal(manifest.dependencies[name], current);
        for (const name of databases) pkg(root, name, current);
        mockInstall(root)();
    } });
    const manifest = json(path.join(root, 'package.json'));
    for (const name of [...names, ...databases]) assert.equal(manifest.dependencies[name], undefined);
});

test('cleans restored test declarations after a prior partial npm operation already moved the packages', t => {
    const root = fixtureWithDatabases(t);
    for (const name of [...names, ...databases]) pkg(root, name, current);
    const result = repairControllerPackages(root, { log() {}, install: mockInstall(root) });
    assert.equal(result.repaired, true);
    for (const name of [...names, ...databases]) assert.equal(json(path.join(root, 'package.json')).dependencies[name], undefined);
});

test('does not treat an unused outer package version as a controller resolution error', t => {
    const root = fixture(t);
    const coreRoot = path.join(root, 'node_modules/@iobroker/adapter-core');
    pkg(coreRoot, names[0], current);
    const manifestFile = path.join(root, 'package.json');
    const manifest = json(manifestFile);
    for (const name of names) delete manifest.dependencies[name];
    write(manifestFile, manifest);
    const result = repairControllerPackages(root, { install() { assert.fail('must not run npm'); }, log() {} });
    assert.equal(result.repaired, false);
    assert.equal(result.inspection.packages[0].adapter.version, current);
});

test('missing root package.json does not prevent the existing installation metadata repair', t => {
    const root = fixture(t);
    fs.unlinkSync(path.join(root, 'package.json'));
    assert.equal(repairControllerPackages(root, { install() { assert.fail('must not run npm'); }, log() {} }).repaired, false);
});

test('recognizes the known archive paths with Windows separators', t => {
    const root = fixture(t);
    const file = path.join(root, 'package.json');
    const manifest = json(file);
    for (const name of names) manifest.dependencies[name] = manifest.dependencies[name].replaceAll('/', '\\');
    write(file, manifest);
    assert.equal(inspectControllerPackages(root).repairable, true);
});

test('install preserves the installed package set, including dev and undeclared adapters', t => {
    const root = fixture(t);
    const file = path.join(root, 'package.json');
    const manifest = json(file);
    manifest.dependencies['iobroker.discovery'] = 'stable';
    manifest.devDependencies = { 'iobroker.custom': 'next' };
    write(file, manifest);
    pkg(root, 'iobroker.custom', '1.0.0');
    pkg(root, 'iobroker.undeclared', '1.2.3');
    const expected = installedIoBrokerVersions(root);
    repairControllerPackages(root, { log() {}, install() {
        const temporary = json(file);
        assert.equal(temporary.dependencies['iobroker.discovery'], undefined);
        assert.equal(temporary.dependencies['iobroker.custom'], '1.0.0');
        assert.equal(temporary.dependencies['iobroker.undeclared'], '1.2.3');
        assert.equal(temporary.devDependencies['iobroker.custom'], undefined);
        mockInstall(root)();
    } });
    assertIoBrokerVersions(root, expected);
    assert.equal(json(file).dependencies['iobroker.discovery'], 'stable');
    assert.equal(json(file).dependencies['iobroker.undeclared'], undefined);
    assert.equal(json(file).devDependencies['iobroker.custom'], 'next');
});

test('does not install the known test setup across another local development adapter', t => {
    const root = fixture(t);
    const file = path.join(root, 'package.json');
    const manifest = json(file);
    manifest.dependencies['iobroker.admin'] = 'file:../custom-admin.tgz';
    write(file, manifest);
    const before = fs.readFileSync(file);
    assert.equal(repairControllerPackages(root, { log() {}, install() { assert.fail('must retain local adapter'); } }).repaired, false);
    assert.deepEqual(fs.readFileSync(file), before);
});

for (const variant of ['live directory', 'git source', 'override', 'workspace', 'local controller', 'linked test package']) {
    test(`retains intentional/unsupported dependencies: ${variant}`, t => {
        const root = fixture(t);
        const file = path.join(root, 'package.json');
        const manifest = json(file);
        if (variant === 'live directory') manifest.dependencies[names[0]] = 'file:../live-checkout';
        if (variant === 'git source') manifest.dependencies[names[0]] = 'git+https://example.invalid/development.git';
        if (variant === 'override') manifest.overrides = { 'some-package': '1.0.0' };
        if (variant === 'workspace') manifest.workspaces = ['development'];
        if (variant === 'local controller') manifest.dependencies['iobroker.js-controller'] = 'file:../my-controller.tgz';
        if (variant === 'linked test package') {
            const directory = path.join(root, 'node_modules', names[0]);
            const target = path.join(root, 'development-adapter');
            fs.renameSync(directory, target);
            fs.symlinkSync(target, directory, process.platform === 'win32' ? 'junction' : 'dir');
        }
        write(file, manifest);
        const before = fs.readFileSync(file);
        const result = repairControllerPackages(root, { install() { assert.fail('must not modify unsupported setups'); }, log() {} });
        assert.equal(result.repaired, false);
        assert.deepEqual(fs.readFileSync(file), before);
        assert.equal(fs.readdirSync(root).some(name => name.startsWith('.iobroker-controller-packages-backup-')), false);
    });
}

for (const [installed, target] of [['7.2.4', '7.2.5'], ['8.0.9', '8.0.10'], ['8.9.0', '8.10.0'],
    ['8.9.0', '9.0.0'], ['9.0.0', '8.9.0'], ['10.0.0-alpha.2-any-build', '10.0.0-beta.13-other-build']]) {
    test(`repairs arbitrary package versions and archive paths: ${installed} -> ${target}`, t => {
        const root = fixture(t);
        const file = path.join(root, 'package.json');
        const manifest = json(file);
        const controllerFile = path.join(root, 'node_modules/iobroker.js-controller/package.json');
        const controller = json(controllerFile);
        controller.version = target;
        for (const name of names) {
            controller.dependencies[name] = target;
            manifest.dependencies[name] = 'file:../completely-unrelated-archives/custom-package.tgz';
            pkg(root, name, installed);
            pkg(path.join(root, 'node_modules/iobroker.js-controller'), name, target);
        }
        manifest.dependencies['iobroker.js-controller'] = 'stable';
        write(file, manifest); write(controllerFile, controller);
        const result = repairControllerPackages(root, { log() {}, install(args) {
            assert(args.includes('--offline=false'));
            assert(args.includes('--ignore-scripts'));
            const temporary = json(file);
            assert.equal(temporary.dependencies['iobroker.js-controller'], target);
            for (const name of names) { assert.equal(temporary.dependencies[name], target); pkg(root, name, target); }
        } });
        assert.equal(result.repaired, true);
        assert.equal(json(controllerFile).version, target);
        assert.equal(json(file).dependencies['iobroker.js-controller'], 'stable');
    });
}

test('uses the controller dependency versions and ranges rather than assuming matching package versions', t => {
    const root = fixture(t);
    const controllerFile = path.join(root, 'node_modules/iobroker.js-controller/package.json');
    const controller = json(controllerFile);
    controller.version = '12.3.4';
    for (const name of names) {
        controller.dependencies[name] = name === names[0] ? '^9.2.0' : '10.5.1';
        pkg(path.join(root, 'node_modules/iobroker.js-controller'), name, name === names[0] ? '9.2.7' : '10.5.1');
    }
    write(controllerFile, controller);
    repairControllerPackages(root, { log() {}, install() {
        const manifest = json(path.join(root, 'package.json'));
        assert.equal(manifest.dependencies[names[0]], '9.2.7');
        for (const name of names) pkg(root, name, name === names[0] ? '9.2.7' : '10.5.1');
    } });
    assert.equal(inspectControllerPackages(root).needed, false);
});

test('respects npm prerelease exclusion when the controller requires a regular release range', t => {
    const root = fixture(t);
    const controllerRoot = path.join(root, 'node_modules/iobroker.js-controller');
    const file = path.join(controllerRoot, 'package.json');
    const controller = json(file);
    controller.dependencies[names[0]] = '^9.2.0';
    write(file, controller);
    pkg(root, names[0], '9.3.0-beta.1');
    pkg(controllerRoot, names[0], '9.3.0-beta.1');
    assert.equal(inspectControllerPackages(root).needed, true);
    repairControllerPackages(root, { log() {}, install() {
        for (const name of names) pkg(root, name, name === names[0] ? '9.2.9' : current);
        pkg(controllerRoot, names[0], '9.2.9');
    } });
    assert.equal(inspectControllerPackages(root).needed, false);
});

test('does not remove unrelated direct packages merely because they share the db namespace', t => {
    const root = fixture(t);
    const file = path.join(root, 'package.json');
    const manifest = json(file);
    manifest.dependencies['@iobroker/db-unrelated-extension'] = '^1.2.0';
    pkg(root, '@iobroker/db-unrelated-extension', '1.2.3');
    write(file, manifest);
    repairControllerPackages(root, { log() {}, install: mockInstall(root) });
    assert.equal(json(file).dependencies['@iobroker/db-unrelated-extension'], '^1.2.0');
});

for (const variant of ['registry pin', 'partial setup', 'missing package', 'duplicate declaration', 'shrinkwrap']) {
    test(`repairs npm-managed variants without requiring a complete test setup: ${variant}`, t => {
        const root = fixture(t); const file = path.join(root, 'package.json'); const manifest = json(file);
        if (variant === 'registry pin') manifest.dependencies[names[0]] = old;
        if (variant === 'partial setup') delete manifest.dependencies[names[1]];
        if (variant === 'missing package') fs.rmSync(path.join(root, 'node_modules', names[1]), { recursive: true });
        if (variant === 'duplicate declaration') manifest.optionalDependencies = { [names[0]]: old };
        if (variant === 'shrinkwrap') write(path.join(root, 'npm-shrinkwrap.json'), { lockfileVersion: 3, packages: { '': manifest } });
        write(file, manifest);
        assert.equal(repairControllerPackages(root, { log() {}, install: mockInstall(root) }).repaired, true);
        for (const section of ['dependencies', 'optionalDependencies']) assert.equal(json(file)[section]?.[names[0]], undefined);
    });
}

for (const failure of ['npm error', 'wrong resolution', 'changed controller', 'changed adapter']) {
    test(`restores package metadata and reports failure: ${failure}`, t => {
        const root = fixture(t);
        const files = ['package.json', 'package-lock.json', 'node_modules/.package-lock.json'];
        write(path.join(root, files[2]), { original: true });
        const before = files.map(file => fs.readFileSync(path.join(root, file)));
        assert.throws(() => repairControllerPackages(root, {
            log() {},
            install() {
                if (failure === 'npm error') throw new Error('npm failed');
                if (failure !== 'wrong resolution') mockInstall(root)();
                if (failure === 'changed controller') pkg(root, 'iobroker.js-controller', '9.0.0');
                if (failure === 'changed adapter') pkg(root, 'iobroker.admin', '9.0.0');
            },
        }), /metadata restored.*npm may have changed node_modules/is);
        files.forEach((file, i) => assert.deepEqual(fs.readFileSync(path.join(root, file)), before[i]));
    });
}

test('Windows package metadata repair preserves selected controller and adapter versions', t => {
    const root = fixture(t);
    const before = json(path.join(root, 'package.json'));
    repairMetadata(root, { isFix: true });
    const after = json(path.join(root, 'package.json'));
    for (const [name, spec] of Object.entries(before.dependencies)) assert.equal(after.dependencies[name], spec);
    assert.equal(after.dependencies['iobroker.discovery'], undefined);
    assert.equal(after.private, true);
});

test('fix metadata repair retains optional/dev declarations without promoting them permanently', t => {
    const root = fixture(t);
    const file = path.join(root, 'package.json');
    const manifest = json(file);
    delete manifest.dependencies['iobroker.admin'];
    manifest.optionalDependencies = { 'iobroker.admin': 'next' };
    manifest.devDependencies = { 'iobroker.custom': '^1.0.0' };
    pkg(root, 'iobroker.custom', '1.0.1');
    write(file, manifest);
    repairMetadata(root, { isFix: true });
    const repaired = json(file);
    assert.equal(repaired.optionalDependencies['iobroker.admin'], 'next');
    assert.equal(repaired.devDependencies['iobroker.custom'], '^1.0.0');
    assert.equal(repaired.dependencies['iobroker.admin'], undefined);
    assert.equal(repaired.dependencies['iobroker.custom'], undefined);
});

test('fix recreates missing manifest from installed versions without adding absent standard adapters', t => {
    const root = fixture(t);
    const file = path.join(root, 'package.json');
    fs.unlinkSync(file);
    repairMetadata(root, { isFix: true });
    const repaired = json(file);
    assert.equal(repaired.dependencies['iobroker.js-controller'], current);
    assert.equal(repaired.dependencies['iobroker.admin'], '8.3.25');
    assert.equal(repaired.dependencies['iobroker.discovery'], undefined);
    assert.equal(repaired.dependencies['iobroker.backitup'], undefined);
});

test('normal installation keeps its original stable defaults', t => {
    const root = fixture(t);
    repairMetadata(root, { isFix: false });
    const repaired = json(path.join(root, 'package.json'));
    for (const name of ['js-controller', 'admin', 'discovery', 'backitup']) {
        assert.equal(repaired.dependencies['iobroker.' + name], 'stable');
    }
});

for (const location of ['optionalDependencies', 'dependencies', 'undeclared']) {
    test(`fix retains an installed helper when the installer requests a newer major: ${location}`, t => {
        const root = fixture(t);
        pkg(root, 'dotenv', '17.4.2');
        const file = path.join(root, 'package.json');
        const manifest = json(file);
        if (location !== 'undeclared') {
            manifest[location] ||= {};
            manifest[location].dotenv = '^17.4.2';
        }
        write(file, manifest);
        repairMetadata(root, { isFix: true }, { dotenv: '^18.0.9' });
        const repaired = json(file);
        if (location === 'dependencies') {
            assert.equal(repaired.dependencies.dotenv, '^17.4.2');
            assert.equal(repaired.optionalDependencies?.dotenv, undefined);
        } else {
            assert.equal(repaired.optionalDependencies.dotenv, location === 'undeclared' ? '17.4.2' : '^17.4.2');
        }
    });
}

test('real npm repair uses an already populated cache and preserves helper installation versions', async t => {
    const root = fixtureWithDatabases(t);
    const lock = { name: 'iobroker.inst', lockfileVersion: 3, requires: true, packages: { '': json(path.join(root, 'package.json')) } };
    const nodeModules = path.join(root, 'node_modules');
    const cache = path.join(root, 'npm-cache');
    const env = { ...process.env, npm_config_cache: cache, npm_config_update_notifier: 'false' };
    const archives = [];
    function lockPackage(directory) {
        const manifest = json(path.join(directory, 'package.json'));
        const key = path.relative(root, directory).replaceAll('\\', '/');
        // Pack only packages npm needs to hoist. Lockfile entries point at local archives;
        // no registry/cache from the developer's installation is used.
        const isNested = key.startsWith('node_modules/iobroker.js-controller/node_modules/');
        if (isNested) {
            manifest.scripts = { postinstall: 'node -e "process.exit(99)"' };
            write(path.join(directory, 'package.json'), manifest);
            const packed = JSON.parse(execSync('npm pack --json --offline --ignore-scripts --no-audit --no-fund', {
                cwd: directory, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
            }))[0];
            archives.push({ directory, packed, manifest });
            lock.packages[key] = { version: manifest.version, resolved: 'file:' + path.join(directory, packed.filename).replaceAll('\\', '/'), integrity: packed.integrity, hasInstallScript: true };
        } else {
            lock.packages[key] = { version: manifest.version, dependencies: manifest.dependencies };
        }
    }
    for (const name of [...names, ...databases, 'iobroker.js-controller', 'iobroker.admin', '@iobroker/adapter-core']) lockPackage(path.join(nodeModules, name));
    for (const name of [...names, ...databases]) lockPackage(path.join(nodeModules, 'iobroker.js-controller/node_modules', name));
    // Populate an isolated npm cache through a temporary loopback registry. All manifests and
    // tarballs are synthetic; the repair itself runs offline with the registry already closed.
    const server = http.createServer((request, response) => {
        const name = decodeURIComponent(request.url.slice(1));
        const archive = archives.find(item => item.manifest.name === name);
        if (!archive) { response.writeHead(404); response.end(); return; }
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ name, 'dist-tags': { latest: current }, versions: {
            [current]: { ...archive.manifest, dist: {
                tarball: `http://127.0.0.1:${server.address().port}/unused.tgz`, integrity: archive.packed.integrity,
            } },
        } }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    env.npm_config_registry = `http://127.0.0.1:${server.address().port}/`;
    try {
        for (const archive of archives) {
            await execAsync(`npm cache add ${archive.packed.filename} --offline`, { cwd: archive.directory, env });
            await execAsync(`npm view ${archive.manifest.name}@${current} --json`, { cwd: root, env });
        }
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
    const beforeInstall = json(path.join(root, 'package.json'));
    beforeInstall.dependencies['iobroker.discovery'] = 'stable';
    write(path.join(root, 'package.json'), beforeInstall);
    lock.packages[''].dependencies = beforeInstall.dependencies;
    write(path.join(root, 'package-lock.json'), lock);
    const envKeys = ['npm_config_cache', 'npm_config_registry', 'npm_config_update_notifier'];
    const previousEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
    let result;
    try {
        for (const key of envKeys) process.env[key] = env[key];
        result = repairControllerPackages(root, { log() {} });
        const expected = installedIoBrokerVersions(root);
        const manifestFile = path.join(root, 'package.json');
        const manifest = json(manifestFile);
        manifest.dependencies['iobroker.js-controller'] = 'stable';
        manifest.dependencies['iobroker.admin'] = 'next';
        manifest.dependencies['iobroker.discovery'] = 'stable';
        write(manifestFile, manifest);
        const helperDirectory = path.join(root, 'helper-fixture');
        write(path.join(helperDirectory, 'package.json'), {
            name: 'fixture-windows-helper', version: '1.0.0',
            scripts: { postinstall: 'node -e "process.exit(99)"' },
        });
        const packed = JSON.parse(execSync('npm pack --json --offline --ignore-scripts --no-audit --no-fund', {
            cwd: helperDirectory, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        }))[0];
        fs.copyFileSync(path.join(helperDirectory, packed.filename), path.join(root, 'fixture-helper.tgz'));
        withPreservedIoBrokerVersions(root, expected, () => execSync(
            'npm install ./fixture-helper.tgz --offline --ignore-scripts --no-audit --no-fund --save --omit=dev',
            { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] },
        ), { log() {} });
        assertIoBrokerVersions(root, expected);
        const repaired = json(manifestFile);
        assert.equal(repaired.dependencies['iobroker.js-controller'], 'stable');
        assert.equal(repaired.dependencies['iobroker.admin'], 'next');
        assert.equal(repaired.dependencies['iobroker.discovery'], 'stable');
        assert(!fs.existsSync(path.join(root, 'node_modules/iobroker.discovery')));
        assert(fs.existsSync(path.join(root, 'node_modules/fixture-windows-helper/package.json')));
        assert.deepEqual(json(path.join(root, 'package-lock.json')).packages[''].dependencies, repaired.dependencies);
    } finally {
        for (const key of envKeys) {
            if (previousEnv[key] === undefined) delete process.env[key];
            else process.env[key] = previousEnv[key];
        }
    }
    assert.equal(result.repaired, true);
    assert.equal(inspectControllerPackages(root).packages[0].adapter.version, current);
    assert.equal(json(path.join(root, 'package.json')).dependencies['iobroker.admin'], 'next');
});

test('real npm repair downloads missing direct and transitive packages with an empty cache, then works from cache', async t => {
    const root = fixture(t);
    const controllerVersion = '9.4.2';
    const adapterVersion = '9.3.8';
    const baseVersion = '9.1.5';
    const controllerFile = path.join(root, 'node_modules/iobroker.js-controller/package.json');
    const controller = json(controllerFile);
    controller.version = controllerVersion;
    controller.dependencies = { [names[0]]: adapterVersion };
    write(controllerFile, controller);
    const manifestFile = path.join(root, 'package.json');
    const original = json(manifestFile);
    for (const name of names.slice(1)) delete original.dependencies[name];
    original.dependencies['iobroker.js-controller'] = 'stable';
    original.dependencies['iobroker.discovery'] = 'stable';
    original.dependencies['@iobroker/db-base'] = '8.0.0';
    pkg(root, '@iobroker/db-base', '8.0.0');
    write(manifestFile, original);
    const lock = { lockfileVersion: 3, packages: { '': original } };
    for (const [prefix, list] of [[root, [...names, '@iobroker/db-base', 'iobroker.js-controller', 'iobroker.admin', '@iobroker/adapter-core']],
        [path.join(root, 'node_modules/iobroker.js-controller'), names]]) {
        for (const name of list) {
            const directory = path.join(prefix, 'node_modules', name);
            const manifest = json(path.join(directory, 'package.json'));
            lock.packages[path.relative(root, directory).replaceAll('\\', '/')] = { version: manifest.version, dependencies: manifest.dependencies };
        }
    }
    write(path.join(root, 'package-lock.json'), lock);

    const records = [];
    for (const [name, version, dependencies] of [[names[0], adapterVersion, { '@iobroker/db-base': '^9.1.0' }], ['@iobroker/db-base', baseVersion, {}]]) {
        const source = path.join(root, 'registry-source');
        pkg(source, name, version, { dependencies, scripts: { postinstall: 'node -e "process.exit(99)"' } });
        const directory = path.join(source, 'node_modules', name);
        const packed = JSON.parse(runNpm(directory, ['pack', '--json', '--ignore-scripts', '--offline', '--cache', path.join(root, 'pack-cache')],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))[0];
        records.push({ manifest: json(path.join(directory, 'package.json')), file: path.join(directory, packed.filename), integrity: packed.integrity, filename: packed.filename });
    }
    const recordsFile = path.join(root, 'registry-records.json');
    const requestFile = path.join(root, 'registry-requests.txt');
    write(recordsFile, records);
    const serverFile = path.join(root, 'registry-server.js');
    fs.writeFileSync(serverFile, `
const fs = require('node:fs'), http = require('node:http');
const records = JSON.parse(fs.readFileSync(process.argv[2]));
const server = http.createServer((request, response) => {
    fs.appendFileSync(process.argv[3], request.url + '\\n');
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const archive = records.find(record => pathname === '/tarballs/' + record.filename);
    if (archive) { response.setHeader('content-type', 'application/octet-stream'); fs.createReadStream(archive.file).pipe(response); return; }
    const record = records.find(record => '/' + record.manifest.name === pathname);
    if (!record) { response.writeHead(404); response.end(); return; }
    const manifest = { ...record.manifest, dist: { tarball: 'http://127.0.0.1:' + server.address().port + '/tarballs/' + record.filename, integrity: record.integrity } };
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ name: manifest.name, 'dist-tags': { latest: manifest.version }, versions: { [manifest.version]: manifest } }));
});
server.listen(0, '127.0.0.1', () => process.stdout.write(String(server.address().port) + '\\n'));
`);
    const server = spawn(process.execPath, [serverFile, recordsFile, requestFile], { stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => server.kill());
    const port = await new Promise((resolve, reject) => {
        let output = '';
        server.on('error', reject);
        server.on('exit', code => reject(new Error('Fixture registry exited: ' + code)));
        server.stdout.on('data', data => { output += data; if (output.includes('\n')) resolve(Number(output.trim())); });
    });
    const cache = path.join(root, 'empty-cache');
    assert(!fs.existsSync(cache));
    const values = { npm_config_cache: cache, npm_config_registry: `http://127.0.0.1:${port}/`,
        npm_config_offline: 'true', npm_config_fetch_retries: '0', npm_config_fetch_timeout: '2000' };
    const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
    const expected = installedIoBrokerVersions(root);
    try {
        Object.assign(process.env, values);
        assert.equal(repairControllerPackages(root, { log() {} }).repaired, true);
        assertIoBrokerVersions(root, expected);
        const requests = fs.readFileSync(requestFile, 'utf8');
        for (const record of records) assert(requests.includes('/tarballs/' + record.filename), 'archive was not downloaded automatically');
        assert.equal(inspectControllerPackages(root).packages.find(pkg => pkg.name === '@iobroker/db-base').controller.version, baseVersion);
        assert.equal(json(manifestFile).dependencies['iobroker.js-controller'], 'stable');
        assert(!fs.existsSync(path.join(root, 'node_modules/iobroker.discovery')));
        await new Promise(resolve => { server.once('exit', resolve); server.kill(); });
        const repaired = json(manifestFile);
        repaired.dependencies[names[0]] = 'file:../arbitrary-location/another-old-build.tgz';
        write(manifestFile, repaired);
        pkg(root, names[0], '8.1.0');
        assert.equal(repairControllerPackages(root, { log() {} }).repaired, true);
        assertIoBrokerVersions(root, expected);
        assert.equal(inspectControllerPackages(root).needed, false);
    } finally {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
});
