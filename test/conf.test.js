'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const conf = require('../conf.js');

test('reads comments, quoted values, and values containing equals signs', (t) => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'trftpd-conf-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

	const filename = path.join(directory, 'trftpd.conf');
	fs.writeFileSync(filename, [
		'# comment',
		'CtrlPort = 8021',
		"Greeting = 'hello=world'",
		'',
	].join('\n'));

	assert.deepEqual(conf.readConfig(filename), {
		CtrlPort: '8021',
		Greeting: 'hello=world'
	});
});

test('rejects malformed configuration lines', (t) => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'trftpd-conf-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

	const filename = path.join(directory, 'trftpd.conf');
	fs.writeFileSync(filename, 'not a setting\n');

	assert.throws(() => conf.readConfig(filename), /Invalid configuration/);
});
