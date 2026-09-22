'use strict';

const path = require('path');

class PathOutsideRootError extends Error {
	constructor(requestedPath) {
		super('Path is outside the configured root: ' + requestedPath);
		this.name = 'PathOutsideRootError';
		this.code = 'ERR_PATH_OUTSIDE_ROOT';
	}
}

function isWithinRoot(root, candidate) {
	return candidate === root || candidate.startsWith(root + path.sep);
}

function resolveWithinRoot(rootPath, currentPath, requestedPath) {
	const root = path.resolve(rootPath);
	const current = path.resolve(currentPath || root);
	const requested = String(requestedPath || '').replace(/\\/g, '/');

	if (requested.includes('\0') || !isWithinRoot(root, current)) {
		throw new PathOutsideRootError(requested);
	}

	const candidate = requested.startsWith('/')
		? path.resolve(root, '.' + requested)
		: path.resolve(current, requested);

	if (!isWithinRoot(root, candidate)) {
		throw new PathOutsideRootError(requested);
	}

	return candidate;
}

module.exports = {
	PathOutsideRootError,
	resolveWithinRoot
};
