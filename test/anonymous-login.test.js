'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
	isAnonymousUser,
	isValidAnonymousPassword
} = require('../lib/anonymous-login.js');

test('treats anonymous and guest as the anonymous account', () => {
	assert.equal(isAnonymousUser('anonymous'), true);
	assert.equal(isAnonymousUser('ANONYMOUS'), true);
	assert.equal(isAnonymousUser('guest'), true);
	assert.equal(isAnonymousUser('admin'), false);
});

test('requires an email-shaped anonymous password', () => {
	assert.equal(isValidAnonymousPassword('user@example.com'), true);
	assert.equal(isValidAnonymousPassword('anonymous@localhost'), true);
	assert.equal(isValidAnonymousPassword('not an email'), false);
	assert.equal(isValidAnonymousPassword(''), false);
});
