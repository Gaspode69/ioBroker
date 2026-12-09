// Controller dependency checks and repair for the Windows fixer.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');

const ADAPTER_PACKAGE = '@iobroker/js-controller-adapter';
const SECTIONS = ['dependencies', 'optionalDependencies', 'devDependencies', 'peerDependencies'];
const isControllerPackage = name => /^@iobroker\/(?:js-controller-|db-)/.test(name);
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

function packageAt(directory) {
    const file = path.join(directory, 'package.json');
    return fs.existsSync(file) ? { ...readJson(file), directory } : null;
}

function installedIoBrokerVersions(rootDir) {
    const versions = {};
    for (const name of fs.readdirSync(path.join(rootDir, 'node_modules')).filter(name => name.startsWith('iobroker.')).sort()) {
        const pkg = readJson(path.join(rootDir, 'node_modules', name, 'package.json'));
        if (typeof pkg.version !== 'string' || !pkg.version) throw new Error(`Cannot preserve the installed version of ${name}`);
        versions[name] = pkg.version;
    }
    return versions;
}

function assertIoBrokerVersions(rootDir, expected) {
    const actual = installedIoBrokerVersions(rootDir);
    const changed = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].filter(name => actual[name] !== expected[name]);
    if (changed.length) throw new Error('ioBroker package versions changed during repair: ' + changed.map(name =>
        `${name}: ${expected[name] || 'not installed'} -> ${actual[name] || 'missing'}`).join(', '));
}

// Inspect Node's lookup directories without importing controller/adapter code. Entry resolution
// itself is cached by Node and can return stale paths after npm rearranges the package tree.
function resolvedPackage(anchor, name) {
    try {
        for (const lookup of createRequire(fs.realpathSync(anchor)).resolve.paths(name) || []) {
            const pkg = packageAt(path.join(lookup, name));
            if (pkg?.name === name) return pkg;
        }
    } catch { /* Missing packages are part of the diagnosis. */ }
    return null;
}

