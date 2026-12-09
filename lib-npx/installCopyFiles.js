// @ts-check
'use strict';

// fs doesn't have sync copy prior to node 8.5
const fs = require('fs-extra');
const path = require('node:path');
const tools = require('./tools.js');

const thisPackageRoot = path.join(__dirname, '..');
const targetDir = process.cwd();
const noCopyDirs = ['img', 'node_modules', 'lib-npx'];

function repairInstallation(options = {}) {
    // Let the fixer abort before registering/starting the service if metadata repair fails.
    copyFilesToRootDir();
    createPackageJson(options);
}

/** Copies all necessary files in the target directory */
function copyFilesToRootDir() {
    function copyPredicate(filename) {
        // Don't copy any of these folders:
        if (noCopyDirs.includes(filename)) {
            return false;
        }
        // Don't copy files starting with "."
        if (/^\./.test(filename)) {
            return false;
        }
        // Don't overwrite the package files
        if (/package(-lock)?\.json/.test(filename)) {
            return false;
        }
        return true;
    }

    tools.copyFilesRecursiveSync(thisPackageRoot, targetDir, copyPredicate);
}

/** Creates a package.json with the desired contents in the root folder */
function createPackageJson(options) {
    const ownPackage = require('../package.json');
    // Keep the engine range in sync with versions.json instead of hardcoding it
    let minNodeMajor = 22;
    try {
        const accepted = require('../versions.json').nodeJsAccepted;
        if (Array.isArray(accepted) && accepted.length) {
            minNodeMajor = Math.min(...accepted);
        }
    } catch {
        // keep the default
    }
    // This is the package.json contents that will be in the target directory
    const rootPackageJson = {
        name: 'iobroker.inst',
        version: '3.0.0',
        private: true,
        description: 'Automation platform in node.js',
        // Copy scripts and required engine from our own package.json
        scripts: {
            'install-service': 'node install.js',
            'uninstall-service': 'node uninstall.js',
        },
        engines: {
            'node': `>=${minNodeMajor}.0.0`,
        },
        dependencies: {
            'iobroker.js-controller': 'stable',
            'iobroker.admin': 'stable',
            'iobroker.discovery': 'stable',
            'iobroker.backitup': 'stable',
        },
        optionalDependencies: ownPackage.optionalDependencies
    };
    if (options.isFix) {
        // A repair must not introduce missing adapters or choose a release channel. Only add
        // missing declarations for packages that are already installed, using their exact version.
        rootPackageJson.dependencies = {};
        const { installedIoBrokerVersions } = require('./versionPreservation.js');
        Object.assign(rootPackageJson.dependencies, installedIoBrokerVersions(targetDir));
    }

    // Write the package.json in the root dir
    if (!fs.existsSync(path.join(targetDir, 'package.json'))) {
        fs.writeFileSync(
            path.join(targetDir, 'package.json'),
            JSON.stringify(rootPackageJson, null, 2),
            'utf8'
        );
    } else {
        // fix package.json
        const actualPackage = JSON.parse(fs.readFileSync(path.join(targetDir, 'package.json')).toString('utf8'));
        actualPackage.private = true;
        actualPackage.scripts = actualPackage.scripts ? Object.assign(actualPackage.scripts, rootPackageJson.scripts) : rootPackageJson.scripts;
        if (options.isFix) {
            // Preserve existing declarations, including optional/dev/peer dependencies.
            actualPackage.dependencies ||= {};
            for (const [name, version] of Object.entries(rootPackageJson.dependencies)) {
                if (!['dependencies', 'optionalDependencies', 'devDependencies', 'peerDependencies']
                    .some(section => actualPackage[section]?.[name] !== undefined)) {
                    actualPackage.dependencies[name] = version;
                }
            }
        } else {
            // Keep the installer's existing stable defaults; only the fixer preserves versions.
            actualPackage.dependencies = Object.assign(actualPackage.dependencies || {}, rootPackageJson.dependencies);
        }
        if (options.isFix) {
            // Existing helpers are retained by the fixer's setup. Do not make their working
            // versions invalid by overwriting declarations with a newer installer's defaults.
            for (const [name, spec] of Object.entries(rootPackageJson.optionalDependencies || {})) {
                if (!['dependencies', 'optionalDependencies', 'devDependencies', 'peerDependencies']
                    .some(section => actualPackage[section]?.[name] !== undefined)) {
                    const helperFile = path.join(targetDir, 'node_modules', name, 'package.json');
                    const installed = fs.existsSync(helperFile) ? JSON.parse(fs.readFileSync(helperFile, 'utf8')).version : undefined;
                    actualPackage.optionalDependencies ||= {};
                    actualPackage.optionalDependencies[name] = installed || spec;
                }
            }
        } else {
            actualPackage.optionalDependencies = actualPackage.optionalDependencies ? Object.assign(actualPackage.optionalDependencies, rootPackageJson.optionalDependencies) : rootPackageJson.optionalDependencies;
        }
        actualPackage.engines = rootPackageJson.engines;
        fs.writeFileSync(
            path.join(targetDir, 'package.json'),
            JSON.stringify(actualPackage, null, 2),
            'utf8'
        );
    }
}

module.exports = repairInstallation;
