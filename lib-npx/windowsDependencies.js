'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { execSync } = require('node:child_process');
const { installedIoBrokerVersions, assertIoBrokerVersions, withPreservedIoBrokerVersions } = require('./versionPreservation.js');

function helperPresent(rootDir, name) {
    const directory = path.join(rootDir, 'node_modules', name);
    if (!fs.existsSync(path.join(directory, 'package.json'))) return false;
    try {
        const entry = createRequire(path.join(rootDir, 'package.json')).resolve(name);
        const relative = path.relative(directory, entry);
        return !relative.startsWith('..') && !path.isAbsolute(relative) && fs.existsSync(entry);
    } catch {
        return false;
    }
}

function installWindowsHelpers(rootDir, options = {}, dependencies = {}) {
    const run = dependencies.execSync || execSync;
    const specs = dependencies.specs || require('../package.json').optionalDependencies;
    const expected = options.isFix ? options.installedVersions || installedIoBrokerVersions(rootDir) : null;
    if (expected) assertIoBrokerVersions(rootDir, expected);
    const missing = ['dotenv', 'windows-shortcuts'].filter(name => !options.isFix || !helperPresent(rootDir, name));
    if (missing.length) {
        const install = () => {
            for (const name of missing) {
                const spec = specs[name];
                if (!/^[~^]?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(spec)) {
                    throw new Error(`Unsupported Windows helper version specification for ${name}`);
                }
                const command = `npm install "${name}@${spec}" --loglevel error --omit=dev --save` +
                    (options.isFix ? ' --ignore-scripts --no-audit --no-fund' : ' --force');
                console.log(command);
                run(command, { cwd: rootDir, stdio: 'inherit' });
                if (expected) assertIoBrokerVersions(rootDir, expected);
            }
        };
        if (options.isFix) withPreservedIoBrokerVersions(rootDir, expected, install);
        else install();
    }
    if (expected) assertIoBrokerVersions(rootDir, expected);
}

module.exports = { installWindowsHelpers };
