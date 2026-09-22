'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { setUserPassword } = require('../lib/account-store.js');
const { verifyPassword } = require('../lib/passwords.js');

test('updates only the selected account with a scrypt hash', (t) => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'trftpd-accounts-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	const filename = path.join(directory, 'passwd');
	fs.writeFileSync(filename, [
		'admin:old:0:0:Administrator:/:',
		'guest:x:65534:65534:Guest:/public:',
		''
	].join('\n'));

	setUserPassword(filename, 'admin', 'a secure admin password');
	const records = fs.readFileSync(filename, 'utf8').trim().split('\n');
	const storedHash = records[0].split(':')[1];

	assert.equal(verifyPassword('a secure admin password', storedHash), true);
	assert.equal(records[1], 'guest:x:65534:65534:Guest:/public:');
	assert.equal(fs.statSync(filename).mode & 0o777, 0o600);
});

test('rejects short passwords and missing accounts', (t) => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'trftpd-accounts-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	const filename = path.join(directory, 'passwd');
	fs.writeFileSync(filename, 'admin:old:0:0:Administrator:/:\n');

	assert.throws(() => setUserPassword(filename, 'admin', 'short'), /12 characters/);
	assert.throws(
		() => setUserPassword(filename, 'missing', 'a secure admin password'),
		/exactly one/
	);
});
