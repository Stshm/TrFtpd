'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { isSafeActiveTarget } = require('../lib/network-policy.js');

test('allows an active data connection back to the control peer', () => {
	assert.equal(isSafeActiveTarget('192.0.2.10', 1, '192.0.2.10', 49152), true);
});

test('accepts an IPv4-mapped control peer address', () => {
	assert.equal(isSafeActiveTarget('::ffff:192.0.2.10', 1, '192.0.2.10', 49152), true);
});

test('rejects FTP bounce targets', () => {
	assert.equal(isSafeActiveTarget('192.0.2.10', 1, '192.0.2.11', 49152), false);
});

test('rejects invalid families and ports', () => {
	assert.equal(isSafeActiveTarget('192.0.2.10', 2, '192.0.2.10', 49152), false);
	assert.equal(isSafeActiveTarget('192.0.2.10', 1, '192.0.2.10', 0), false);
	assert.equal(isSafeActiveTarget('192.0.2.10', 1, '192.0.2.10', 65536), false);
});
