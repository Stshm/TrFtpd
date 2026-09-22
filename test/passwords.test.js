'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');

const { hashPassword, verifyPassword } = require('../lib/passwords.js');

test('creates and verifies a scrypt password hash', () => {
	const stored = hashPassword('correct horse battery staple');
	assert.match(stored, /^scrypt\$/);
	assert.equal(verifyPassword('correct horse battery staple', stored), true);
	assert.equal(verifyPassword('wrong password', stored), false);
});

test('verifies the historical salted digest format', () => {
	const salt = '6278';
	const stored = salt + '$' + crypto.createHash('sha256')
		.update(salt + 'admin', 'utf8')
		.digest('hex');
	assert.equal(verifyPassword('admin', stored, 'sha256'), true);
	assert.equal(verifyPassword('not-admin', stored, 'sha256'), false);
});

test('rejects locked and malformed password records', () => {
	assert.equal(verifyPassword('password', 'x'), false);
	assert.equal(verifyPassword('password', '*'), false);
	assert.equal(verifyPassword('password', 'scrypt$broken'), false);
});
