'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { installedIoBrokerVersions, assertIoBrokerVersions, withPreservedIoBrokerVersions } = require('../lib-npx/versionPreservation.js');
const { installWindowsHelpers } = require('../lib-npx/windowsDependencies.js');

const beta = '8.0.0-beta.11-20261209-e31a50df1';
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function write(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2));
}
function pkg(root, name, version) {
    const directory = path.join(root, 'node_modules', name);
    write(path.join(directory, 'package.json'), { name, version, main: 'index.js' });
    fs.writeFileSync(path.join(directory, 'index.js'), 'throw new Error("must not import package");');
}
function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'iobroker-version-preservation-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    pkg(root, 'iobroker.js-controller', beta);
    pkg(root, 'iobroker.admin', '8.3.25');
    const manifest = {
        private: true,
        dependencies: { 'iobroker.js-controller': 'stable', 'iobroker.admin': 'next', 'iobroker.discovery': 'stable' },
        devDependencies: { 'iobroker.custom': '^1.0.0' },
    };
    pkg(root, 'iobroker.custom', '1.0.1');
    write(path.join(root, 'package.json'), manifest);
    write(path.join(root, 'package-lock.json'), { lockfileVersion: 3, packages: { '': manifest } });
    return root;
}

test('pins installed versions and package set during npm, then restores channels and retains helper changes', t => {
    const root = fixture(t);
    const expected = installedIoBrokerVersions(root);
    withPreservedIoBrokerVersions(root, expected, () => {
        const file = path.join(root, 'package.json');
        const manifest = json(file);
        assert.equal(manifest.dependencies['iobroker.js-controller'], beta);
        assert.equal(manifest.dependencies['iobroker.admin'], '8.3.25');
        assert.equal(manifest.dependencies['iobroker.custom'], '1.0.1');
        assert.equal(manifest.dependencies['iobroker.discovery'], undefined);
        assert.equal(manifest.devDependencies['iobroker.custom'], undefined);
        manifest.dependencies.dotenv = '^18.0.9';
        write(file, manifest);
        write(path.join(root, 'package-lock.json'), { lockfileVersion: 3, packages: { '': manifest } });
    }, { log() {} });
    const repaired = json(path.join(root, 'package.json'));
    assert.equal(repaired.dependencies['iobroker.js-controller'], 'stable');
    assert.equal(repaired.dependencies['iobroker.admin'], 'next');
    assert.equal(repaired.dependencies['iobroker.discovery'], 'stable');
    assert.equal(repaired.dependencies['iobroker.custom'], undefined);
    assert.equal(repaired.devDependencies['iobroker.custom'], '^1.0.0');
    assert.equal(repaired.dependencies.dotenv, '^18.0.9');
    assert.deepEqual(json(path.join(root, 'package-lock.json')).packages[''].dependencies, repaired.dependencies);
    assertIoBrokerVersions(root, expected);
});

for (const mode of ['npm failure', 'controller downgrade', 'adapter upgrade', 'adapter removal', 'new adapter']) {
    test(`restores metadata and fails on ${mode}`, t => {
        const root = fixture(t);
        const expected = installedIoBrokerVersions(root);
        const files = ['package.json', 'package-lock.json'];
        const before = files.map(file => fs.readFileSync(path.join(root, file)));
        assert.throws(() => withPreservedIoBrokerVersions(root, expected, () => {
            if (mode === 'npm failure') throw new Error('npm failed');
            if (mode === 'controller downgrade') pkg(root, 'iobroker.js-controller', '7.2.5');
            if (mode === 'adapter upgrade') pkg(root, 'iobroker.admin', '9.0.0');
            if (mode === 'adapter removal') fs.rmSync(path.join(root, 'node_modules/iobroker.admin'), { recursive: true });
            if (mode === 'new adapter') pkg(root, 'iobroker.discovery', '5.0.0');
        }, { log() {} }), /metadata restored.*must remain stopped/);
        files.forEach((file, i) => assert.deepEqual(fs.readFileSync(path.join(root, file)), before[i]));
    });
}

