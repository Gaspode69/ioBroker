'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { installedIoBrokerVersions, assertIoBrokerVersions } = require('./controllerPackages.js');

const SECTIONS = ['dependencies', 'optionalDependencies', 'devDependencies', 'peerDependencies'];
const isIoBroker = name => name.startsWith('iobroker.');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

function restoreSpecifications(manifest, original) {
    for (const section of SECTIONS) {
        for (const name of Object.keys(manifest[section] || {}).filter(isIoBroker)) {
            delete manifest[section][name];
        }
        for (const [name, spec] of Object.entries(original[section] || {}).filter(([name]) => isIoBroker(name))) {
            manifest[section] ||= {};
            manifest[section][name] = spec;
        }
        if (!original[section] && manifest[section] && !Object.keys(manifest[section]).length) {
            delete manifest[section];
        }
    }
}

// Used only for the fixer's synchronous npm helper installation, before service registration.
// Preserve the installed package set as well as versions, even if a manifest says "stable" or
// declares an adapter that is currently absent. Restore those user specifications afterwards.
function withPreservedIoBrokerVersions(rootDir, expected, action, options = {}) {
    assertIoBrokerVersions(rootDir, expected);
    const manifestFile = path.join(rootDir, 'package.json');
    const original = readJson(manifestFile);
    if (original.workspaces || original.overrides) {
        throw new Error('Cannot install missing Windows helpers while preserving an installation with workspaces or overrides');
    }
    for (const name of Object.keys(expected)) {
        const directory = path.join(rootDir, 'node_modules', name);
        const specs = SECTIONS.map(section => original[section]?.[name]).filter(spec => spec !== undefined);
        if (fs.lstatSync(directory).isSymbolicLink() ||
            specs.some(spec => typeof spec !== 'string' || /[/:\\]/.test(spec))) {
            throw new Error(`Cannot install missing Windows helpers without touching the local development package ${name}`);
        }
    }

    const temporary = structuredClone(original);
    for (const section of SECTIONS) {
        for (const name of Object.keys(temporary[section] || {}).filter(isIoBroker)) {
            delete temporary[section][name];
        }
    }
    // Keep even installed dev/optional adapters during a production-mode npm invocation.
    temporary.dependencies ||= {};
    for (const [name, version] of Object.entries(expected)) {
        temporary.dependencies[name] = version;
    }

    const backupDir = fs.mkdtempSync(path.join(rootDir, '.iobroker-version-preservation-backup-'));
    const files = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'node_modules/.package-lock.json'];
    const originals = files.map(file => {
        const fullPath = path.join(rootDir, file);
        const data = fs.existsSync(fullPath) ? fs.readFileSync(fullPath) : null;
        if (data) {
            const backup = path.join(backupDir, file);
            fs.mkdirSync(path.dirname(backup), { recursive: true });
            fs.writeFileSync(backup, data);
        }
        return { fullPath, data };
    });
    (options.log || console.log)(`Preserving installed controller/adapter versions. Metadata backup: ${backupDir}`);
    try {
        writeJson(manifestFile, temporary);
        const result = action();
        if (result && typeof result.then === 'function') {
            throw new Error('Version preservation requires a synchronous npm action');
        }
        assertIoBrokerVersions(rootDir, expected);
        const repaired = readJson(manifestFile);
        restoreSpecifications(repaired, original);
        writeJson(manifestFile, repaired);
        for (const filename of files.slice(1)) {
            const file = path.join(rootDir, filename);
            if (fs.existsSync(file)) {
                const lock = readJson(file);
                if (lock.packages?.['']) {
                    restoreSpecifications(lock.packages[''], original);
                    writeJson(file, lock);
                }
            }
        }
        return result;
    } catch (error) {
        for (const { fullPath, data } of originals) {
            if (data) fs.writeFileSync(fullPath, data);
            else fs.rmSync(fullPath, { force: true });
        }
        throw new Error(`Windows helper repair failed; package metadata restored from ${backupDir}. ` +
            `npm may have changed node_modules. ioBroker must remain stopped. ${error.message}`, { cause: error });
    }
}

module.exports = { installedIoBrokerVersions, assertIoBrokerVersions, withPreservedIoBrokerVersions };