function npmCli() {
    // Use npm's JavaScript entry with an argument array, including on Windows. Do not pass
    // package specifications or user paths through cmd.exe/shell interpolation.
    const candidates = [process.env.npm_execpath, path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')];
    for (const directory of (process.env.PATH || '').split(path.delimiter)) {
        const launcher = path.join(directory, process.platform === 'win32' ? 'npm.cmd' : 'npm');
        if (fs.existsSync(launcher)) {
            candidates.push(fs.realpathSync(launcher), path.join(directory, 'node_modules/npm/bin/npm-cli.js'));
        }
    }
    const cli = candidates.find(file => file && path.basename(file).toLowerCase() === 'npm-cli.js' && fs.existsSync(file));
    if (!cli) throw new Error('Cannot locate npm-cli.js; check the Node.js/npm installation');
    return cli;
}

function runNpm(rootDir, args, options = {}) {
    return execFileSync(process.execPath, [npmCli(), ...args], { cwd: rootDir, stdio: 'inherit', ...options });
}

function loadSemver(controllerFile) {
    try { return createRequire(controllerFile)('semver'); }
    catch { /* Nested or damaged installations may not expose it at controller level. */ }
    const commonDb = resolvedPackage(controllerFile, '@iobroker/js-controller-common-db');
    if (commonDb) {
        try { return createRequire(path.join(commonDb.directory, 'package.json'))('semver'); }
        catch { /* Continue with the fixer/npm tooling without importing controller code. */ }
    }
    try { return require('semver'); }
    catch { return createRequire(npmCli())('semver'); }
}

function inspectControllerPackages(rootDir) {
    const manifest = readJson(path.join(rootDir, 'package.json'));
    const controllerFile = path.join(rootDir, 'node_modules/iobroker.js-controller/package.json');
    const controller = { ...readJson(controllerFile), directory: path.dirname(controllerFile) };
    const semver = loadSemver(controllerFile);
    const satisfies = (version, spec) => !!semver.valid(version) && !!semver.validRange(spec) && semver.satisfies(version, spec);
    const edges = [];
    const ownedNames = new Set();
    const queue = [{ parent: controller, authoritative: true }];
    const visited = new Set();
    while (queue.length) {
        const { parent, authoritative } = queue.shift();
        const key = fs.realpathSync(parent.directory) + ':' + authoritative;
        if (visited.has(key)) continue;
        visited.add(key);
        const dependencies = { ...parent.dependencies, ...parent.optionalDependencies };
        for (const [name, spec] of Object.entries(dependencies).filter(([name]) => isControllerPackage(name))) {
            ownedNames.add(name);
            const actual = resolvedPackage(path.join(parent.directory, 'package.json'), name);
            const optional = parent.optionalDependencies?.[name] !== undefined;
            if (optional && !actual) continue;
            if (authoritative) edges.push({ name, spec, parent: parent.name, directory: parent.directory, actual });
            // Wrong/missing versions cannot define the target's children. npm obtains the
            // required version's actual metadata automatically when installing it.
            if (actual) queue.push({ parent: actual, authoritative: authoritative && satisfies(actual.version, spec) });
        }
    }
    let lock = {};
    for (const filename of ['npm-shrinkwrap.json', 'package-lock.json']) {
        const file = path.join(rootDir, filename);
        if (fs.existsSync(file)) { lock = readJson(file); break; }
    }
    const names = [...ownedNames];
    names.sort((a, b) => a === ADAPTER_PACKAGE ? -1 : b === ADAPTER_PACKAGE ? 1 : a.localeCompare(b));
    const coreAnchors = new Set();
    for (const anchor of [path.join(rootDir, 'package.json'), ...Object.keys(installedIoBrokerVersions(rootDir)).map(name =>
        path.join(rootDir, 'node_modules', name, 'package.json'))]) {
        const core = resolvedPackage(anchor, '@iobroker/adapter-core');
        if (core) coreAnchors.add(path.join(core.directory, 'package.json'));
    }
    const adapterConsumers = [...coreAnchors].map(anchor => ({ anchor, actual: resolvedPackage(anchor, ADAPTER_PACKAGE) }));
    const packages = names.map(name => {
        const requirements = edges.filter(edge => edge.name === name);
        const specs = [...new Set(requirements.map(edge => edge.spec))];
        const candidates = [...requirements.map(edge => edge.actual?.version), ...Object.entries(lock.packages || {})
            .filter(([key]) => key.endsWith('node_modules/' + name)).map(([, pkg]) => pkg.version)];
        const exact = specs.map(spec => semver.valid(spec)).filter(Boolean);
        const target = specs.length && (exact.find(version => specs.every(spec => satisfies(version, spec))) ||
            candidates.find(version => version && specs.every(spec => satisfies(version, spec))) ||
            (specs.length === 1 && semver.validRange(specs[0]) ? specs[0] : undefined));
        const declarations = SECTIONS.filter(section => manifest[section]?.[name] !== undefined)
            .map(section => ({ section, spec: manifest[section][name] }));
        const outer = packageAt(path.join(rootDir, 'node_modules', name));
        const conflictingDeclaration = declarations.some(({ spec }) => {
            if (!specs.length) return false;
            if (semver.validRange(spec) && semver.valid(target)) return !satisfies(target, spec);
            if (typeof spec === 'string' && /^file:.*\.tgz$/i.test(spec)) {
                const filename = path.posix.basename(spec.replaceAll('\\', '/'));
                const prefix = name.replace('@', '').replace('/', '-') + '-';
                const archiveVersion = filename.startsWith(prefix) ? filename.slice(prefix.length, -4) : undefined;
                const locked = lock.packages?.['node_modules/' + name];
                const sourceVersion = locked?.resolved === spec ? locked.version : semver.valid(archiveVersion);
                if (sourceVersion && specs.some(required => !satisfies(sourceVersion, required))) return true;
            }
            return !outer || specs.some(required => !satisfies(outer.version, required));
        });
        return { name, expected: target, specs, requirements, declarations, outer,
            controller: requirements[0]?.actual || null,
            adapter: name === ADAPTER_PACKAGE ? adapterConsumers[0]?.actual : null, conflictingDeclaration };
    });
    const adapterSpecs = edges.filter(edge => edge.name === ADAPTER_PACKAGE && edge.parent === controller.name).map(edge => edge.spec);
    const issues = edges.filter(edge => !edge.actual || !satisfies(edge.actual.version, edge.spec))
        .map(edge => `${edge.parent} requires ${edge.name}@${edge.spec}; resolves ${edge.actual?.version || 'missing'}`);
    for (const consumer of adapterConsumers) {
        if (adapterSpecs.some(spec => !consumer.actual || !satisfies(consumer.actual.version, spec))) {
            issues.push(`${consumer.anchor} resolves ${ADAPTER_PACKAGE}@${consumer.actual?.version || 'missing'}`);
        }
    }
    for (const pkg of packages.filter(pkg => pkg.conflictingDeclaration)) issues.push(`Conflicting root declaration for ${pkg.name}`);
    const reasons = [];
    if (manifest.workspaces || manifest.overrides) reasons.push('workspaces/overrides require an explicit development setup');
    if (fs.lstatSync(controller.directory).isSymbolicLink()) reasons.push('the controller is linked');
    for (const anchor of coreAnchors) {
        if (fs.lstatSync(path.dirname(anchor)).isSymbolicLink()) reasons.push('adapter-core is linked');
    }
    for (const pkg of packages) {
        if (pkg.specs.some(spec => !semver.validRange(spec))) reasons.push(`non-registry controller requirement for ${pkg.name}`);
        if (pkg.specs.length && !pkg.expected) reasons.push(`no common target for ${pkg.name}: ${pkg.specs.join(', ')}`);
        if (pkg.outer && fs.lstatSync(pkg.outer.directory).isSymbolicLink()) reasons.push(`${pkg.name} is linked`);
        if (pkg.requirements.some(edge => edge.actual && fs.lstatSync(edge.actual.directory).isSymbolicLink())) {
            reasons.push(`${pkg.name} is linked inside the controller tree`);
        }
        for (const { spec } of pkg.declarations) {
            // Packaged file archives are pinned installations, not live development trees.
            if (typeof spec !== 'string' || (/[:/\\]/.test(spec) && !/^file:.*\.tgz$/i.test(spec))) {
                reasons.push(`development source for ${pkg.name}`);
            }
        }
    }
    for (const name of Object.keys(installedIoBrokerVersions(rootDir))) {
        if (fs.lstatSync(path.join(rootDir, 'node_modules', name)).isSymbolicLink() || SECTIONS.some(section => {
            const spec = manifest[section]?.[name];
            return spec !== undefined && (typeof spec !== 'string' || /[:/\\]/.test(spec));
        })) reasons.push(`local development package ${name}`);
    }
    return { manifest, controller, packages, edges, adapterConsumers, adapterSpecs, issues,
        needed: issues.length > 0, repairable: issues.length > 0 && reasons.length === 0, reasons: [...new Set(reasons)] };
}

function repairControllerPackages(rootDir, options = {}) {
    const log = options.log || console.log;
    if (!fs.existsSync(path.join(rootDir, 'package.json'))) {
        log('No installation package.json found; skipping controller package repair.');
        return { repaired: false };
    }
    const inspection = inspectControllerPackages(rootDir);
    if (!inspection.needed) {
        log('Controller packages are consistent.');
        return { repaired: false, inspection };
    }
    inspection.issues.forEach(log);
    if (!inspection.repairable) {
        log(`No automatic repair: ${inspection.reasons.join('; ')}. Existing development sources are retained.`);
        return { repaired: false, inspection };
    }
    const installedVersions = installedIoBrokerVersions(rootDir);
    const files = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'node_modules/.package-lock.json'];
    const backupDir = fs.mkdtempSync(path.join(rootDir, '.iobroker-controller-packages-backup-'));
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
    log(`Repairing dependencies of installed js-controller ${inspection.controller.version}. Metadata backup: ${backupDir}`);
    const manifestFile = path.join(rootDir, 'package.json');
    const repairedManifest = structuredClone(inspection.manifest);
    function temporaryManifest(plan) {
        const ownedNames = new Set(plan.packages.map(pkg => pkg.name));
        // Implementation packages are owned by the controller, not separately selected adapters.
        for (const section of SECTIONS) {
            for (const name of Object.keys(repairedManifest[section] || {}).filter(name => ownedNames.has(name))) delete repairedManifest[section][name];
        }
        const temporary = structuredClone(repairedManifest);
        for (const section of SECTIONS) {
            for (const [name, spec] of Object.entries(temporary[section] || {})) {
                const pkg = packageAt(path.join(rootDir, 'node_modules', name));
                if (pkg?.version && typeof spec === 'string' && !/[:/\\]/.test(spec)) temporary[section][name] = pkg.version;
            }
            for (const name of Object.keys(temporary[section] || {}).filter(name => name.startsWith('iobroker.'))) delete temporary[section][name];
        }
        temporary.dependencies ||= {};
        Object.assign(temporary.dependencies, installedVersions);
        for (const pkg of plan.packages.filter(pkg => pkg.expected)) temporary.dependencies[pkg.name] = pkg.expected;
        return temporary;
    }
    try {
        const args = ['install', '--prefer-offline', '--offline=false', '--prefer-dedupe', '--ignore-scripts',
            '--no-audit', '--no-fund', '--package-lock=true', '--save=true', '--install-strategy=hoisted'];
        let plan = inspection;
        let result;
        const attempted = new Set();
        for (let pass = 0; pass < 16; pass++) {
            const signature = JSON.stringify(plan.packages.map(pkg => [pkg.name, pkg.expected]));
            if (attempted.has(signature)) throw new Error('Package resolution did not improve: ' + plan.issues.join('; '));
            attempted.add(signature);
            writeJson(manifestFile, temporaryManifest(plan));
            // Invalidate npm's cached view of actual package versions after partial/manual changes.
            fs.rmSync(path.join(rootDir, 'node_modules/.package-lock.json'), { force: true });
            if (options.install) options.install(args);
            else runNpm(rootDir, args);
            assertIoBrokerVersions(rootDir, installedVersions);
            result = inspectControllerPackages(rootDir);
            if (!result.needed) break;
            if (!result.repairable) throw new Error('Package resolution is inconsistent: ' + result.reasons.join('; '));
            // A newly fetched package may reveal further internal dependencies whose old root
            // declarations were not reachable before. Repair those in the same transaction.
            plan = result;
            log('New dependency metadata found; checking its internal package requirements.');
        }
        if (result.needed) throw new Error('Controller dependency graph did not settle after 16 passes');
        writeJson(manifestFile, repairedManifest);
        for (const filename of files.slice(1)) {
            const file = path.join(rootDir, filename);
            if (fs.existsSync(file)) {
                const lock = readJson(file);
                if (lock.packages?.['']) {
                    for (const section of SECTIONS) {
                        if (repairedManifest[section]) lock.packages[''][section] = repairedManifest[section];
                        else delete lock.packages[''][section];
                    }
                    writeJson(file, lock);
                }
            }
        }
        log(`Controller dependencies repaired; js-controller ${inspection.controller.version} and installed adapter versions retained.`);
        return { repaired: true, backupDir, inspection: result };
    } catch (error) {
        for (const { fullPath, data } of originals) {
            if (data) fs.writeFileSync(fullPath, data);
            else fs.rmSync(fullPath, { force: true });
        }
        throw new Error(`Controller package repair failed. Package metadata restored from ${backupDir}. ` +
            `npm may have changed node_modules; check the package tree before starting ioBroker. ${error.message}`, { cause: error });
    }
}

function runCli(rootDir) {
    try { repairControllerPackages(rootDir); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { inspectControllerPackages, repairControllerPackages, installedIoBrokerVersions, assertIoBrokerVersions, runNpm, runCli };
