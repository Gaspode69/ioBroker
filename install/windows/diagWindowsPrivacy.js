'use strict';

// Match labelled location data, not arbitrary decimals (versions, memory,
// timestamps and non-location SQL values must remain useful for diagnosis).
function maskLocationData(value) {
    let result = String(value);
    if (/\(id:\s*[^\r\n)]*\.(?:lat|latitude|lon|long|longitude)\s*\)/i.test(result)) {
        result = result.replace(/(INSERT\s+INTO\s+[^\r\n]*?\(\s*`?id`?\s*,\s*`?ts`?\s*,\s*`?val`?\s*,[^\r\n]*?\)\s*VALUES\s*)([^;\r\n]*)(;)/gi,
            (_, prefix, tuples, suffix) => prefix + tuples.replace(/(\(\s*\d+\s*,\s*\d+\s*,\s*)[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?(?=\s*,)/gi, '$1<Location>') + suffix);
    }
    result = result.replace(/(\bgoogle-sharedlocations2\.\d+\.users\.)[^.\s"'()<>]+/gi, '$1<GoogleUser>');
    result = result.replace(/(\b(?:lat|latitude|lon|long|longitude)["']?\s*[:=]\s*["']?)[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?(?![\w.])/gi, '$1<Location>');
    return result;
}

module.exports = { maskLocationData };
