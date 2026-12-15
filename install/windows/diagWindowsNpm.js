'use strict';

const safeName = value => typeof value === 'string' && value.length <= 214 && /^(?:@[a-z0-9._~-]+\/)?[a-z0-9._~-]+$/i.test(value) ? value : '<package>';
const safeVersion = value => typeof value === 'string' && value.length <= 160 && /^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i.test(value) ? value : '?';
const safeSpec = value => typeof value === 'string' && value.length <= 200 && /^[v\d*^~<>=]/.test(value) && /^[0-9a-z.*^~<>=|+\- ]+$/i.test(value) ? value : '<non-version specification omitted>';
const location = node => typeof node.path === 'string' ? node.path.replace(/\\/g, '/').toLowerCase() : null;

// Select metadata rather than dumping manifests: npm --long can include registry
// URLs, local paths and arbitrary package configuration. Never emit those here.
function analyseNpmTree(tree, { maxNodes = 50000, maxDepth = 60, maxDetails = 8, maxChains = 3, maxRequirements = 12 } = {}) {
    const records = [];
    const targets = new Map();
    const seen = new WeakSet();
    const stack = [{ name: '<installation>', node: tree, parent: null, depth: 0 }];
    let limited = false;
    while (stack.length) {
        if (records.length >= maxNodes) { limited = true; break; }
        const record = stack.pop();
        if (!record.node || typeof record.node !== 'object') continue;
        if (seen.has(record.node)) { limited = true; continue; }
        seen.add(record.node);
        records.push(record);
        record.label = record.parent ? `${safeName(record.name)}@${safeVersion(record.node.version)}` : '<installation>';
        const flags = ['invalid', 'missing', 'extraneous'].filter(flag => record.node[flag]);
        if (record.parent && flags.length) {
            const chain = [];
            for (let cursor = record; cursor?.parent; cursor = cursor.parent) chain.unshift(cursor.label);
            const key = location(record.node) || chain.join(' > ');
            let target = targets.get(key);
            if (!target && targets.size < maxDetails) {
                target = { node: record.node, path: location(record.node), name: safeName(record.name), version: safeVersion(record.node.version), flags: [], chains: [], requirements: [] };
                targets.set(key, target);
            }
            if (target) {
                target.flags = [...new Set([...target.flags, ...flags])];
                if (!target.chains.some(existing => existing.join(' > ') === chain.join(' > '))) {
                    if (target.chains.length < maxChains) target.chains.push(chain); else limited = true;
                }
            } else limited = true;
        }
        const dependencies = record.node.dependencies;
        if (dependencies && typeof dependencies === 'object') {
            const entries = Object.entries(dependencies);
            if (record.depth >= maxDepth && entries.length) { limited = true; continue; }
            for (const [name, node] of entries.reverse()) {
                if (records.length + stack.length >= maxNodes) { limited = true; break; }
                stack.push({ name, node, parent: record, depth: record.depth + 1 });
            }
        }
    }

    // Match incoming edges by physical location, so separate installed copies of
    // the same package/version do not acquire one another's peer constraints.
    for (const record of records) {
        for (const [name, child] of Object.entries(record.node.dependencies || {})) {
            if (!child || typeof child !== 'object') continue;
            for (const target of targets.values()) {
                if (target.path ? location(child) !== target.path : child !== target.node) continue;
                const requests = [
                    ['dependency', record.node._dependencies?.[name]],
                    ['peer', record.node.peerDependencies?.[name]],
                    ['dev', record.node.devDependencies?.[name]],
                ].filter(([, spec]) => spec != null);
                if (!requests.length && child.required) requests.push(['dependency', child.required]);
                for (const [type, spec] of requests) {
                    const requirement = { from: record.label, type, spec: safeSpec(spec) };
                    if (target.requirements.some(existing => JSON.stringify(existing) === JSON.stringify(requirement))) continue;
                    if (target.requirements.length < maxRequirements) target.requirements.push(requirement); else limited = true;
                }
            }
        }
    }
    const problems = [...new Set((Array.isArray(tree.problems) ? tree.problems : []).filter(problem => typeof problem === 'string'))];
    const details = [...targets.values()].map(({ node, path, ...detail }) => detail);
    if (!problems.length) for (const detail of details) problems.push(`${detail.flags.join(', ')}: ${detail.name}@${detail.version}`);
    return { problems, details, limited };
}

module.exports = { analyseNpmTree };
