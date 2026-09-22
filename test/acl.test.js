'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const acl = require('../acl.js');

function getAcl(directory, option) {
	return new Promise(resolve => acl.getAcl(directory, option, resolve));
}

test('returns an empty ACL when the directory or .acl file is missing', async (t) => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'trftpd-acl-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

	assert.deepEqual(await getAcl(path.join(directory, 'missing'), 1), {});
	assert.deepEqual(await getAcl(directory, 1), {});
});

test('parses ACL records without a readline error path', async (t) => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'trftpd-acl-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	fs.writeFileSync(path.join(directory, '.acl'), [
		'owner admin rw',
		'group g:admin rw',
		'other * r',
		''
	].join('\n'));

	assert.deepEqual(await getAcl(directory, 1), {
		admin: 'rw',
		'g:admin': 'rw',
		'*': 'r'
	});
});
