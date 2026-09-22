'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const { resolveWithinRoot } = require('../lib/safe-path.js');

const root = path.resolve('/srv/trftpd/files');

test('resolves relative paths from the current FTP directory', () => {
	assert.equal(
		resolveWithinRoot(root, path.join(root, 'users/alice'), 'notes.txt'),
		path.join(root, 'users/alice/notes.txt')
	);
});

test('resolves FTP absolute paths from the configured root', () => {
	assert.equal(
		resolveWithinRoot(root, path.join(root, 'users/alice'), '/public/file.txt'),
		path.join(root, 'public/file.txt')
	);
});

test('allows navigation up to the configured root', () => {
	assert.equal(
		resolveWithinRoot(root, path.join(root, 'users/alice'), '../..'),
		root
	);
});

test('rejects traversal outside the configured root', () => {
	assert.throws(
		() => resolveWithinRoot(root, root, '../../etc/passwd'),
		{ code: 'ERR_PATH_OUTSIDE_ROOT' }
	);
});

test('treats backslashes as path separators', () => {
	assert.throws(
		() => resolveWithinRoot(root, root, '..\\..\\etc\\passwd'),
		{ code: 'ERR_PATH_OUTSIDE_ROOT' }
	);
});

test('rejects a current directory that is already outside the root', () => {
	assert.throws(
		() => resolveWithinRoot(root, '/tmp', 'file.txt'),
		{ code: 'ERR_PATH_OUTSIDE_ROOT' }
	);
});