test('retains existing Windows helpers and runs no npm even with local controller dependencies', t => {
    const root = fixture(t);
    for (const name of ['dotenv', 'windows-shortcuts']) pkg(root, name, '1.0.0');
    const file = path.join(root, 'package.json');
    const manifest = json(file);
    manifest.dependencies['iobroker.js-controller'] = 'file:../my-controller.tgz';
    write(file, manifest);
    const before = fs.readFileSync(file);
    installWindowsHelpers(root, { isFix: true }, { execSync() { assert.fail('must not run npm'); } });
    assert.deepEqual(fs.readFileSync(file), before);
});

test('missing helper repair is guarded across both npm invocations', t => {
    const root = fixture(t);
    const expected = installedIoBrokerVersions(root);
    const invocations = [];
    installWindowsHelpers(root, { isFix: true, installedVersions: expected }, {
        specs: { dotenv: '^18.0.9', 'windows-shortcuts': '^0.1.6' },
        execSync(command, options) {
            invocations.push(command);
            assert.equal(options.cwd, root);
            const manifest = json(path.join(root, 'package.json'));
            assert.equal(manifest.dependencies['iobroker.js-controller'], beta);
            assert.equal(manifest.dependencies['iobroker.admin'], '8.3.25');
            assert(!command.includes('--force'));
            assert(command.includes('--ignore-scripts'));
        },
    });
    assert.equal(invocations.length, 2);
    assert.equal(json(path.join(root, 'package.json')).dependencies['iobroker.js-controller'], 'stable');
    assertIoBrokerVersions(root, expected);
});

test('refuses npm helper repair for an unknown local development controller', t => {
    const root = fixture(t);
    const file = path.join(root, 'package.json');
    const manifest = json(file);
    manifest.dependencies['iobroker.js-controller'] = 'file:../my-controller.tgz';
    write(file, manifest);
    const before = fs.readFileSync(file);
    assert.throws(() => installWindowsHelpers(root, { isFix: true }, {
        execSync() { assert.fail('must not run npm for a local development package'); },
    }), /local development package/);
    assert.deepEqual(fs.readFileSync(file), before);
});

for (const fail of [false, true]) {
    test(`Windows setup ${fail ? 'does not register or start the service after a package change' : 'verifies and restores versions before service registration and start'}`, t => {
        const root = fixture(t);
        const appdata = path.join(root, 'appdata');
        fs.mkdirSync(appdata);
        write(path.join(root, 'iobroker-data/iobroker.json'), {});
        const expected = installedIoBrokerVersions(root);
        const module = { exports: {} };
        const commands = [];
        const yargs = { usage() { return this; }, default() { return this; }, argv: {} };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../lib-npx/installSetup.js'), 'utf8'), {
            require(name) {
                if (name === 'fs-extra') return { ...fs, createFileSync: file => fs.writeFileSync(path.resolve(root, file), '') };
                if (name === 'yargs') return yargs;
                if (name === 'node:os') return { platform: () => 'win32' };
                if (name === './tools.js') return { copyFilesRecursiveSync() {} };
                if (name === './windowsDependencies.js') return { installWindowsHelpers(directory, options) {
                    installWindowsHelpers(directory, options, { execSync() {
                        if (fail) pkg(root, 'iobroker.js-controller', '7.2.5');
                    } });
                } };
                if (name === 'node:child_process') return { execSync(command) {
                    assertIoBrokerVersions(root, expected);
                    assert.equal(json(path.join(root, 'package.json')).dependencies['iobroker.js-controller'], 'stable');
                    commands.push(command);
                } };
                return require(name);
            },
            module, process: { cwd: () => root, env: { APPDATA: appdata } },
            console: { log() {}, error() {}, warn() {} }, setTimeout: callback => callback(),
        });
        if (fail) {
            assert.throws(() => module.exports({ isFix: true, installedVersions: expected }), /must remain stopped/);
            assert.equal(commands.length, 0);
        } else {
            module.exports({ isFix: true, installedVersions: expected });
            assert(commands.some(command => command.startsWith('node ')));
            assert(commands.includes('serviceIoBroker.bat start'));
        }
    });
}
