'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { UploadEventBus, loadUploadHandler } = require('../lib/upload-events.js');

test('publishes immutable upload metadata with a root-relative path', () => {
	const root = path.resolve('/srv/trftpd/files');
	const bus = new UploadEventBus(root);
	let received;
	bus.on('upload', (event) => {
		received = event;
	});

	const published = bus.publish({
		user: 'alice',
		path: path.join(root, 'incoming/report.json'),
		bytes: 42
	});

	assert.equal(received, published);
	assert.equal(published.type, 'upload');
	assert.equal(published.user, 'alice');
	assert.equal(published.relativePath, '/incoming/report.json');
	assert.equal(published.bytes, 42);
	assert.equal(Object.isFrozen(published), true);
});

test('rejects uploaded paths outside the FTP root', () => {
	const bus = new UploadEventBus('/srv/trftpd/files');
	assert.throws(
		() => bus.publish({ user: 'alice', path: '/etc/passwd', bytes: 1 }),
		{ code: 'ERR_PATH_OUTSIDE_ROOT' }
	);
});

test('routes synchronous and asynchronous handler failures to the error event', async () => {
	const bus = new UploadEventBus('/srv/trftpd/files');
	bus.addHandler(() => {
		throw new Error('handler failed');
	});
	const errorReceived = once(bus, 'error');

	bus.publish({
		user: 'alice',
		path: '/srv/trftpd/files/report.json',
		bytes: 42
	});

	const [error] = await errorReceived;
	assert.match(error.message, /handler failed/);
});

test('loads a CommonJS function handler relative to the program directory', (t) => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'trftpd-handler-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	fs.writeFileSync(
		path.join(directory, 'handler.js'),
		'module.exports = async function onUpload(event) { return event.bytes; };\n'
	);

	const loaded = loadUploadHandler('handler.js', directory);
	assert.equal(typeof loaded.handler, 'function');
	assert.equal(loaded.path, path.join(directory, 'handler.js'));
});

test('rejects modules without an upload handler export', (t) => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'trftpd-handler-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	fs.writeFileSync(path.join(directory, 'handler.js'), 'module.exports = {};\n');

	assert.throws(
		() => loadUploadHandler('handler.js', directory),
		/Upload handler must export/
	);
});
