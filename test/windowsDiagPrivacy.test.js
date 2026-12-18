'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { maskLocationData } = require('../install/windows/diagWindowsPrivacy');

test('location SQL errors mask every tuple value and Google user IDs, preserving diagnostic details', () => {
    const row = 'Cannot insert INSERT INTO `iobroker`.ts_number (id, ts, val, ack, _from, q) VALUES (379, 1797521615166, 49.4599289, 1, 25, 0),(379, 1797521615167, -8.557782, 1, 25, 0);: Error: Duplicate entry \'379-1797521615166\' for key \'PRIMARY\' (id: google-sharedlocations2.0.users.103322026339071596988.lat)';
    const masked = maskLocationData(row);
    assert.ok(!masked.includes('49.4599289'));
    assert.ok(!masked.includes('-8.557782'));
    assert.ok(!masked.includes('103322026339071596988'));
    assert.equal((masked.match(/<Location>/g) || []).length, 2);
    assert.match(masked, /google-sharedlocations2\.0\.users\.<GoogleUser>\.lat/);
    assert.match(masked, /Duplicate entry '379-1797521615166'/);
    assert.equal(maskLocationData(masked), masked);
    assert.equal(maskLocationData(row.replace(/\.lat\)/, '.power)')).includes('49.4599289'), true);
});

test('labelled coordinates mask JSON, assignments, negatives and scientific notation without masking unrelated values', () => {
    const row = '{"latitude":49.4599289,"longitude":-8.557782,"lat":"+4.9e1","lon":0,"temperature":24.7} latitude = 49.5 long=-8.5 google-sharedlocations2.0.users.person@example.net.lat';
    const masked = maskLocationData(row);
    assert.equal((masked.match(/<Location>/g) || []).length, 6);
    assert.match(masked, /"temperature":24\.7/);
    assert.ok(!masked.includes('person@example'));
    assert.equal(maskLocationData('node v24.24.0; 411.7 MiB; port 9000; ts 1797521615166'), 'node v24.24.0; 411.7 MiB; port 9000; ts 1797521615166');
});
