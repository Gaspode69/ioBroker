'use strict';

const { createHash } = require('node:crypto');

const isStack = text => /^(?:at\s|Caused by:|[A-Za-z]*Error(?:\s*\[[^\]]+\])?:)/.test(text.trim());

function createErrorExamples({ maxGroups = 1000, maxExamples = 10, maxSources = 256, beforeRows = 3, afterRows = 5, maxLineLength = 1000, contextMs = 10000, transformRow = value => value } = {}) {
    const groups = new Map();
    let sources = new Map();
    let last = null;
    let file = '';
    let sequence = 0;
    let limited = false;
    const clip = text => {
        // Mask complete addresses before shortening: a truncated IPv6 address
        // may no longer be recognizable by the renderer's masking function.
        text = transformRow(text);
        if (text.length <= maxLineLength) return text;
        limited = true;
        let shortened = text.slice(0, maxLineLength);
        if (/[\uD800-\uDBFF]$/.test(shortened)) shortened = shortened.slice(0, -1);
        return shortened + ' [...]';
    };
    const nearby = (previous, current) => Number.isFinite(previous) && Number.isFinite(current) && current >= previous && current - previous <= contextMs;
    const remember = (state, row, time) => {
        state.recent.push({ row: clip(row), time });
        if (state.recent.length > beforeRows) state.recent.shift();
    };
    const appendStack = (state, row, duplicate) => {
        if (!state.pending || duplicate) return;
        if (state.pending.after.length < afterRows) state.pending.after.push(clip(row)); else limited = true;
    };
    return {
        startFile(name) { file = name; sources = new Map(); last = null; sequence = 0; },
        addEntry({ row, severity, message, time, timestamp, duplicate = false }) {
            sequence++;
            const adapter = /^([a-z][a-z0-9_-]*\.\d+)(?:\s+\((\d+)\))?\s+(.+)$/i.exec(message);
            const host = /^host\.([^\s]+)\s+(.+)$/i.exec(message);
            const instance = adapter ? adapter[1] : host ? 'host' : 'other';
            const key = adapter ? `${adapter[1]}:${adapter[2] || ''}` : host ? `host:${host[1]}` : 'other';
            const body = adapter ? adapter[3] : host ? host[2] : message;
            let state = sources.get(key);
            if (!state) {
                if (sources.size >= maxSources) { sources.delete(sources.keys().next().value); limited = true; }
                state = { recent: [], pending: null, pendingTime: NaN, sequence: sequence - 1 };
            }
            sources.delete(key);
            sources.set(key, state);
            // Unknown sources can only borrow immediately adjacent context.
            if (key === 'other' && state.sequence !== sequence - 1) { state.recent = []; state.pending = null; }
            state.sequence = sequence;
            if (state.pending && !nearby(state.pendingTime, time)) state.pending = null;
            if (isStack(body) && state.pending) {
                appendStack(state, row, duplicate);
            } else {
                state.pending = null;
                if (severity.toLowerCase() === 'error' && !duplicate) {
                    // Strip only the emitting instance/PID, not numbers or paths
                    // inside the message: different causes must stay distinct.
                    const signature = createHash('sha256').update(body).digest('hex');
                    let group = groups.get(signature);
                    if (!group && groups.size < maxGroups) {
                        group = { count: 0, instances: [], instancesOmitted: false, sample: null };
                        groups.set(signature, group);
                    }
                    if (group) {
                        group.count++;
                        if (!group.instances.includes(instance)) {
                            if (group.instances.length < 5) group.instances.push(instance); else group.instancesOmitted = true;
                        }
                        const sample = { source: adapter ? adapter[1].replace(/\.\d+$/, '').toLowerCase() : instance, file, timestamp, time, before: state.recent.filter(entry => nearby(entry.time, time)).map(entry => entry.row), error: clip(row), after: [] };
                        if (!group.sample || (Number.isFinite(time) ? !Number.isFinite(group.sample.time) || time >= group.sample.time : !Number.isFinite(group.sample.time))) group.sample = sample;
                        state.pending = sample;
                        state.pendingTime = time;
                    } else limited = true;
                }
            }
            remember(state, row, time);
            last = { state, time, duplicate };
        },
        addContinuation(row) {
            if (!last || !isStack(row)) { last = null; return; }
            // Bare stack lines have no timestamp or identity: attach only to
            // the immediately preceding entry, never search across other rows.
            appendStack(last.state, row, last.duplicate);
            remember(last.state, row, last.time);
        },
        finish() {
            const recent = (a, b) => (b.sample.time || 0) - (a.sample.time || 0) || b.count - a.count;
            const frequent = (a, b) => b.count - a.count || recent(a, b);
            const remaining = [...groups.values()];
            const chosen = [];
            const perSource = new Map();
            while (remaining.length && chosen.length < maxExamples) {
                // Reserve the first slots for the newest and most frequent
                // errors, then favour sources not yet represented. Multiple
                // instances of one adapter share the two-example allowance.
                const rank = chosen.length % 2 === 0 ? recent : frequent;
                remaining.sort((a, b) => (chosen.length < 2 ? 0 :
                    (perSource.get(a.sample.source) || 0) - (perSource.get(b.sample.source) || 0)) || rank(a, b));
                const index = remaining.findIndex(group => (perSource.get(group.sample.source) || 0) < 2);
                if (index < 0) break;
                const [group] = remaining.splice(index, 1);
                chosen.push(group);
                perSource.set(group.sample.source, (perSource.get(group.sample.source) || 0) + 1);
            }
            return {
                examples: chosen.map(({ sample: { source, ...sample }, ...group }) => ({ ...group, ...sample, time: undefined })),
                omitted: remaining.length,
                limited: limited || remaining.length > 0,
            };
        },
    };
}

module.exports = { createErrorExamples };
