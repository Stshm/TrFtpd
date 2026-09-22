'use strict';

const { EventEmitter } = require('node:events');
const path = require('node:path');

const { resolveWithinRoot } = require('./safe-path.js');

class UploadEventBus extends EventEmitter {
	constructor(rootPath) {
		super({ captureRejections: true });
		this.rootPath = path.resolve(rootPath);
	}

	addHandler(handler) {
		if (typeof handler !== 'function') {
			throw new TypeError('Upload handler must be a function');
		}
		this.on('upload', async function(event) {
			await handler(event);
		});
		return this;
	}

	publish(details) {
		const absolutePath = resolveWithinRoot(
			this.rootPath,
			this.rootPath,
			path.relative(this.rootPath, details.path)
		);
		const relativePath = path.relative(this.rootPath, absolutePath)
			.split(path.sep)
			.join('/');
		const event = Object.freeze({
			type: 'upload',
			user: String(details.user || ''),
			path: absolutePath,
			relativePath: '/' + relativePath,
			bytes: Number(details.bytes),
			uploadedAt: new Date().toISOString()
		});

		this.emit('upload', event);
		return event;
	}
}

function loadUploadHandler(handlerPath, basePath) {
	if (!handlerPath) return undefined;

	const resolvedPath = path.isAbsolute(handlerPath)
		? handlerPath
		: path.resolve(basePath, handlerPath);
	const loaded = require(resolvedPath);
	const handler = typeof loaded === 'function' ? loaded : loaded.onUpload;

	if (typeof handler !== 'function') {
		throw new TypeError(
			'Upload handler must export a function or an onUpload function: ' + resolvedPath
		);
	}

	return {
		handler,
		path: resolvedPath
	};
}

module.exports = {
	UploadEventBus,
	loadUploadHandler
};
