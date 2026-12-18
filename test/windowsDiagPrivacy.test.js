'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { maskLocationData, maskSqlValues } = require('../install/windows/diagWindowsPrivacy');

test('SQL errors mask every literal and Google user IDs while preserving statement structure and error type', () => {
    const row = 'Cannot insert INSERT INTO `iobroker`.ts_number (id, ts, val, ack, _from, q) VALUES (379, 1797521615166, 12.3456789, 1, 25, 0),(379, 1797521615167, -98.765432, 1, 25, 0);: Error: Duplicate entry \'379-1797521615166\' for key \'PRIMARY\' (id: google-sharedlocations2.0.users.111111111111111111111.lat)';
    const masked = maskLocationData(row);
    assert.ok(!masked.includes('12.3456789'));
    assert.ok(!masked.includes('-98.765432'));
    assert.ok(!masked.includes('111111111111111111111'));
    assert.equal((masked.match(/<SQLValue>/g) || []).length, 13);
    assert.match(masked, /google-sharedlocations2\.0\.users\.<GoogleUser>\.lat/);
    assert.match(masked, /Duplicate entry '<SQLValue>' for key 'PRIMARY'/);
    assert.match(masked, /INSERT INTO `iobroker`\.ts_number \(id, ts, val, ack, _from, q\)/);
    assert.equal(maskLocationData(masked), masked);
    assert.equal(maskLocationData(row.replace(/\.lat\)/, '.power)')).includes('12.3456789'), false);
});

test('SQL masking handles text, booleans, nulls, numeric formats and quoted semicolons in batched inserts', () => {
    const row = 'Cannot insert INSERT INTO `iobroker`.ts_string (id, ts, val) VALUES (42, 1797521615166, \'Alice; private\'),(43, 1797521615167, \'O\'\'Brien\'),(44, 1, "secret"),(45, 2, true),(46, 3, NULL),(47, 4, -1.25e-3),(48, 5, 0xDEADBEEF);: Error: Duplicate entry \'Alice; private\' for key \'PRIMARY\'';
    const masked = maskSqlValues(row);
    assert.doesNotMatch(masked, /Alice|private|Brien|secret|1797521615166|DEADBEEF|1\.25e-3/);
    assert.match(masked, /ts_string \(id, ts, val\) VALUES/);
    assert.match(masked, /Duplicate entry '<SQLValue>' for key 'PRIMARY'/);
    assert.equal(maskSqlValues(masked), masked);
});

test('SQL masking covers update, delete, select, comments and multiple statements without changing other log numbers', () => {
    const rows = [
        'UPDATE `iobroker`.`ts_string` SET `val`=\'Private name\', `ack`=false WHERE `id`=42; Error: timeout of 4000ms exceeded',
        'DELETE FROM `iobroker`.ts_number WHERE id=123 AND val > -49.123;',
        'SELECT val, \'Private text\', "private double text" FROM `iobroker`.ts_string WHERE id=123 LIMIT 10;',
        'INSERT OR REPLACE INTO ts_string (id, val) VALUES (1, \'one\'); INSERT INTO ts_number (id,val) VALUES (2,3.14);',
        'UPDATE "ts_string" SET "val"=\'Private name\' WHERE "id"=42;',
        'INSERT INTO ts_string (id,val) VALUES (1,\'escaped\\\'private\');',
        'INSERT INTO ts_string (id,val) VALUES (1,\'unterminated private',
        'SELECT val FROM ts_string WHERE id=42 /* private note */ AND val=\'private\';',
        'SELECT \'private\', 123, true;',
    ];
    for (const row of rows) {
        const masked = maskSqlValues(row);
        assert.doesNotMatch(masked, /private|123|3\.14|49\.123|\b42\b|\bone\b/i, row);
        assert.match(masked, /<SQLValue>/);
        assert.equal(maskSqlValues(masked), masked);
    }
    assert.match(maskSqlValues(rows[0]), /Error: timeout of 4000ms exceeded/);
    assert.match(maskSqlValues(rows[4]), /UPDATE "ts_string" SET "val"=.*WHERE "id"=/);
    const ordinary = 'Node 24.24.0 uses 411.7 MiB; Error: timeout of 4000ms exceeded; update status unknown';
    assert.equal(maskSqlValues(ordinary), ordinary);
});

test('labelled coordinates mask JSON, assignments, negatives and scientific notation without masking unrelated values', () => {
    const row = '{"latitude":12.3456789,"longitude":-98.765432,"lat":"+4.9e1","lon":0,"temperature":24.7} latitude = 49.5 long=-8.5 google-sharedlocations2.0.users.person@example.net.lat';
    const masked = maskLocationData(row);
    assert.equal((masked.match(/<Location>/g) || []).length, 6);
    assert.match(masked, /"temperature":24\.7/);
    assert.ok(!masked.includes('person@example'));
    assert.equal(maskLocationData('node v24.24.0; 411.7 MiB; port 9000; ts 1797521615166'), 'node v24.24.0; 411.7 MiB; port 9000; ts 1797521615166');
});
