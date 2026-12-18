'use strict';

function quotedEnd(text, start, quote) {
    for (let index = start + 1; index < text.length; index++) {
        if (text[index] === '\\') { index++; continue; }
        if (text[index] === quote) {
            if (text[index + 1] === quote) { index++; continue; }
            return index + 1;
        }
    }
    return text.length;
}

function maskSqlValues(text) {
    // Restrict literal masking to recognizable SQL, leaving ordinary log
    // numbers, versions and diagnostic error text intact. No SQL is executed.
    const starts = /\b(?:(?:INSERT|REPLACE)\s+(?:(?:IGNORE|OR\s+\w+)\s+)?INTO\b|UPDATE\s+(?:`[^`]+`|"[^"]+"|[\w.$]+)(?:\.(?:`[^`]+`|"[^"]+"|[\w.$]+))*\s+SET\b|DELETE\s+FROM\b|SELECT\b(?=[^\r\n;]*(?:\bFROM\b|['"]|\d)))/gi;
    let output = '', offset = 0, match;
    let found = false;
    while ((match = starts.exec(text))) {
        found = true;
        output += text.slice(offset, match.index);
        let index = match.index, valueClause = false;
        while (index < text.length) {
            const rest = text.slice(index);
            if (/^[\r\n;]/.test(rest) || /^:\s*(?:Error|[A-Za-z]*Error):/i.test(rest)) break;
            if (rest.startsWith('<SQLValue>') || rest.startsWith('<SQLComment>')) {
                const marker = rest.startsWith('<SQLValue>') ? '<SQLValue>' : '<SQLComment>';
                output += marker; index += marker.length; continue;
            }
            const char = text[index];
            if (char === '`') {
                const end = quotedEnd(text, index, char);
                output += text.slice(index, end); index = end; continue;
            }
            if (char === "'" || char === '"') {
                const end = quotedEnd(text, index, char);
                const before = text.slice(match.index, index);
                const after = text.slice(end);
                const quotedIdentifier = char === '"' && (
                    /(?:\b(?:INTO|FROM|JOIN|UPDATE|TABLE)\s*|\.)$/i.test(before) ||
                    (!valueClause && /^(?:INSERT|REPLACE)\b/i.test(match[0]) && !/\bSELECT\b/i.test(before)) ||
                    (valueClause && !/\bVALUES\b/i.test(before) && /^\s*(?:=|<>|!=|<=|>=|<|>)/.test(after)));
                output += quotedIdentifier ? text.slice(index, end) : char + '<SQLValue>' + (text[end - 1] === char ? char : '');
                index = end; continue;
            }
            if (rest.startsWith('/*')) {
                const closing = text.indexOf('*/', index + 2);
                output += '<SQLComment>'; index = closing < 0 ? text.length : closing + 2; continue;
            }
            if (rest.startsWith('--')) {
                const closing = text.indexOf('\n', index + 2);
                output += '<SQLComment>'; index = closing < 0 ? text.length : closing; break;
            }
            const word = /^[a-z_$][\w$]*/i.exec(rest);
            if (word) {
                if (/^(?:VALUES|SET|WHERE|HAVING|ON|LIMIT|OFFSET)$/i.test(word[0])) valueClause = true;
                output += /^(?:true|false|null)$/i.test(word[0]) ? '<SQLValue>' : word[0];
                index += word[0].length; continue;
            }
            const number = /^[+-]?(?:0x[\da-f]+|0b[01]+|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(?![\w$])/i.exec(rest);
            if (number) { output += '<SQLValue>'; index += number[0].length; continue; }
            output += char; index++;
        }
        offset = index;
        // Continue after a statement terminator, retaining it in the next
        // unchanged segment. Quoted semicolons never terminate the scanner.
        starts.lastIndex = index + 1;
    }
    output += text.slice(offset);
    // MySQL repeats conflicting values outside the statement. Preserve the
    // key name and error type, but do not leak the same data via this echo.
    if (found) output = output.replace(/(\bDuplicate entry\s*)(['"])(?:\\.|\2\2|(?!\2)[^\r\n])*?\2(?=\s+for key\b)/gi, '$1$2<SQLValue>$2');
    return output;
}

// Match labelled location data outside SQL, not arbitrary log decimals.
function maskLocationData(value) {
    let result = maskSqlValues(String(value));
    result = result.replace(/(\bgoogle-sharedlocations2\.\d+\.users\.)[^.\s"'()<>]+/gi, '$1<GoogleUser>');
    result = result.replace(/(\b(?:lat|latitude|lon|long|longitude)["']?\s*[:=]\s*["']?)[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?(?![\w.])/gi, '$1<Location>');
    return result;
}

module.exports = { maskLocationData, maskSqlValues };
