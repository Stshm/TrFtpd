'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { finished } = require('node:stream/promises');
const test = require('node:test');

const { UploadTarget } = require('../lib/upload-target.js');

test('commits a flushed temporary upload over the destination', async (t) => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'trftpd-upload-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	const destination = path.join(directory, 'document.txt');
	fs.writeFileSync(destination, 'old contents');
	const target = new UploadTarget(destination);
	const writer = target.createWriteStream();
	writer.end('new contents');
	await finished(writer);

	target.commit();
	assert.equal(fs.readFileSync(destination, 'utf8'), 'new contents');
	if (process.platform !== 'win32') {
		assert.equal(fs.statSync(destination).mode & 0o777, 0o600);
	}
	assert.equal(fs.existsSync(target.temporaryPath), false);
});

test('removes a partial upload without changing an existing destination', async (t) => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'trftpd-upload-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	const destination = path.join(directory, 'document.txt');
	fs.writeFileSync(destination, 'original');
	const target = new UploadTarget(destination);
	const writer = target.createWriteStream();
	writer.end('partial');
	await finished(writer);

	target.cleanup();
	assert.equal(fs.existsSync(target.temporaryPath), false);
	assert.equal(fs.readFileSync(destination, 'utf8'), 'original');
});

test('cleanup is idempotent', (t) => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'trftpd-upload-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	const target = new UploadTarget(path.join(directory, 'document.txt'));
	target.cleanup();
	target.cleanup();
});
